package com.bili.music

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.provider.Settings
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.util.concurrent.Executors
import kotlin.math.roundToInt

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
class DocumentArgs {
  lateinit var file: String
  lateinit var mime: String
  var title: String? = null
  var limit: Long = 0
}

@InvokeArg
class WallpaperArgs {
  lateinit var file: String
  var edge = 0
  var quality = 0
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

  private val updates = UpdateApk(activity)

  @Command
  fun updateSpace(invoke: Invoke) {
    invoke.resolve(JSObject().apply { put("bytes", activity.cacheDir.usableSpace) })
  }

  @Command
  fun updateApk(invoke: Invoke) = updates.check(invoke)

  @Command
  fun openUpdatePermission(invoke: Invoke) {
    val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.fromParts("package", activity.packageName, null))
    activity.runOnUiThread {
      try {
        startActivityForResult(invoke, intent, "updatePermissionReturned")
      } catch (_: ActivityNotFoundException) {
        invoke.reject("无法打开安装权限设置，请在系统设置里允许 Bili Music 安装应用。")
      } catch (_: SecurityException) {
        invoke.reject("系统阻止了授权，请在系统设置里允许 Bili Music 安装应用。")
      }
    }
  }

  @ActivityCallback
  private fun updatePermissionReturned(invoke: Invoke, result: ActivityResult) {
    // 部分系统即使授权也返回 RESULT_CANCELED，直接查当前权限。
    try {
      if (activity.packageManager.canRequestPackageInstalls()) invoke.resolve()
      else invoke.reject("还没有允许 Bili Music 安装应用。可以重试授权，或打开下载页。")
    } catch (_: SecurityException) {
      invoke.reject("系统阻止了安装，请检查安装权限或打开下载页。")
    }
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

  private val wallpaperWork = Executors.newSingleThreadExecutor()

  @Command
  fun decodeWallpaper(invoke: Invoke) {
    val args = invoke.parseArgs(WallpaperArgs::class.java)
    wallpaperWork.execute {
      try {
        require(args.file.matches(Regex("document-[a-f0-9]{32}[.]img")))
        val file = File(activity.cacheDir, args.file)
        val bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
          decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
          val size = info.size
          val scale = args.edge.toDouble() / maxOf(size.width, size.height)
          if (scale < 1) decoder.setTargetSize(
            (size.width * scale).roundToInt().coerceAtLeast(1),
            (size.height * scale).roundToInt().coerceAtLeast(1)
          )
        }
        try {
          file.outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.JPEG, args.quality, it)) }
        } finally {
          bitmap.recycle()
        }
        invoke.resolve()
      } catch (_: OutOfMemoryError) {
        invoke.reject("内存不足，请选择尺寸较小的背景图")
      } catch (_: Exception) {
        invoke.reject("无法处理背景图，请检查图片是否损坏或换一张图片")
      }
    }
  }

  private var pickingDocument = false

  @Command
  fun document(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentArgs::class.java)
    val intent = Intent(if (args.title == null) Intent.ACTION_OPEN_DOCUMENT else Intent.ACTION_CREATE_DOCUMENT)
      .addCategory(Intent.CATEGORY_OPENABLE).setType(args.mime)
    args.title?.let { intent.putExtra(Intent.EXTRA_TITLE, it) }
    activity.runOnUiThread {
      if (pickingDocument) return@runOnUiThread invoke.reject("请先完成上一次文件选择")
      pickingDocument = true
      try {
        startActivityForResult(invoke, intent, "documentSelected")
      } catch (_: ActivityNotFoundException) {
        pickingDocument = false
        invoke.reject("无法打开系统文件选择器")
      } catch (_: SecurityException) {
        pickingDocument = false
        invoke.reject("系统禁止访问文件选择器")
      }
    }
  }

  @ActivityCallback
  private fun documentSelected(invoke: Invoke, result: ActivityResult) {
    pickingDocument = false
    if (result.resultCode == Activity.RESULT_CANCELED) return invoke.resolve()
    val uri = result.data?.data
    if (result.resultCode != Activity.RESULT_OK || uri == null || uri.scheme != "content") {
      return invoke.reject("系统未返回可用的文件")
    }
    val args = invoke.parseArgs(DocumentArgs::class.java)
    // 云端的文档可能只能顺序读写，先经过私有缓存。显示名不参与路径拼接。
    Thread {
      val resolver = activity.contentResolver
      try {
        require(args.file.matches(Regex("document-[a-f0-9]{32}[.]img")))
        val file = File(activity.cacheDir, args.file)
        if (args.title == null) {
          var total = 0L
          requireNotNull(resolver.openInputStream(uri)).use { input ->
            file.outputStream().use { output ->
              val buffer = ByteArray(64 * 1024)
              while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                total += count
                if (total > args.limit) break
                output.write(buffer, 0, count)
              }
            }
          }
          if (total > args.limit) return@Thread invoke.reject("文件超过 " + args.limit / 1048576 + " MiB")
        } else {
          file.inputStream().use { input ->
            requireNotNull(resolver.openOutputStream(uri, "wt")).use { output -> input.copyTo(output) }
          }
        }
      } catch (_: Exception) {
        return@Thread invoke.reject(if (args.title == null) "无法读取所选文件" else "无法写入所选位置")
      }
      val name = runCatching {
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
          if (it.moveToFirst()) it.getString(0) else null
        }
      }.getOrNull()
      invoke.resolve(JSObject().apply { put("name", name ?: args.title ?: "所选文件") })
    }.start()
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
