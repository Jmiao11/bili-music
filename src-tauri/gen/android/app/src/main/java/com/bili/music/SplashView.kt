package com.bili.music

import android.content.Context
import android.graphics.PixelFormat
import android.opengl.GLES30
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import android.view.Choreographer
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.animation.DecelerateInterpolator
import android.webkit.WebView
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CountDownLatch

/** 主体动作的时长，之后循环。 */
private const val MAIN_MS = 1240f

/** 鸿蒙不派发安卓的退场回调，主窗口画好第一帧就撤走启动画面。 */
internal val splashExitCallback = Build.VERSION.SDK_INT >= 31 && Build.MANUFACTURER.uppercase() != "HUAWEI"

internal class SplashView(context: Context, private val firstFrame: () -> Unit, private val finish: (Boolean) -> Unit) :
  SurfaceView(context), SurfaceHolder.Callback2, Choreographer.FrameCallback {
  private val main = Handler(Looper.getMainLooper())
  private val thread = HandlerThread("Splash", Process.THREAD_PRIORITY_DISPLAY).apply { start() }
  private val render = Handler(thread.looper)
  private var stopped = false
  private var page: WebView? = null
  private var hidden = false
  private var landing = false
  private var address: String? = null
  private var readyAt = 0L
  @Volatile var failed = false
    private set
  @Volatile private var closed = false

  // 以下状态只在绘制线程访问，主线程即使卡在 WebView 初始化也不影响出帧和超时。
  private lateinit var gl: SplashGl
  private lateinit var scene: SplashScene
  private var active = false
  private var firstSwap = 0L
  private var start = 0L
  private var reveal = 0L
  private var flight = 0L
  private var bar: SplashTarget? = null
  private var arrived = false
  private var cached = false
  private val pace = context.getSharedPreferences("splash", Context.MODE_PRIVATE)
  private var rate = 1f
  private var w = 0f
  private var h = 0f

  init {
    setZOrderOnTop(true)
    holder.setFormat(PixelFormat.TRANSLUCENT)
    holder.addCallback(this)
    render.post { guarded {
      gl = SplashGl(resources)
      gl.prepare()
    } }
  }

  private inline fun guarded(block: () -> Unit) {
    if (failed || closed) return
    try {
      block()
    } catch (error: RuntimeException) {
      failed = true
      android.util.Log.w("Splash", "绘制失败，保留静态启动画面", error)
      main.post { if (!stopped) finish(true) }
    }
  }

  override fun surfaceCreated(holder: SurfaceHolder) = Unit

  override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
    val density = resources.displayMetrics.density
    render.post { guarded {
      gl.attach(holder.surface)
      GLES30.glViewport(0, 0, width, height)
      w = width / density
      h = height / density
      if (!::scene.isInitialized) scene = SplashScene(gl)
    } }
  }

  override fun surfaceRedrawNeeded(holder: SurfaceHolder) = Unit

  override fun surfaceRedrawNeededAsync(holder: SurfaceHolder, drawingFinished: Runnable) {
    val posted = render.post {
      val first = firstSwap == 0L
      try {
        guarded {
          if (first) scene.draw(w, h, 0f, 0f, 0f, null) else draw(SystemClock.uptimeMillis())
          gl.swap()
        }
      } finally {
        drawingFinished.run()
      }
      guarded {
        if (first) {
          firstSwap = SystemClock.uptimeMillis()
          main.post {
            if (stopped) return@post
            rootView.setBackgroundColor(context.getColor(R.color.launch_background))
            firstFrame()
          }
          val url = scene.load(context)
          cached = url != null
          // 首页准备得比动作快时，按上次的用时稍微加快，让霓虹来得及亮完，不为动画多等。
          rate = (MAIN_MS / pace.getInt("ready", MAIN_MS.toInt())).coerceIn(1f, 1.3f)
          if (splashExitCallback) render.postDelayed({ begin() }, 500) else begin()
          if (url != null) main.post {
            address = url
            if (readyAt != 0L) probe()
          }
        }
        if (!active) {
          active = true
          Choreographer.getInstance().postFrameCallback(this)
        }
      }
    }
    if (!posted) drawingFinished.run()
  }

  /** 系统启动画面撤走了。有的系统不回调，超时也会自己开始。 */
  fun handoff() {
    render.post { begin() }
  }

  private fun begin() {
    if (start == 0L) start = SystemClock.uptimeMillis()
  }

  private fun draw(now: Long) {
    if (reveal == 0L && now - (if (start == 0L) firstSwap else start) >= 10000) {
      reveal = now
      cached = false
      scene.dropCover()
    }
    val exit = if (reveal == 0L) 0f else (now - reveal).coerceAtLeast(0).toFloat()
    val elapsed = if (start == 0L) 0f else (now - start).coerceAtLeast(0).toFloat()
    val t = if (elapsed * rate < MAIN_MS) elapsed * rate else elapsed + MAIN_MS - MAIN_MS / rate
    scene.draw(w, h, t, exit, (now - flight).coerceAtLeast(0).toFloat(), bar)
  }

  override fun doFrame(frameTimeNanos: Long) = guarded {
    if (!active) return
    val now = frameTimeNanos / 1000000
    draw(now)
    gl.swap()
    val done = when {
      bar != null -> now - flight >= if (arrived) 920 else SPLASH_HOLD
      reveal == 0L -> false
      cached -> now - reveal >= 560
      else -> now - reveal >= 500
    }
    if (done) {
      release()
      main.post { if (!stopped) finish(false) }
    } else Choreographer.getInstance().postFrameCallback(this)
  }

  fun ready(webView: WebView?) {
    val now = SystemClock.uptimeMillis()
    readyAt = now
    render.post {
      if (reveal == 0L) reveal = now
      if (start == 0L) start = now else pace.edit().putInt("ready", (now - start).toInt().coerceAtLeast(1)).apply()
    }
    page = webView
    webView?.run {
      scaleX = 1.05f
      scaleY = 1.05f
      animate().scaleX(1f).scaleY(1f).setStartDelay(40).setDuration(460).setInterpolator(DecelerateInterpolator(1.5f)).start()
    }
    if (address != null) probe()
  }

  private fun probe() {
    val view = page ?: return
    if (stopped || !landing && SystemClock.uptimeMillis() - readyAt > 400) return
    view.evaluateJavascript("$SPLASH_TARGET(${JSONObject.quote(address)})") { result ->
      val now = SystemClock.uptimeMillis()
      if (landing) return@evaluateJavascript land(result)
      if (result == null || result == "null") {
        if (!stopped) main.postDelayed({ probe() }, 40)
        return@evaluateJavascript
      }
      hidden = true
      if (stopped || now - readyAt > 400) return@evaluateJavascript restore()
      val bounds = JSONArray(result)
      val scale = view.width / bounds.getDouble(5).toFloat()
      val density = resources.displayMetrics.density
      val location = IntArray(2)
      view.getLocationInWindow(location)
      // getLocationInWindow 包含开洞时的缩放，落点取恢复原尺寸后的位置。
      fun dp(i: Int) = bounds.getDouble(i).toFloat() * scale / density
      val target = SplashTarget(dp(0) + (location[0] + view.pivotX * (view.scaleX - 1)) / density,
        dp(1) + (location[1] + view.pivotY * (view.scaleY - 1)) / density, dp(2), dp(3), dp(4))
      render.post {
        if (!cached) return@post
        flight = now
        bar = target
      }
      landing = true
      main.postDelayed({ probe() }, 500)
    }
  }

  /** 封面停在播放条上，等页面自己的封面显示出来再撤；换了歌就淡出。 */
  private fun land(result: String?) {
    if (stopped) return
    val shown = result != null && result != "null" && JSONArray(result).getInt(6) == 1
    if (shown || result == null || result == "null") {
      restore()
      render.post { if (shown) arrived = true else flight = minOf(flight, SystemClock.uptimeMillis() - SPLASH_HOLD + 160) }
    } else main.postDelayed({ probe() }, 50)
  }

  private fun restore() {
    if (hidden) page?.evaluateJavascript("$SPLASH_TARGET(null)", null)
    hidden = false
  }

  override fun surfaceDestroyed(holder: SurfaceHolder) {
    if (stopped) return thread.join()
    // 返回前必须停止使用旧 Surface，尺寸变化后沿用同一时间线和纹理。
    val detached = CountDownLatch(1)
    val posted = render.post {
      active = false
      Choreographer.getInstance().removeFrameCallback(this)
      gl.detach()
      detached.countDown()
    }
    if (posted) detached.await() else thread.join()
  }

  fun stop() {
    stopped = true
    main.removeCallbacksAndMessages(null)
    restore()
    page?.run {
      animate().cancel()
      scaleX = 1f
      scaleY = 1f
    }
    if (!closed) render.post { release() }
  }

  private fun release() {
    if (closed) return
    closed = true
    Choreographer.getInstance().removeFrameCallback(this)
    gl.release()
    thread.quitSafely()
  }
}
