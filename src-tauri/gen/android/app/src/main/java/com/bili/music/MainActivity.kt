package com.bili.music

import android.animation.ValueAnimator
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updateLayoutParams

/** 只负责系统这一层：私有目录、安全区、键盘和启动画面。业务都在 Rust 和网页里。 */
class MainActivity : TauriActivity() {
  private var page: WebView? = null
  private var bars = Insets.NONE
  private var edges = Insets.NONE
  private val blurInput = Runnable { page?.evaluateJavascript("document.activeElement?.blur()", null) }
  private var shown = false
  private var resized = false
  private var splash: SplashView? = null
  private var lightBars = false
  private var typing = false

  private external fun setDataDir(path: String)

  override fun onCreate(savedInstanceState: Bundle?) {
    setDataDir(filesDir.absolutePath)
    enableEdgeToEdge()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) window.isNavigationBarContrastEnforced = false
    val cold = !created && savedInstanceState == null
    created = true
    if (cold && ValueAnimator.areAnimatorsEnabled()) {
      // 开屏的第一帧出来后仍不画网页：边加载边画要多花一百多毫秒，反正也被开屏盖着。
      splash = SplashView(this, { if (!shown) holdSplash() }) { failed ->
        if (failed && !shown) holdSplash()
        removeSplash()
      }
    }
    WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
    updateOrientation(resources.configuration)
    super.onCreate(savedInstanceState)
    if (splash?.failed == true) removeSplash()
    if (splashExitCallback && splash != null) {
      splashScreen.setOnExitAnimationListener {
        it.remove()
        splash?.handoff()
      }
    }
    // Wry 稍后会替换整个内容区，开屏放在它的外面。
    splash?.let {
      (window.decorView as ViewGroup).addView(it)
      barIcons(false)
    } ?: holdSplash()
  }

  private fun removeSplash() {
    val view = splash ?: return
    splash = null
    view.stop()
    (window.decorView as ViewGroup).removeView(view)
    finishReveal()
  }

  private fun finishReveal() {
    applyBars(lightBars)
    if (shown) page?.evaluateJavascript("window.splashFinished = true; window.onSplashFinished?.()", null)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    val screen = window.decorView.display ?: return
    val current = screen.mode
    val rate = screen.supportedModes
      .filter { it.physicalWidth == current.physicalWidth && it.physicalHeight == current.physicalHeight }
      .maxOfOrNull { it.refreshRate } ?: return
    if (rate > 60f) window.attributes = window.attributes.apply { preferredRefreshRate = rate }
  }

  /** 界面画好之前一直留着启动画面，不露出空白页。 */
  private fun holdSplash() {
    val content = findViewById<View>(android.R.id.content)
    content.viewTreeObserver.addOnPreDrawListener(object : ViewTreeObserver.OnPreDrawListener {
      override fun onPreDraw(): Boolean {
        val draw = shown || resized
        if (draw) content.viewTreeObserver.removeOnPreDrawListener(this)
        return draw
      }
    })
  }

  override fun onWebViewCreate(webView: WebView) {
    page = webView
    ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
      val system = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      val gestures = insets.getInsets(WindowInsetsCompat.Type.systemGestures())
      view.updateLayoutParams<ViewGroup.MarginLayoutParams> {
        leftMargin = system.left
        rightMargin = system.right
        bottomMargin = keyboard
      }
      bars = Insets.of(0, system.top, 0, if (keyboard > 0) 0 else system.bottom)
      edges = Insets.subtract(gestures, Insets.of(system.left, 0, system.right, keyboard))
      pushBars()
      // 转屏或分屏时键盘高度会短暂归零，等它稳定后才恢复底部标签。
      if (keyboard > 0) view.removeCallbacks(blurInput)
      else if (typing) view.postDelayed(blurInput, 350)
      typing = keyboard > 0
      WindowInsetsCompat.CONSUMED
    }
  }

  private fun pushBars() {
    val density = resources.displayMetrics.density
    fun px(value: Int) = "${value.coerceAtLeast(0) / density}px"
    page?.evaluateJavascript(
      """document.documentElement&&(s=>{
        s.setProperty('--safe-top','${px(bars.top)}');
        s.setProperty('--safe-bottom','${px(bars.bottom)}');
        s.setProperty('--edge-left','${px(edges.left)}');
        s.setProperty('--edge-right','${px(edges.right)}');
        s.setProperty('--edge-bottom','${px(edges.bottom)}');
      })(document.documentElement.style)""",
      null,
    )
  }

  /** 网页说准备好了：等它真正画出这一帧，再撤掉启动画面。 */
  fun showPage() {
    if (shown) return
    pushBars()
    // 后加的先处理，盖过 wry 和 Tauri 自带的那两个。
    onBackPressedDispatcher.addCallback(this, back)
    val reveal = {
      shown = true
      window.decorView.invalidate()
      reportFullyDrawn()
      splash?.ready(page) ?: finishReveal()
    }
    page?.postVisualStateCallback(0, object : WebView.VisualStateCallback() {
      override fun onComplete(requestId: Long) = reveal()
    }) ?: reveal()
  }

  /** 直接问网页有没有关掉一层，没有才退到后台。自带的办法看网页历史，而 WebView 会跳过没有点击时加进去的记录。 */
  private val back = object : OnBackPressedCallback(true) {
    override fun handleOnBackPressed() {
      page?.evaluateJavascript("dispatchEvent(new Event('bili-back',{cancelable:true}))") { ignored ->
        if (ignored != "false") moveTaskToBack(true)
      }
    }
  }

  /** 网页还没准备好时按返回：退到后台，和系统桌面应用的习惯一致，再打开不用重新启动。 */
  @Deprecated("Tauri 的返回处理最后会调用这里")
  override fun onBackPressed() {
    @Suppress("DEPRECATION")
    if (onBackPressedDispatcher.hasEnabledCallbacks()) super.onBackPressed() else moveTaskToBack(true)
  }

  // 锁屏时部分 WebView 没有及时派发 visibilitychange。
  override fun onPause() {
    removeSplash()
    page?.evaluateJavascript("dispatchEvent(new Event('bili-pause'))", null)
    super.onPause()
  }

  override fun onDestroy() {
    removeSplash()
    super.onDestroy()
  }

  override fun onResume() {
    super.onResume()
    page?.evaluateJavascript("dispatchEvent(new Event('bili-resume'))", null)
  }

  private var stageFullscreen = false

  fun setStageFullscreen(full: Boolean) {
    stageFullscreen = full
    updateOrientation(resources.configuration)
  }

  private fun updateOrientation(config: Configuration) {
    // 分屏时系统不理会方向，报来的也是小窗的尺寸，退出分屏后再判断。
    if (isInMultiWindowMode) return
    val orientation = when {
      config.smallestScreenWidthDp >= 600 -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
      stageFullscreen -> ActivityInfo.SCREEN_ORIENTATION_SENSOR
      else -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
    }
    if (requestedOrientation != orientation) requestedOrientation = orientation
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    // 系统要等主窗口按新尺寸画完才结束转屏，开屏期间也得放行。
    if (splash != null) resized = true
    updateOrientation(newConfig)
    // WebView 只在创建时读一次系统字号；改了以后通知网页重新量行高。
    page?.settings?.textZoom = (newConfig.fontScale * 100).toInt()
    page?.evaluateJavascript("dispatchEvent(new Event('resize'))", null)
    page?.requestApplyInsets()
  }

  fun setBars(light: Boolean) {
    // 导入备份后网页会重载，原窗口的安全区没变，系统不会重新分发。
    if (shown) pushBars()
    lightBars = light
    if (splash == null) applyBars(light)
  }

  private fun applyBars(light: Boolean) {
    window.decorView.setBackgroundColor(getColor(if (light) R.color.page_light else R.color.launch_background))
    barIcons(light)
  }

  private fun barIcons(light: Boolean) {
    WindowCompat.getInsetsController(window, window.decorView).run {
      isAppearanceLightStatusBars = light
      isAppearanceLightNavigationBars = light
    }
  }

  private companion object {
    var created = false
    init {
      System.loadLibrary("bili_music_lib")
    }
  }
}
