package com.bili.music

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.util.concurrent.Executors

@InvokeArg
class BarsArgs {
  var light = false
}

@InvokeArg
class FullscreenArgs {
  var full = false
}

@InvokeArg
class UrlArgs {
  lateinit var url: String
}

@InvokeArg
class AccountArgs {
  lateinit var value: String
}

@InvokeArg
class WebDavArgs {
  lateinit var key: String
  lateinit var action: String
  var value: String? = null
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
  fun videoNetwork(invoke: Invoke) {
    val network = activity.getSystemService(ConnectivityManager::class.java)
    invoke.resolve(JSObject().apply { put("metered", network.isActiveNetworkMetered) })
  }

  @Command
  fun setStageFullscreen(invoke: Invoke) {
    val full = invoke.parseArgs(FullscreenArgs::class.java).full
    activity.runOnUiThread { (activity as? MainActivity)?.setStageFullscreen(full) }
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

  /** 打开登录页。中途关掉不算错误，返回空的结果。 */
  @Command
  fun login(invoke: Invoke) {
    activity.runOnUiThread { startActivityForResult(invoke, Intent(activity, LoginActivity::class.java), "loggedIn") }
  }

  @ActivityCallback
  private fun loggedIn(invoke: Invoke, result: ActivityResult) {
    val found = JSObject()
    result.data?.let { data -> LoginActivity.names.forEach { name -> data.getStringExtra(name)?.let { found.put(name, it) } } }
    invoke.resolve(found)
  }

  private val vault by lazy { AccountVault(activity) }
  // 密钥库有时要几百毫秒，不占界面线程；排队执行，存和清不会交错。
  private val vaultWork = Executors.newSingleThreadExecutor()

  private fun vault(invoke: Invoke, failure: String, action: () -> JSObject?) = vaultWork.execute {
    // 系统给的原因里可能带内部细节，只报固定的说明。
    runCatching(action).fold({ if (it == null) invoke.resolve() else invoke.resolve(it) }, { invoke.reject(failure) })
  }

  @Command
  fun loadAccount(invoke: Invoke) = vault(invoke, "登录凭据无法读取，请重新登录。") { JSObject().apply { put("value", vault.read()) } }

  @Command
  fun saveAccount(invoke: Invoke) {
    val value = invoke.parseArgs(AccountArgs::class.java).value
    vault(invoke, "无法保存登录凭据。") { vault.write(value); null }
  }

  @Command
  fun clearAccount(invoke: Invoke) = vault(invoke, "无法清除登录凭据。") { vault.clear(); null }

  @Command
  fun webDavPassword(invoke: Invoke) {
    val args = invoke.parseArgs(WebDavArgs::class.java)
    vault(invoke, "无法访问 WebDAV 密码，请重新输入。") {
      require(args.key.matches(Regex("[a-f0-9]{64}")))
      val store = AccountVault(activity, "webdav-${args.key}")
      when (args.action) {
        "read" -> JSObject().apply { put("value", store.read()) }
        "write" -> { store.write(requireNotNull(args.value)); null }
        "clear" -> { store.clear(); null }
        else -> error("未知的凭据操作")
      }
    }
  }

  /** 厂商的后台管理页各不相同，也可能不让别的应用打开；打不开就去系统的应用详情页。 */
  @Command
  fun openBackgroundSettings(invoke: Invoke) {
    val pages = when (Build.MANUFACTURER.uppercase()) {
      "HUAWEI" -> listOf("com.huawei.systemmanager" to "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
        "com.huawei.systemmanager" to "com.huawei.systemmanager.appcontrol.activity.StartupAppControlActivity")
      "HONOR" -> listOf("com.hihonor.systemmanager" to "com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
        "com.huawei.systemmanager" to "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity")
      else -> emptyList()
    }.map { (app, page) -> Intent().setClassName(app, page) } +
      Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.packageName, null))
    for (page in pages) {
      try {
        activity.startActivity(page)
        return invoke.resolve()
      } catch (_: ActivityNotFoundException) {
      } catch (_: SecurityException) {
      }
    }
    invoke.reject("打不开系统设置，请手动进入应用管理")
  }
}
