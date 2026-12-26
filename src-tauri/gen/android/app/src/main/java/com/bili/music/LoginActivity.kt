package com.bili.music

import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.activity.SystemBarStyle
import androidx.activity.addCallback
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.io.File

/**
 * B 站官方登录页。手机号、短信和人机验证都由网页自己处理，这里只在登录完成后取走 Cookie。
 * 跑在单独的进程里，不加载 Rust 和 Tauri，网页数据也和主界面分开，用完整个清掉。
 */
class LoginActivity : AppCompatActivity() {
  private val main = Handler(Looper.getMainLooper())
  private val cookies by lazy { CookieManager.getInstance() }
  private lateinit var page: WebView
  private lateinit var failed: View
  private lateinit var loading: View
  private var seen = false

  /** 调试包可以换成本机的假登录页，正式包没有这个开关。 */
  private val local by lazy {
    val port = File(filesDir, "login-port")
    if (BuildConfig.DEBUG && port.exists()) "http://127.0.0.1:${port.readText().trim()}/" else null
  }

  private fun allowed(url: Uri): Boolean {
    local?.let { return url.toString().startsWith(it) }
    val host = url.host ?: return false
    return url.scheme == "https" && (host == "bilibili.com" || host.endsWith(".bilibili.com"))
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    if (!separated) {
      WebView.setDataDirectorySuffix("login")
      separated = true
    }
    // 标题栏是深色的，状态栏图标固定用浅色。
    SystemBarStyle.dark(Color.TRANSPARENT).let { enableEdgeToEdge(it, it) }
    super.onCreate(savedInstanceState)
    if (resources.configuration.smallestScreenWidthDp >= 600) requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    build()
    onBackPressedDispatcher.addCallback(this) { if (page.canGoBack()) page.goBack() else finish() }
    // 上次可能没来得及清就被系统结束了。
    cookies.removeAllCookies { open() }
  }

  private fun open() {
    if (isFinishing || isDestroyed) return
    failed.visibility = View.GONE
    page.visibility = View.VISIBLE
    page.loadUrl(local ?: "https://passport.bilibili.com/h5-app/passport/login")
    main.removeCallbacksAndMessages(null)
    main.postDelayed(watch, 500)
  }

  /** 登录由网页的请求完成，不一定伴随跳转，所以定时看一眼 Cookie。 */
  private val watch = object : Runnable {
    override fun run() {
      val found = (cookies.getCookie(local ?: "https://www.bilibili.com/") ?: "").split(';').mapNotNull {
        val (name, value) = it.trim().split('=', limit = 2).takeIf { pair -> pair.size == 2 } ?: return@mapNotNull null
        if (name in names && value.isNotEmpty()) name to value else null
      }.toMap()
      val ready = names.take(3).all(found::containsKey)
      // 几个 Cookie 不是同时落下的，多等一轮再取。
      if (ready && seen) return done(found)
      seen = ready
      main.postDelayed(this, 500)
    }
  }

  private fun done(found: Map<String, String>) {
    setResult(RESULT_OK, Intent().apply { found.forEach { (name, value) -> putExtra(name, value) } })
    finish()
  }

  override fun onDestroy() {
    main.removeCallbacksAndMessages(null)
    page.stopLoading()
    page.clearCache(true)
    page.destroy()
    WebStorage.getInstance().deleteAllData()
    cookies.removeAllCookies(null)
    cookies.flush()
    super.onDestroy()
  }

  private inner class Client : WebViewClient() {
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
      // 人机验证会用到别家的内嵌页，只拦想拉起其他应用的地址。
      if (!request.isForMainFrame) return request.url.scheme != "https"
      return !allowed(request.url)
    }

    // 提交表单的跳转不经过上面那个回调，在真正发请求前再拦一次。
    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
      if (request.isForMainFrame && !allowed(request.url)) WebResourceResponse("text/plain", "utf-8", 403, "Blocked", null, "".byteInputStream())
      else null

    override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) { loading.visibility = View.VISIBLE }

    override fun onPageFinished(view: WebView, url: String) { loading.visibility = View.INVISIBLE }

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
      if (!request.isForMainFrame) return
      page.visibility = View.GONE
      failed.visibility = View.VISIBLE
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
      finish()
      return true
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  private fun build() {
    val space = (16 * resources.displayMetrics.density).toInt()
    fun text(size: Float, content: String) = TextView(this).apply {
      text = content
      textSize = size
      setTextColor(getColor(R.color.launch_text))
    }
    page = WebView(this).apply {
      settings.javaScriptEnabled = true
      settings.domStorageEnabled = true
      settings.allowFileAccess = false
      settings.allowContentAccess = false
      // 不让系统的自动填充记住手机号和密码。
      importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
      webViewClient = Client()
    }
    loading = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply { isIndeterminate = true }
    failed = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      visibility = View.GONE
      addView(text(15f, "打不开 B 站登录页，请检查网络").apply { setPadding(0, 0, 0, space) }, WRAP_CONTENT, WRAP_CONTENT)
      addView(Button(context).apply { text = "重试"; setOnClickListener { open() } }, WRAP_CONTENT, WRAP_CONTENT)
    }
    val bar = LinearLayout(this).apply {
      gravity = Gravity.CENTER_VERTICAL
      setPadding(space, 0, 0, 0)
      addView(text(17f, "登录 B 站"), LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
      addView(text(15f, "关闭").apply {
        setPadding(space, space, space, space)
        isClickable = true
        isFocusable = true
        setOnClickListener { finish() }
      })
    }
    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      addView(bar, MATCH_PARENT, WRAP_CONTENT)
      addView(loading, MATCH_PARENT, space / 4)
      addView(FrameLayout(context).apply { addView(page); addView(failed) }, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
    }
    ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
      val room = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
      view.setPadding(room.left, room.top, room.right, room.bottom)
      WindowInsetsCompat.CONSUMED
    }
    setContentView(root)
  }

  companion object {
    /** 前三个缺一不可，最后一个有就带上。 */
    val names = listOf("SESSDATA", "bili_jct", "DedeUserID", "DedeUserID__ckMd5")
    private var separated = false
  }
}
