package com.bili.music

import android.app.Activity
import android.content.ComponentName
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaController
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import androidx.media3.session.SessionToken
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import java.io.ByteArrayOutputStream
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream

internal val remoteCommand = SessionCommand("playback.remote", Bundle.EMPTY)
internal val cacheCommand = SessionCommand("playback.cache", Bundle.EMPTY)
internal val snapshotCommand = SessionCommand("playback.snapshot", Bundle.EMPTY)
internal val stateCommand = SessionCommand("playback.state", Bundle.EMPTY)

// Binder 的 1 MiB 还要装下 Media3 的事务头。
internal fun pack(text: String): Bundle? {
  val bytes = ByteArrayOutputStream()
  GZIPOutputStream(bytes).use { it.write(text.toByteArray()) }
  if (bytes.size() > 1000 * 1024) return null
  return Bundle().apply { putByteArray("gzip", bytes.toByteArray()) }
}

internal fun unpack(bundle: Bundle): String =
  GZIPInputStream(requireNotNull(bundle.getByteArray("gzip")).inputStream()).bufferedReader().use { it.readText() }

@InvokeArg
class WatchArgs {
  lateinit var channel: Channel
}

@UnstableApi
@TauriPlugin
class PlaybackPlugin(private val host: Activity) : Plugin(host) {
  private var connection: ListenableFuture<MediaController>? = null
  private var channel: Channel? = null
  private var visible = false
  private var pending: JSObject? = null

  // 后台不唤醒 WebView 查歌词和刷新资料。回前台只补最新状态，日志按序号统一归并。
  init {
    host.runOnUiThread {
      (host as AppCompatActivity).lifecycle.addObserver(object : DefaultLifecycleObserver {
        override fun onStart(owner: LifecycleOwner) {
          visible = true
          if (connection == null && channel != null) connectService()
          else pending?.let { channel?.send(it) }
          pending = null
        }

        override fun onStop(owner: LifecycleOwner) { visible = false }
      })
    }
  }

  private val listener: MediaController.Listener = object : MediaController.Listener {
    override fun onCustomCommand(controller: MediaController, command: SessionCommand, args: Bundle): ListenableFuture<SessionResult> {
      if (command == stateCommand) {
        val state = JSObject(args.getString("state")!!)
        if (visible) channel?.send(state) else {
          if (pending?.optBoolean("cacheUpdated") == true) state.put("cacheUpdated", true)
          pending = state
        }
      }
      return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
    }

    override fun onDisconnected(controller: MediaController) {
      connection = null
      if (!visible || channel == null || host.isFinishing || host.isDestroyed) return
      // 仅播放进程被系统回收时，界面还在，必须重新接收暂停位置。
      connectService()
    }
  }

  @Command
  fun watch(invoke: Invoke) {
    channel = invoke.parseArgs(WatchArgs::class.java).channel
    connect(invoke) { invoke.resolve() }
  }

  @Command
  fun cache(invoke: Invoke) {
    val args = pack(invoke.getRawArgs()) ?: return invoke.reject("缓存参数过大")
    request(invoke, cacheCommand, args)
  }

  @Command
  fun snapshot(invoke: Invoke) = request(invoke, snapshotCommand, Bundle.EMPTY)

  @Command
  fun remote(invoke: Invoke) {
    val args = pack(invoke.getRawArgs()) ?: return invoke.reject("播放队列过大，无法发送")
    val kind = invoke.getArgs().getString("kind")
    if (Build.VERSION.SDK_INT >= 33 && kind in listOf("play", "playList", "playIndex", "insertNext", "append", "restart")) {
      val prefs = host.getSharedPreferences("playback", Activity.MODE_PRIVATE)
      val permission = android.Manifest.permission.POST_NOTIFICATIONS
      if (!prefs.getBoolean("asked", false) && host.checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED) {
        prefs.edit().putBoolean("asked", true).apply()
        host.runOnUiThread { host.requestPermissions(arrayOf(permission), 901) }
      }
    }
    request(invoke, remoteCommand, args)
  }

  private fun connectService() = MediaController.Builder(host, SessionToken(host, ComponentName(host, PlaybackService::class.java)))
    .setListener(listener).buildAsync().also { connection = it }

  private fun connect(invoke: Invoke, action: (MediaController) -> Unit) {
    host.runOnUiThread {
      val future = connection ?: connectService()
      future.addListener({
        if (future.isCancelled) return@addListener invoke.reject("界面已关闭")
        val controller = try { future.get() } catch (_: java.util.concurrent.ExecutionException) {
          connection = null
          return@addListener invoke.reject("无法连接播放服务")
        }
        if (controller.isConnected) action(controller) else invoke.reject("播放服务已断开")
      }, host.mainExecutor)
    }
  }

  private fun request(invoke: Invoke, command: SessionCommand, args: Bundle) = connect(invoke) { controller ->
    val result = controller.sendCustomCommand(command, args)
    result.addListener({
      if (result.isCancelled) return@addListener invoke.reject("播放指令已取消")
      val response = try { result.get() } catch (_: java.util.concurrent.ExecutionException) {
        return@addListener invoke.reject("播放服务没有响应")
      }
      if (response.resultCode != SessionResult.RESULT_SUCCESS) {
        invoke.reject(response.extras.getString("error") ?: "无法执行播放指令")
      } else if (command == snapshotCommand || command == cacheCommand) {
        invoke.resolve(JSObject(unpack(response.extras)))
      } else invoke.resolve()
    }, host.mainExecutor)
  }

  override fun onDestroy(activity: AppCompatActivity) {
    channel = null
    connection?.let(MediaController::releaseFuture)
    connection = null
  }
}
