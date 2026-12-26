package com.bili.music

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import androidx.core.content.ContextCompat
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import androidx.media3.common.*
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import org.json.JSONObject
import java.util.concurrent.Executors

private object PlaybackCore {
  init { System.loadLibrary("bili_music_lib") }
  external fun start(directory: String): String
  external fun dispatch(data: String, token: Long, position: Long, duration: Long): String?
  external fun resolve(token: Long, bvid: String, cid: Long, collectionId: Long, backup: Boolean): String?
  external fun http(status: Int, body: ByteArray): String
}

@UnstableApi
class PlaybackService : MediaSessionService() {
  private val main = Handler(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadExecutor()
  private lateinit var decoder: ExoPlayer
  private lateinit var session: MediaSession
  private lateinit var transport: Transport
  private lateinit var gap: PowerManager.WakeLock
  private var listener: Player.Listener? = null
  private lateinit var result: JSONObject
  private val token get() = result.getLong("token")
  private val sample get() = result.getJSONObject("state")
  private val wanted get() = sample.getBoolean("playWhenReady")
  private val phase get() = sample.getString("phase")
  private var closed = false
  private val audio by lazy { getSystemService(AudioManager::class.java) }
  private var focus: AudioFocusRequest? = null
  // 耳机在换歌空档断开时，解码器还没有媒体项，也要撤销待播请求。
  private val noisy = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (wanted && intent.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) event("paused")
    }
  }

  // 在曲尾和下一首准备好之间也要保留焦点，否则一来电话就会在切歌时把声音抢回来。
  private fun acquireFocus(): Boolean {
    lateinit var request: AudioFocusRequest
    request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
      .setAudioAttributes(android.media.AudioAttributes.Builder()
        .setUsage(android.media.AudioAttributes.USAGE_MEDIA)
        .setContentType(android.media.AudioAttributes.CONTENT_TYPE_MUSIC).build())
      .setOnAudioFocusChangeListener({ change ->
        if (focus !== request) return@setOnAudioFocusChangeListener
        when (change) {
          AudioManager.AUDIOFOCUS_LOSS -> event("paused")
          AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> event("suppressed")
          AudioManager.AUDIOFOCUS_GAIN -> if (phase == "interrupted") event("gain")
        }
      }, main).build()
    if (audio.requestAudioFocus(request) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return false
    focus = request
    return true
  }

  private fun releaseFocus() {
    val previous = focus ?: return
    focus = null
    audio.abandonAudioFocusRequest(previous)
  }

  override fun onCreate() {
    super.onCreate()
    result = JSONObject(PlaybackCore.start(filesDir.absolutePath))
    gap = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "BiliMusic:resolve")
    gap.setReferenceCounted(false)
    androidx.media3.common.util.Log.setLogStackTraces(false)
    val http = DefaultHttpDataSource.Factory().setUserAgent(result.getString("userAgent"))
      .setDefaultRequestProperties(mapOf("Referer" to result.getString("referer")))
    val sources = DefaultMediaSourceFactory(http)
      .setLoadErrorHandlingPolicy(object : DefaultLoadErrorHandlingPolicy() {
        // 换地址和判断风控都在 Rust，不能让解码器在背后多试几遍。
        override fun getRetryDelayMsFor(info: LoadErrorHandlingPolicy.LoadErrorInfo) = C.TIME_UNSET
      })
    decoder = ExoPlayer.Builder(this).setMediaSourceFactory(sources)
      .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA)
        .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), false)
      .setWakeMode(C.WAKE_MODE_NETWORK).build()
    decoder.trackSelectionParameters = decoder.trackSelectionParameters.buildUpon()
      .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, true).build()
    ContextCompat.registerReceiver(this, noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), ContextCompat.RECEIVER_NOT_EXPORTED)
    transport = Transport()
    val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
    session = MediaSession.Builder(this, transport).setSessionActivity(open).setCallback(Callback()).build()
  }

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo) = session

  private inner class Callback : MediaSession.Callback {
    override fun onConnect(session: MediaSession, controller: MediaSession.ControllerInfo): MediaSession.ConnectionResult {
      // 系统媒体键只走标准播放控制，队列和快照只对自己的界面开放。
      if (controller.packageName != packageName) return super.onConnect(session, controller)
      return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
        .setAvailableSessionCommands(MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS
          .buildUpon().add(remoteCommand).add(snapshotCommand).add(stateCommand).build()).build()
    }

    override fun onPostConnect(session: MediaSession, controller: MediaSession.ControllerInfo) {
      if (controller.packageName == packageName) {
        session.sendCustomCommand(controller, stateCommand, Bundle().apply { putString("state", sample.toString()) })
      }
    }

    override fun onCustomCommand(session: MediaSession, controller: MediaSession.ControllerInfo,
      command: SessionCommand, args: Bundle): ListenableFuture<SessionResult> {
      fun reject(reason: String) = Futures.immediateFuture(SessionResult(SessionResult.RESULT_ERROR_BAD_VALUE,
        Bundle().apply { putString("error", reason) }))
      if (controller.packageName != packageName) return reject("无权访问播放服务")
      val response = when (command) {
        remoteCommand -> {
          if (!send(unpack(args))) return reject("播放指令格式不正确")
          Bundle.EMPTY
        }
        snapshotCommand -> {
          val snapshot = PlaybackCore.dispatch("snapshot", -1, -1, -1) ?: return reject("无法读取播放记录，已保留原文件")
          pack(snapshot) ?: return reject("播放队列过大，无法读取")
        }
        else -> return reject("未知播放指令")
      }
      return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS, response))
    }
  }

  private fun unload() {
    listener?.let(decoder::removeListener)
    listener = null
    decoder.pause()
    decoder.stop()
    decoder.clearMediaItems()
  }

  private fun event(kind: String, id: Long = token) = send("""{"kind":"$kind"}""", id)
  private fun command(kind: String) = send("""{"kind":"$kind"}""")

  private val tick = object : Runnable {
    override fun run() { event("position") }
  }

  private fun send(data: String, id: Long = -1): Boolean {
    if (closed || (id >= 0 && id != token)) return false
    val position = if (listener == null) -1L else decoder.currentPosition
    val response = PlaybackCore.dispatch(data, id, position, decoder.duration) ?: return false
    result = JSONObject(response)
    val current = token
    val effects = result.getJSONArray("effects")
    for (i in 0 until effects.length()) {
      val effect = effects.getJSONObject(i)
      when (effect.getString("kind")) {
        "unload" -> unload()
        "resolve", "tryNext" -> {
          gap.acquire(60_000)
          val bv = effect.optString("bvid")
          val cid = effect.optLong("cid")
          val collectionId = effect.optLong("collectionId")
          worker.execute {
            val event = PlaybackCore.resolve(current, bv, cid, collectionId, effect.getString("kind") == "tryNext") ?: return@execute
            main.post { send(event, current) }
          }
        }
        "load" -> {
          listener = observe(current).also(decoder::addListener)
          decoder.setMediaItem(MediaItem.fromUri(effect.getString("url")), effect.getLong("positionMs"))
          decoder.prepare()
          if (effect.getBoolean("play")) decoder.play()
        }
        "play" -> decoder.play()
        "pause" -> decoder.pause()
        "seek" -> decoder.seekTo(effect.getLong("positionMs"))
        "scheduleRetry" -> {
          gap.acquire(15_000)
          main.postDelayed({ event("retry", current) }, 1500)
        }
        "publish" -> {
          transport.publish()
          session.broadcastCustomCommand(stateCommand, Bundle().apply { putString("state", sample.toString()) })
          main.removeCallbacks(tick)
          if (phase == "playing") main.postDelayed(tick, 1000)
        }
      }
    }
    if (!wanted) releaseFocus()
    if (phase != "loading" && gap.isHeld) gap.release()
    if (wanted && focus == null && !acquireFocus()) event("paused")
    return true
  }

  private fun observe(id: Long) = object : Player.Listener {
    override fun onEvents(player: Player, events: Player.Events) {
      if (closed || token != id || listener !== this) return
      val error = player.playerError
      when {
        error != null -> {
          val http = generateSequence<Throwable>(error) { it.cause }
            .filterIsInstance<HttpDataSource.InvalidResponseCodeException>().firstOrNull()
          if (http != null) {
            send(PlaybackCore.http(http.responseCode, http.responseBody.copyOf(minOf(4096, http.responseBody.size))), id)
          } else {
            val failure = when (error.errorCode) {
              PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
              PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT,
              PlaybackException.ERROR_CODE_IO_UNSPECIFIED -> "network"
              in 3000..4999 -> "decode"
              else -> "other"
            }
            send("""{"kind":"error","class":"$failure"}""", id)
          }
        }
        player.playbackState == Player.STATE_ENDED -> {
          // 同时收到耳机「下一首」时让手动操作先消费这一代。
          main.postDelayed({
            if (!closed && token == id && decoder.playbackState == Player.STATE_ENDED) event("ended", id)
          }, 180)
        }
        phase == "interrupted" -> Unit
        !player.playWhenReady && events.contains(Player.EVENT_PLAY_WHEN_READY_CHANGED) && wanted -> event("paused", id)
        player.isPlaying && phase != "playing" -> event("playing", id)
        player.playbackState == Player.STATE_BUFFERING && phase != "buffering" -> event("buffering", id)
        events.contains(Player.EVENT_PLAYBACK_STATE_CHANGED) && player.playbackState == Player.STATE_READY -> event("ready", id)
      }
    }
  }

  // 系统只看见当前曲目，不能自行推进队列，也拿不到音频地址。
  private inner class Transport : SimpleBasePlayer(Looper.getMainLooper()) {
    private val commands = Player.Commands.Builder().addAll(
      COMMAND_PLAY_PAUSE, COMMAND_STOP, COMMAND_GET_CURRENT_MEDIA_ITEM, COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM,
      COMMAND_GET_TIMELINE, COMMAND_GET_METADATA, COMMAND_SEEK_TO_NEXT, COMMAND_SEEK_TO_PREVIOUS,
      COMMAND_SEEK_TO_NEXT_MEDIA_ITEM, COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM).build()

    fun publish() = invalidateState()

    override fun getState(): State {
      val builder = State.Builder().setAvailableCommands(commands)
      if (phase == "idle") return builder.build()
      val metadata = MediaMetadata.Builder().setTitle(result.getString("title")).setArtist(result.getString("artist"))
      val cover = result.getString("cover")
      if (cover.startsWith("https://")) metadata.setArtworkUri(Uri.parse(cover))
      val item = MediaItem.Builder().setMediaId(token.toString()).setMediaMetadata(metadata.build()).build()
      val duration = sample.getLong("durationMs")
      val row = MediaItemData.Builder(token).setMediaItem(item).setIsSeekable(true)
        .setDurationUs(if (duration > 0) duration * 1000 else C.TIME_UNSET).build()
      return builder.setPlaylist(listOf(row)).setCurrentMediaItemIndex(0)
        .setPlaybackState(if (phase == "loading" || phase == "buffering") STATE_BUFFERING else STATE_READY)
        .setPlayWhenReady(wanted, PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
        .setPlaybackSuppressionReason(if (phase == "interrupted") PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS else PLAYBACK_SUPPRESSION_REASON_NONE)
        .setContentPositionMs(sample.getLong("positionMs")).build()
    }

    override fun handleSetPlayWhenReady(playWhenReady: Boolean): ListenableFuture<*> {
      command(if (playWhenReady) "play" else "pause")
      return Futures.immediateVoidFuture()
    }

    override fun handleStop() = handleSetPlayWhenReady(false)

    override fun handleSeek(mediaItemIndex: Int, positionMs: Long, seekCommand: Int): ListenableFuture<*> {
      when (seekCommand) {
        COMMAND_SEEK_TO_NEXT, COMMAND_SEEK_TO_NEXT_MEDIA_ITEM -> command("next")
        COMMAND_SEEK_TO_PREVIOUS, COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> command("previous")
        COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM -> send("""{"kind":"seek","positionMs":$positionMs}""")
      }
      return Futures.immediateVoidFuture()
    }
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    if (!wanted) pauseAllPlayersAndStopSelf()
  }

  override fun onDestroy() {
    if (wanted) command("pause")
    closed = true
    unregisterReceiver(noisy)
    main.removeCallbacksAndMessages(null)
    worker.shutdownNow()
    session.release()
    transport.release()
    unload()
    releaseFocus()
    if (gap.isHeld) gap.release()
    decoder.release()
    super.onDestroy()
  }
}
