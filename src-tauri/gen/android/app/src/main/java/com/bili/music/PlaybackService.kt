package com.bili.music

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import androidx.core.content.ContextCompat
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaCodecList
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Bundle
import android.os.FileObserver
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import androidx.media3.common.*
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.audio.AudioCapabilities
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.audio.TeeAudioProcessor
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.ExoPlaybackException
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.LoadEventInfo
import androidx.media3.exoplayer.source.MediaLoadData
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import androidx.media3.session.CommandButton
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import org.json.JSONObject
import java.io.FileOutputStream
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Executors
import kotlin.math.pow

private object PlaybackCore {
  init { System.loadLibrary("bili_music_lib") }
  external fun start(directory: String): String
  external fun dispatch(data: String, token: Long, position: Long, duration: Long, elapsed: Long): String?
  external fun resolve(id: Long): Boolean
  external fun account(value: String?): Boolean
  external fun cacheBegin(url: String, bytes: Long): String?
  external fun cacheFinish(path: String, complete: Boolean): Boolean
  external fun cache(data: String): String
  external fun liked(token: Long): Int
  external fun pcm(id: Long, channels: Int, rate: Int, samples: ShortArray, count: Int): Boolean
  external fun stopMeter()
  external fun http(status: Int, body: ByteArray): String
}

