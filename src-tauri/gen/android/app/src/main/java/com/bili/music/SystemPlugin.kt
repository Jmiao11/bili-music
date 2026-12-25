package com.bili.music

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@InvokeArg
class BarsArgs {
  var light = false
}

@InvokeArg
class UrlArgs {
  lateinit var url: String
}

/** Rust 需要的系统能力。地址由 Rust 校验过，这里不接受网页直接传入。 */
@TauriPlugin
class SystemPlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun ready(invoke: Invoke) {
    activity.runOnUiThread { (activity as? MainActivity)?.showPage() }
    invoke.resolve()
  }

  @Command
  fun setBars(invoke: Invoke) {
    val light = invoke.parseArgs(BarsArgs::class.java).light
    activity.runOnUiThread { (activity as? MainActivity)?.setBars(light) }
    invoke.resolve()
  }

  @Command
  fun openUrl(invoke: Invoke) {
    try {
      activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(invoke.parseArgs(UrlArgs::class.java).url)))
      invoke.resolve()
    } catch (_: ActivityNotFoundException) {
      invoke.reject("没有可以打开链接的应用")
    }
  }
}
