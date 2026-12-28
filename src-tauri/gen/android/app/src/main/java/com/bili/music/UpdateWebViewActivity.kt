package com.bili.music

import android.app.Activity
import android.app.Application
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.webkit.WebSettings
import android.webkit.WebView
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.core.app.AppComponentFactory

/** 界面最低要求的 Chromium 主版本，低于它页面会白屏。 */
private const val MIN_CHROMIUM = 113

private fun major(version: String?): Int = version?.substringBefore('.')?.toIntOrNull() ?: 0

/** WebView 自报的内核版本；系统里没有 WebView 时为空。 */
private fun chromiumVersion(context: Context): String? =
  runCatching { WebSettings.getDefaultUserAgent(context) }.getOrNull()?.let { Regex("Chrome/([0-9.]+)").find(it)?.groupValues?.get(1) }

/** 多数系统的包版本就是内核版本，不用启动 WebView 就能判断；华为等厂商另编版本号，看着偏低时再问内核。 */
private fun webViewReady(context: Context): Boolean =
  major(WebView.getCurrentWebViewPackage()?.versionName) >= MIN_CHROMIUM || major(chromiumVersion(context)) >= MIN_CHROMIUM

/** 系统创建主界面之前先看 WebView 版本，太旧就换成提示页，Rust 和网页都不会启动。 */
class AppFactory : AppComponentFactory() {
  companion object {
    // 刚开机或组件更新时，系统会中途换一个新的 AppFactory，但不再创建应用，所以不能只存在实例里。
    private var application: Application? = null
  }

  override fun instantiateApplicationCompat(cl: ClassLoader, className: String): Application =
    super.instantiateApplicationCompat(cl, className).also { application = it }

  override fun instantiateActivityCompat(cl: ClassLoader, className: String, intent: Intent?): Activity =
    if (className == MainActivity::class.java.name && application?.let(::webViewReady) == false) UpdateWebViewActivity()
    else super.instantiateActivityCompat(cl, className, intent)
}

/** 纯原生界面，不依赖 WebView。由 AppFactory 代替 MainActivity 创建，不用在清单里登记。 */
class UpdateWebViewActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.setBackgroundDrawableResource(R.color.launch_background)
    val space = (24 * resources.displayMetrics.density).toInt()
    fun text(size: Float, content: String) = TextView(this).apply {
      text = content
      textSize = size
      gravity = Gravity.CENTER
      setTextColor(getColor(R.color.launch_text))
      setPadding(0, 0, 0, space / 2)
    }
    val installed = WebView.getCurrentWebViewPackage()
    val versions = listOfNotNull(
      "当前 WebView：" + (chromiumVersion(this) ?: "没有找到"),
      installed?.let { "WebView 组件：${it.packageName} ${it.versionName}" },
      "安卓版本：${Build.VERSION.RELEASE}（API ${Build.VERSION.SDK_INT}）",
    ).joinToString("\n")
    setContentView(LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      fitsSystemWindows = true
      setPadding(space, space, space, space)
      addView(text(22f, "请更新系统 WebView"))
      addView(text(15f, "Bili Music 的界面需要 WebView $MIN_CHROMIUM 或更新的版本。"))
      addView(text(14f, versions))
      addView(text(15f, "可以在应用商店更新 WebView 组件；找不到的话，升级一次系统通常也会带上。"))
      addView(Button(context).apply { text = "打开应用商店"; setOnClickListener { openStore() } })
      addView(Button(context).apply { text = "更新好了，重新打开"; setOnClickListener { restartIfReady() } })
    })
  }

  private fun openStore() {
    val name = WebView.getCurrentWebViewPackage()?.packageName ?: "com.google.android.webview"
    try {
      startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$name")))
    } catch (_: ActivityNotFoundException) {
      Toast.makeText(this, "没有找到应用商店，请手动更新", Toast.LENGTH_LONG).show()
    }
  }

  private fun restartIfReady() {
    if (webViewReady(this)) recreate()
    else Toast.makeText(this, "WebView 还是旧版本", Toast.LENGTH_LONG).show()
  }

  /** 从应用商店更新完回来，自动进入应用。recreate 会再经过 AppFactory。 */
  override fun onRestart() {
    super.onRestart()
    if (webViewReady(this)) recreate()
  }
}