@UnstableApi
class PlaybackService : MediaSessionService() {
  private val main = Handler(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadExecutor()
  private lateinit var decoder: ExoPlayer
  private lateinit var session: MediaSession
  private lateinit var covers: SplashCoverLoader
  private lateinit var transport: Transport
  private lateinit var wake: PowerManager.WakeLock
  private var wifi: WifiManager.WifiLock? = null
  private var ended: Runnable? = null
  private var nextLoadError: IOException? = null
  private var listener: Player.Listener? = null
  private lateinit var result: JSONObject
  private val token get() = result.getLong("token")
  private val sample get() = result.getJSONObject("state")
  private val wanted get() = sample.getBoolean("playWhenReady")
  private val phase get() = sample.getString("phase")
  private val waiting get() = phase == "offline" && wanted
  private var closed = false
  private var visibleController: MediaSession.ControllerInfo? = null
  private var cachePending = false
  private val likeCommand = SessionCommand("playback.like", Bundle.EMPTY)
  private var liked: Boolean? = null
  private var likeToken = -1L
  private var likeRevision = 0L
  private lateinit var favoritesObserver: FileObserver
  private lateinit var accountObserver: FileObserver

  // 读密钥排在下一次取流之前；凭据不经过界面、广播或播放命令。
  private fun reloadAccount() {
    worker.execute {
      val saved = runCatching { AccountVault(this).read() }
      val valid = PlaybackCore.account(saved.getOrNull())
      if (saved.isFailure || !valid) main.post { send("accountUnavailable") }
    }
  }

  // 只复制解码器实际读取的字节。拖动、断流、容量不足时丢弃临时文件，不影响播放。
  private inner class RecordingSource(private val upstream: DataSource) : DataSource by upstream {
    private var path: String? = null
    private var output: FileOutputStream? = null
    private var remaining = 0L

    override fun open(dataSpec: DataSpec): Long {
      val length = upstream.open(dataSpec)
      remaining = if (dataSpec.length == C.LENGTH_UNSET.toLong() && dataSpec.uri.scheme != "file") length else 0L
      if (dataSpec.position == 0L && remaining > 0) {
        val range = upstream.responseHeaders.entries.firstOrNull { it.key.equals("Content-Range", true) }?.value?.firstOrNull()
        if (range != null && range != "bytes 0-${length - 1}/$length") return length
        path = PlaybackCore.cacheBegin(dataSpec.uri.toString(), length)
        path?.let {
          try { output = FileOutputStream(it) } catch (_: IOException) { finish(false) }
        }
      }
      return length
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
      val count = upstream.read(buffer, offset, length)
      // 即使未启用缓存，已知长度的响应也不能把断流当曲终。
      if (remaining > 0) {
        if (count == C.RESULT_END_OF_INPUT) throw IOException("音频响应提前结束")
        remaining -= count
      }
      val stream = output ?: return count
      if (count > 0) {
        try {
          stream.write(buffer, offset, count)
          if (remaining == 0L) finish(true)
        } catch (_: IOException) { finish(false) }
      }
      return count
    }

    private fun finish(complete: Boolean) {
      val file = path ?: return
      path = null
      val success = try { output?.close(); complete } catch (_: IOException) { false }
      output = null
      if (PlaybackCore.cacheFinish(file, success)) main.post {
        if (!closed) publishState(cacheUpdated = true)
      }
    }

    override fun close() {
      finish(false)
      upstream.close()
    }
  }

  // 只看 Media3 已解码的 PCM。播放器线程按消息顺序换代，上一首的尾帧不能算到下一首。
  private val meter = object : TeeAudioProcessor.AudioBufferSink {
    var track = -1L
    private var rate = 0
    private var channels = 0
    private var samples = ShortArray(0)

    override fun flush(sampleRateHz: Int, channelCount: Int, encoding: Int) {
      rate = sampleRateHz
      channels = if (encoding == C.ENCODING_PCM_16BIT) channelCount else 0
    }

    override fun handleBuffer(buffer: ByteBuffer) {
      if (track < 0 || channels == 0) return
      val pcm = buffer.order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
      val count = pcm.remaining()
      if (samples.size < count) samples = ShortArray(count)
      pcm.get(samples, 0, count)
      if (!PlaybackCore.pcm(track, channels, rate, samples, count)) track = -1
    }
  }

  private var measuring = -1L
  private fun measure(id: Long) {
    if (measuring == id) return
    measuring = id
    decoder.createMessage { _, _ -> meter.track = id }.send()
  }

  private var ramp: Runnable? = null

  private fun cancelRamp() {
    ramp?.let(main::removeCallbacks)
    ramp = null
  }

  // 按分贝匀速变化。用服务的时钟和消息队列，熄屏时也不依赖界面帧。
  private fun setGain(target: Float, duration: Long) {
    cancelRamp()
    val start = decoder.volume
    if (duration == 0L || start == target) {
      decoder.volume = target
      return
    }
    val since = SystemClock.elapsedRealtime()
    ramp = object : Runnable {
      override fun run() {
        val elapsed = SystemClock.elapsedRealtime() - since
        if (elapsed >= duration) {
          decoder.volume = target
          ramp = null
        } else {
          decoder.volume = start * (target / start).pow(elapsed.toFloat() / duration)
          main.postDelayed(this, 16)
        }
      }
    }.also { main.postDelayed(it, 16) }
  }

  private fun updateLike(refresh: Boolean = false) {
    val id = token
    if (!refresh && likeToken == id) return
    if (id != likeToken) showLike(null)
    likeToken = id
    val revision = ++likeRevision
    if (sample.optString("bvid").isEmpty()) return showLike(null)
    worker.execute {
      val value = PlaybackCore.liked(id)
      main.post {
        if (!closed && revision == likeRevision && id == token) {
          showLike(if (value < 0) null else value == 1)
        }
      }
    }
  }

  private fun showLike(value: Boolean?) {
    liked = value
    val buttons = if (value == null) emptyList() else listOf(
      CommandButton.Builder(if (value) CommandButton.ICON_HEART_FILLED else CommandButton.ICON_HEART_UNFILLED)
        .setDisplayName(if (value) "取消喜欢" else "喜欢").setSessionCommand(likeCommand).build())
    session.setMediaButtonPreferences(buttons)
  }

  private val audio by lazy { getSystemService(AudioManager::class.java) }
  private var focus: AudioFocusRequest? = null
  private val connectivity by lazy { getSystemService(ConnectivityManager::class.java) }
  private var networkRegistered = false
  private val networkCallback = object : ConnectivityManager.NetworkCallback() {
    private var validated = false
    private fun available() {
      if (!closed && waiting) event(if (audio.isMusicActive) "otherAudio" else "networkAvailable")
    }
    override fun onAvailable(network: Network) {
      validated = false
      available()
    }
    override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
      val ready = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
      if (ready && !validated) available()
      validated = ready
    }
  }
  private val dolbyDecoders by lazy {
    runCatching {
      MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.filter { !it.isEncoder }
        .flatMap { it.supportedTypes.toList() }.map { it.lowercase() }.toSet()
    }.getOrDefault(emptySet())
  }
  private var dolby = "none"

