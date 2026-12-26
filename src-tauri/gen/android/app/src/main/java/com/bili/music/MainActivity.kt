package com.bili.music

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
  private var shown = false
  private var typing = false

  private external fun setDataDir(path: String)

  override fun onCreate(savedInstanceState: Bundle?) {
    setDataDir(filesDir.absolutePath)
    enableEdgeToEdge()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) window.isNavigationBarContrastEnforced = false
    WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
    super.onCreate(savedInstanceState)
    if (resources.configuration.smallestScreenWidthDp >= 600) requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    holdSplash()
  }

  /** 界面画好之前一直留着启动画面，不露出空白页。 */
  private fun holdSplash() {
    val content = findViewById<View>(android.R.id.content)
    content.viewTreeObserver.addOnPreDrawListener(object : ViewTreeObserver.OnPreDrawListener {
      override fun onPreDraw(): Boolean {
        if (shown) content.viewTreeObserver.removeOnPreDrawListener(this)
        return shown
      }
    })
  }

  override fun onWebViewCreate(webView: WebView) {
    page = webView
    ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
      val system = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      // 手机版式上下自己留白，内容能铺到边；平板用的是桌面布局，没有这个概念，整页让出来。
      val phone = resources.configuration.screenWidthDp <= PHONE_WIDTH
      view.updateLayoutParams<ViewGroup.MarginLayoutParams> {
        leftMargin = system.left
        rightMargin = system.right
        topMargin = if (phone) 0 else system.top
        bottomMargin = maxOf(keyboard, if (phone) 0 else system.bottom)
      }
      bars = if (phone) Insets.of(0, system.top, 0, if (keyboard > 0) 0 else system.bottom) else Insets.NONE
      pushBars()
      // 返回键收起键盘时输入框还留着焦点，底部标签就不会回来。
      if (typing && keyboard == 0) page?.evaluateJavascript("document.activeElement?.blur()", null)
      typing = keyboard > 0
      WindowInsetsCompat.CONSUMED
    }
  }

  private fun pushBars() {
    val density = resources.displayMetrics.density
    page?.evaluateJavascript(
      "document.documentElement&&(s=>{s.setProperty('--safe-top','${bars.top / density}px');s.setProperty('--safe-bottom','${bars.bottom / density}px')})(document.documentElement.style)",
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

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    page?.requestApplyInsets()
  }

  fun setBars(light: Boolean) {
    window.decorView.setBackgroundColor(getColor(if (light) R.color.page_light else R.color.launch_background))
    WindowCompat.getInsetsController(window, window.decorView).run {
      isAppearanceLightStatusBars = light
      isAppearanceLightNavigationBars = light
    }
  }

  private companion object {
    /** 和 ui/platform/viewport.ts 的分界一致。 */
    const val PHONE_WIDTH = 760

    init {
      System.loadLibrary("bili_music_lib")
    }
  }
}
