package com.bili.music

import android.app.Activity
import android.content.ComponentName
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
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
internal val hiddenCommand = SessionCommand("playback.hidden", Bundle.EMPTY)
private const val TIMEOUT_MS = 10_000L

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
  private val main = Handler(host.mainLooper)
  private var connection: Connection? = null
  private var bound: MediaController? = null
  private var channel: Channel? = null
  private var visible = false
  private var cachePending = false

  // 后台不唤醒 WebView 查歌词和刷新资料。回前台只补最新状态，日志按序号统一归并。
  init {
    host.runOnUiThread {
      (host as AppCompatActivity).lifecycle.addObserver(object : DefaultLifecycleObserver {
        override fun onStart(owner: LifecycleOwner) {
          visible = true
          if (channel != null || connection != null) connectService()
        }

        override fun onStop(owner: LifecycleOwner) {
          visible = false
          bound?.sendCustomCommand(hiddenCommand, Bundle.EMPTY)
        }
      })
    }
  }

  private inner class Connection : MediaController.Listener {
    val future = MediaController.Builder(host, SessionToken(host, ComponentName(host, PlaybackService::class.java)))
      .setConnectionHints(Bundle().apply { putBoolean("hidden", !visible) })
      .setListener(this).buildAsync()

    override fun onCustomCommand(controller: MediaController, command: SessionCommand, args: Bundle): ListenableFuture<SessionResult> {
      if (command == stateCommand) {
        val state = JSObject(args.getString("state")!!)
        if (state.optBoolean("cacheUpdated")) cachePending = true
        if (visible && connection === this && channel != null) {
          if (cachePending) state.put("cacheUpdated", true)
          channel?.send(state)
          cachePending = false
        }
      }
      return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
    }

    override fun onDisconnected(controller: MediaController) {
      if (bound === controller) bound = null
      if (connection !== this) return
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

  private fun connectService(): Connection {
    val next = Connection()
    connection = next
    val future = next.future
    val timeout = Runnable { if (!future.isDone) future.cancel(false) }
    main.postDelayed(timeout, TIMEOUT_MS)
    future.addListener({
      main.removeCallbacks(timeout)
      if (connection !== next) {
        MediaController.releaseFuture(future)
        return@addListener
      }
      val controller = try { if (future.isCancelled) null else future.get() }
        catch (_: java.util.concurrent.ExecutionException) { null }
      if (controller == null || !controller.isConnected) {
        connection = null
        return@addListener
      }
      // 暂停时旧控制器是服务唯一的绑定，必须等新连接可用才能释放。
      val previous = bound
      bound = controller
      if (!visible) controller.sendCustomCommand(hiddenCommand, Bundle.EMPTY)
      previous?.release()
    }, host.mainExecutor)
    return next
  }

  private fun connect(invoke: Invoke, action: (MediaController) -> Unit) {
    host.runOnUiThread {
      val link = connection ?: connectService()
      val future = link.future
      future.addListener({
        if (future.isCancelled) return@addListener invoke.reject("播放服务连接超时或已关闭")
        val controller = try { future.get() } catch (_: java.util.concurrent.ExecutionException) {
          return@addListener invoke.reject("无法连接播放服务")
        }
        if (connection === link && controller.isConnected) action(controller) else invoke.reject("播放服务已断开")
      }, host.mainExecutor)
    }
  }

  private fun request(invoke: Invoke, command: SessionCommand, args: Bundle) = connect(invoke) { controller ->
    val result = controller.sendCustomCommand(command, args)
    val link = connection
    var timedOut = false
    val timeout = Runnable {
      if (result.isDone) return@Runnable
      timedOut = true
      if (connection === link) {
        connection = null
        bound = null
        controller.release()
      }
      invoke.reject("播放指令超时，请重试")
    }
    main.postDelayed(timeout, TIMEOUT_MS)
    result.addListener({
      main.removeCallbacks(timeout)
      if (timedOut) return@addListener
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
    val latest = connection
    connection = null
    latest?.future?.cancel(false)
    bound?.release()
    bound = null
  }
}