  // 能解码只代表有声音。系统解码器或当前输出支持全景声（JOC），才算能放出空间效果。
  // 解码器不会变，直通要看接着什么设备，所以换输出时重新判断。
  private fun updateDolby() {
    val output = runCatching { AudioCapabilities.getCapabilities(this, AudioAttributes.DEFAULT, null) }.getOrNull()
    fun passes(mime: String) = output?.getEncodingAndChannelConfigForPassthrough(
      Format.Builder().setSampleMimeType(mime).setChannelCount(6).setSampleRate(48_000).build(), AudioAttributes.DEFAULT)?.first
    val support = when {
      MimeTypes.AUDIO_E_AC3_JOC in dolbyDecoders || passes(MimeTypes.AUDIO_E_AC3_JOC) == C.ENCODING_E_AC3_JOC -> "atmos"
      MimeTypes.AUDIO_E_AC3 in dolbyDecoders || passes(MimeTypes.AUDIO_E_AC3) != null -> "decode"
      else -> "none"
    }
    if (support == dolby) return
    dolby = support
    send("""{"kind":"dolby","support":"$support"}""")
  }

  private val outputs = object : AudioDeviceCallback() {
    override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>) { if (!closed) updateDolby() }
    override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>) { if (!closed) updateDolby() }
  }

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
    wake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "BiliMusic:playback")
    @Suppress("DEPRECATION")
    wifi = applicationContext.getSystemService(WifiManager::class.java)
      ?.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "BiliMusic:playback")
    androidx.media3.common.util.Log.setLogStackTraces(false)
    val http = DefaultHttpDataSource.Factory().setUserAgent(result.getString("userAgent"))
      .setDefaultRequestProperties(mapOf("Referer" to result.getString("referer")))
    val upstream = DefaultDataSource.Factory(this, http)
    val sources = DefaultMediaSourceFactory(DataSource.Factory { RecordingSource(upstream.createDataSource()) })
      .setLoadErrorHandlingPolicy(object : DefaultLoadErrorHandlingPolicy() {
        // 换地址和判断风控都在 Rust，不能让解码器在背后多试几遍。
        override fun getRetryDelayMsFor(info: LoadErrorHandlingPolicy.LoadErrorInfo) = C.TIME_UNSET
      })
    val renderers = object : DefaultRenderersFactory(this) {
      override fun buildAudioSink(context: Context, enableFloatOutput: Boolean, enableAudioOutputPlaybackParameters: Boolean) =
        DefaultAudioSink.Builder(context).setEnableFloatOutput(enableFloatOutput)
          .setEnableAudioOutputPlaybackParameters(enableAudioOutputPlaybackParameters)
          .setAudioProcessors(arrayOf(TeeAudioProcessor(meter))).build()
    }
    decoder = ExoPlayer.Builder(this, renderers).setMediaSourceFactory(sources)
      .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA)
        .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), false)
      .setPauseAtEndOfMediaItems(true).setWakeMode(C.WAKE_MODE_NONE).build()
    decoder.addAnalyticsListener(object : AnalyticsListener {
      // 加载失败到播放器报错可能隔了几秒，届时错误上标注的仍可能是旧曲。
      override fun onLoadError(eventTime: AnalyticsListener.EventTime, loadEventInfo: LoadEventInfo,
        mediaLoadData: MediaLoadData, error: IOException, wasCanceled: Boolean) {
        if (eventTime.windowIndex == 1) nextLoadError = error
      }
    })
    decoder.trackSelectionParameters = decoder.trackSelectionParameters.buildUpon()
      .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, true).build()
    ContextCompat.registerReceiver(this, noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), ContextCompat.RECEIVER_NOT_EXPORTED)
    transport = Transport()
    covers = SplashCoverLoader(this)
    covers.keep(result.getString("cover"))
    val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
    session = MediaSession.Builder(this, transport).setSessionActivity(open)
      .setBitmapLoader(covers)
      .setPeriodicPositionUpdateEnabled(false).setCallback(Callback()).build()
    try {
      connectivity.registerDefaultNetworkCallback(networkCallback, main)
      networkRegistered = true
    } catch (_: SecurityException) {
      dispatch("networkCallbackDenied", -1)
    }
    @Suppress("DEPRECATION")
    val observer = object : FileObserver(filesDir.resolve("bili-music").path, FileObserver.MOVED_TO or FileObserver.DELETE) {
      override fun onEvent(event: Int, path: String?) {
        if (path == "favorites.json") main.post { if (!closed) updateLike(true) }
      }
    }
    favoritesObserver = observer
    favoritesObserver.startWatching()
    @Suppress("DEPRECATION")
    val account = object : FileObserver(noBackupFilesDir.path, FileObserver.MOVED_TO or FileObserver.DELETE) {
      override fun onEvent(event: Int, path: String?) {
        if (path == "account.bin") main.post {
          if (!closed) {
            reloadAccount()
            send("accountChanged")
          }
        }
      }
    }
    accountObserver = account
    accountObserver.startWatching()
    reloadAccount()
    updateDolby()
    audio.registerAudioDeviceCallback(outputs, main)
    updateLike()
  }

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo) = session

  private fun publishState(cacheUpdated: Boolean = false) {
    if (cacheUpdated) cachePending = true
    val controller = visibleController ?: return
    val state = if (cachePending) JSONObject(sample.toString()).put("cacheUpdated", true) else sample
    session.sendCustomCommand(controller, stateCommand, Bundle().apply { putString("state", state.toString()) })
    cachePending = false
  }

  private inner class Callback : MediaSession.Callback {
    override fun onConnect(session: MediaSession, controller: MediaSession.ControllerInfo): MediaSession.ConnectionResult {
      // 系统媒体键只走标准播放控制，队列和快照只对自己的界面开放。
      if (session.isMediaNotificationController(controller)) {
        return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
          .setAvailableSessionCommands(MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS
            .buildUpon().add(likeCommand).build()).build()
      }
      if (controller.packageName != packageName) return super.onConnect(session, controller)
      return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
        .setAvailableSessionCommands(MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS
          .buildUpon().add(remoteCommand).add(cacheCommand).add(snapshotCommand).add(stateCommand).add(hiddenCommand).build()).build()
    }

    override fun onPostConnect(session: MediaSession, controller: MediaSession.ControllerInfo) {
      if (controller.packageName == packageName && !session.isMediaNotificationController(controller)) {
        visibleController = if (controller.connectionHints.getBoolean("hidden")) null else controller
        publishState()
      }
    }

    override fun onDisconnected(session: MediaSession, controller: MediaSession.ControllerInfo) {
      if (controller == visibleController) visibleController = null
    }

    override fun onCustomCommand(session: MediaSession, controller: MediaSession.ControllerInfo,
      command: SessionCommand, args: Bundle): ListenableFuture<SessionResult> {
      fun reject(reason: String) = Futures.immediateFuture(SessionResult(SessionResult.RESULT_ERROR_BAD_VALUE,
        Bundle().apply { putString("error", reason) }))
      if (command == likeCommand && session.isMediaNotificationController(controller)) {
        val current = liked ?: return reject("无法读取喜欢状态")
        if (!send(if (current) "unlike" else "like", likeToken)) return reject("歌曲已切换")
        likeRevision++
        showLike(!current)
        return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
      }
      if (controller.packageName != packageName) return reject("无权访问播放服务")
      val response = when (command) {
        hiddenCommand -> {
          if (controller == visibleController) visibleController = null
          Bundle.EMPTY
        }
        remoteCommand -> {
          if (!send(unpack(args))) return reject("播放指令格式不正确")
          Bundle.EMPTY
        }
        cacheCommand -> {
          val reply = JSONObject(PlaybackCore.cache(unpack(args)))
          if (reply.has("error")) return reject(reply.getString("error"))
          pack(reply.toString()) ?: return reject("缓存设置过大")
        }
        snapshotCommand -> {
          val snapshot = dispatch("snapshot", -1) ?: return reject("无法读取播放记录，已保留原文件")
          pack(snapshot) ?: return reject("播放队列过大，无法读取")
        }
        else -> return reject("未知播放指令")
      }
      return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS, response))
    }
  }

  private fun cancelEnd() {
    ended?.let(main::removeCallbacks)
    ended = null
  }

  private fun unload(keepNext: Boolean = false) {
    cancelEnd()
    cancelRamp()
    measure(-1)
    nextLoadError = null
    listener?.let(decoder::removeListener)
    listener = null
    decoder.pause()
    if (keepNext) return
    decoder.stop()
    decoder.clearMediaItems()
  }

  private fun event(kind: String, id: Long = token) = send("""{"kind":"$kind"}""", id)
  private fun command(kind: String) = send("""{"kind":"$kind"}""")

  private val tick = object : Runnable {
    override fun run() { event(if (waiting && audio.isMusicActive) "otherAudio" else "position") }
  }

  private var fetching = 0L

  private fun holdLocks(active: Boolean) {
    if (active != wake.isHeld) {
      if (active) wake.acquire() else wake.release()
    }
    wifi?.let { lock ->
      val network = active && (phase == "loading" || fetching != 0L || (0 until decoder.mediaItemCount).any {
        decoder.getMediaItemAt(it).localConfiguration?.uri?.scheme != "file"
      })
      if (network != lock.isHeld) {
        if (network) lock.acquire() else lock.release()
      }
    }
  }

  private fun dispatch(data: String, id: Long): String? {
    val elapsed = SystemClock.elapsedRealtime()
    // 快照和喜欢命令不经过引擎的常规事件处理，先结算可能跨过的等待期限。
    if (elapsed >= result.optLong("waitUntil", Long.MAX_VALUE) &&
        (data == "snapshot" || data == "like" || data == "unlike" || data == "accountUnavailable")) {
      event("position")
    }
    val advanced = decoder.currentMediaItemIndex > 0
    val position = when {
      listener == null -> -1L
      advanced -> sample.getLong("durationMs")
      else -> decoder.currentPosition
    }
    return PlaybackCore.dispatch(data, id, position, if (advanced) -1 else decoder.duration, elapsed)
  }

  private val nextUri get() = if (decoder.mediaItemCount > 1) decoder.getMediaItemAt(1).localConfiguration?.uri else null

  private fun send(data: String, id: Long = -1): Boolean {
    if (closed || (id >= 0 && data != "resolved" && id != token)) return false
    val response = dispatch(data, id) ?: return false
    result = JSONObject(response)
    covers.keep(result.getString("cover"))
    val active = wanted && phase != "interrupted"
    var play = false
    val current = token
    val effects = result.getJSONArray("effects")
    val next = nextUri
    val reuse = next != null && (0 until effects.length()).any {
      val effect = effects.getJSONObject(it)
      effect.getString("kind") == "load" && effect.getString("url") == next.toString()
    }
    val preloadError = if (reuse) decoder.playerError else null
    var meterId = -1L
    for (i in 0 until effects.length()) {
      val effect = effects.getJSONObject(i)
      when (effect.getString("kind")) {
        "discardCache" -> cachePending = true
        "unload" -> unload(reuse && preloadError == null)
        "fetch" -> {
          val request = effect.getLong("id")
          fetching = request
          worker.execute {
            val resolved = PlaybackCore.resolve(request)
            main.post {
              if (fetching == request) fetching = 0L
              if (resolved && !closed && waiting && audio.isMusicActive) event("otherAudio")
              if (resolved) send("resolved", request)
            }
          }
        }
        "preload" -> {
          nextLoadError = null
          if (decoder.mediaItemCount > 1) decoder.removeMediaItem(1)
          if (!effect.isNull("url")) decoder.addMediaItem(MediaItem.fromUri(effect.getString("url")))
        }
        "normalize" -> {
          val duration = effect.getLong("rampMs")
          setGain(effect.getDouble("gain").toFloat(), duration)
          meterId = effect.optLong("measure", -1L)
          if (duration != 0L) measure(meterId)
        }
        "load" -> {
          if (preloadError != null) {
            main.post { reportError(preloadError, current, next?.scheme == "file") }
            continue
          }
          val position = effect.getLong("positionMs")
          if (reuse) {
            decoder.seekTo(1, position)
            decoder.removeMediaItem(0)
          } else {
            decoder.setMediaItem(MediaItem.fromUri(effect.getString("url")), position)
          }
          measure(meterId)
          listener = observe(current).also(decoder::addListener)
          if (!reuse) decoder.prepare()
          play = effect.getBoolean("play")
        }
        "play" -> play = true
        "pause" -> decoder.pause()
        "seek" -> {
          cancelEnd()
          decoder.seekTo(effect.getLong("positionMs"))
          play = active
        }
        "scheduleRetry" -> {
          main.postDelayed({ event("retry", current) }, 1500)
        }
        "publish" -> {
          updateLike()
          transport.publish()
          publishState()
          main.removeCallbacks(tick)
          if (active || !result.isNull("waitUntil")) main.postDelayed(tick, 1000)
        }
      }
    }
    holdLocks(active)
    // 先发布媒体会话状态并拿到焦点，拒绝时不能短暂外放。
    if (!wanted) releaseFocus()
    else if (focus == null && !acquireFocus()) event("paused")
    else if (play) decoder.play()
    return true
  }

  private fun reportError(error: PlaybackException, id: Long, local: Boolean = decoder.currentMediaItem?.localConfiguration?.uri?.scheme == "file") {
    val http = generateSequence<Throwable>(error) { it.cause }
      .filterIsInstance<HttpDataSource.InvalidResponseCodeException>().firstOrNull()
    if (http != null) {
      send(PlaybackCore.http(http.responseCode, http.responseBody.copyOf(minOf(4096, http.responseBody.size))), id)
    } else {
      val failure = if (local && (error.errorCode in 2000..3999 || error.errorCode == PlaybackException.ERROR_CODE_DECODING_FAILED)) {
        "cacheFile"
      } else when (error.errorCode) {
        PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
        PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT,
        PlaybackException.ERROR_CODE_IO_UNSPECIFIED -> "network"
        // 5xxx 是音频输出打不开，多半因为设备不支持这条音轨的规格。
        in 3000..5999 -> "decode"
        else -> "other"
      }
      send("""{"kind":"error","class":"$failure"}""", id)
    }
  }

  private fun failedNext(error: PlaybackException): Boolean {
    val next = nextUri ?: return false
    val uid = (error as? ExoPlaybackException)?.mediaPeriodId?.periodUid
    if (uid != null && decoder.currentTimeline.getIndexOfPeriod(uid) == 1) return true
    return generateSequence<Throwable>(error) { it.cause }.any {
      it === nextLoadError || (it is HttpDataSource.HttpDataSourceException && it.dataSpec.uri == next &&
        next != decoder.currentMediaItem?.localConfiguration?.uri)
    }
  }

  private fun observe(id: Long) = object : Player.Listener {
    private var endOfItem = false

    override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
      endOfItem = reason == Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM
    }

    override fun onEvents(player: Player, events: Player.Events) {
      if (closed || token != id || listener !== this || ended != null) return
      val error = player.playerError
      when {
        endOfItem || player.playbackState == Player.STATE_ENDED || player.currentMediaItemIndex > 0 ||
          (error != null && failedNext(error)) -> {
          // 同时收到耳机「下一首」时让手动操作先消费这一代。
          endOfItem = false
          ended = Runnable {
            ended = null
            event("ended", id)
          }.also { main.postDelayed(it, 180) }
          if (player.currentMediaItemIndex > 0) player.pause()
        }
        error != null -> reportError(error, id)
        // 没有能用的解码器时 Media3 不报错，只是没有声音。
        events.contains(Player.EVENT_TRACKS_CHANGED) && !player.currentTracks.isEmpty &&
          !player.currentTracks.isTypeSelected(C.TRACK_TYPE_AUDIO) -> send("""{"kind":"error","class":"decode"}""", id)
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
        .setPlaybackState(if (phase == "loading" || phase == "buffering" || waiting) STATE_BUFFERING else STATE_READY)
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
    command("dismiss")
    pauseAllPlayersAndStopSelf()
  }

  override fun onDestroy() {
    if (wanted) command("pause")
    closed = true
    favoritesObserver.stopWatching()
    accountObserver.stopWatching()
    unregisterReceiver(noisy)
    audio.unregisterAudioDeviceCallback(outputs)
    if (networkRegistered) connectivity.unregisterNetworkCallback(networkCallback)
    main.removeCallbacksAndMessages(null)
    worker.shutdownNow()
    session.release()
    transport.release()
    unload()
    PlaybackCore.stopMeter()
    releaseFocus()
    holdLocks(false)
    decoder.release()
    super.onDestroy()
  }
}
