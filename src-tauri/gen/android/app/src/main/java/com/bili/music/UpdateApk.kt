package com.bili.music

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import androidx.core.content.FileProvider
import app.tauri.annotation.InvokeArg
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Executors

@InvokeArg
class UpdateArgs {
  lateinit var version: String
  var size: Long = 0
  var digest: String? = null
  var file: String? = null
  var install = false
}

internal class UpdateApk(private val activity: Activity) {
  private val pm = activity.packageManager
  private val shared = File(activity.cacheDir, "updates")
  private val staged = File(activity.cacheDir, "update-staging.apk")
  private val worker = Executors.newSingleThreadExecutor()

  init {
    // 系统安装成功后进程会重启。即使离线，也要清掉已安装的包和中断的临时文件。
    worker.execute {
      staged.delete()
      File(activity.cacheDir, "update-staging.part").delete()
      shared.listFiles()?.forEach { apk ->
        if (apk.extension == "part" || apk.extension == "apk" &&
          (pm.getPackageArchiveInfo(apk.path, 0)?.longVersionCode ?: 0) <= BuildConfig.VERSION_CODE) {
          apk.delete()
        }
      }
    }
  }

  private fun matchesDigest(apk: File, digest: String): Boolean {
    val hash = MessageDigest.getInstance("SHA-256")
    apk.inputStream().use { input ->
      val chunk = ByteArray(64 * 1024)
      while (true) {
        val count = input.read(chunk)
        if (count < 0) break
        hash.update(chunk, 0, count)
      }
    }
    return digest.equals("sha256:" + hash.digest().joinToString("") { "%02x".format(it) }, ignoreCase = true)
  }

  @Suppress("DEPRECATION")
  private fun invalid(apk: File, args: UpdateArgs): String? {
    if (apk.length() != args.size || args.digest?.let { !matchesDigest(apk, it) } == true) return "安装包内容校验失败，请重新下载。"
    val flags = PackageManager.GET_SIGNING_CERTIFICATES
    // Android 9、10 读安装包时，只有带上旧标志才会收集证书，否则 signingInfo 为空。
    val candidate = pm.getPackageArchiveInfo(apk.path, flags or PackageManager.GET_SIGNATURES)
      ?: return "无法识别安装包，请重新下载。"
    val current = pm.getPackageInfo(activity.packageName, flags)
    if (candidate.packageName != current.packageName) return "安装包不是这个应用的，请重新下载。"
    if (candidate.longVersionCode <= current.longVersionCode) return "安装包版本不高于当前版本，请重新检查更新。"
    if (candidate.versionName != args.version) return "安装包版本与发布信息不一致，请重新下载。"
    val signers = candidate.signingInfo?.apkContentsSigners?.toSet()
    if (signers.isNullOrEmpty() || signers != current.signingInfo?.apkContentsSigners?.toSet()) {
      return "安装包签名与当前应用不同，已阻止安装。"
    }
    return null
  }

  fun check(invoke: Invoke) {
    val args = invoke.parseArgs(UpdateArgs::class.java)
    worker.execute {
      try {
        val apk = args.file?.let { name ->
          require(name == File(name).name && name.startsWith("update-${args.version}-") && name.endsWith(".apk"))
          File(shared, name)
        } ?: staged
        require(!args.install || apk != staged)
        val error = invalid(apk, args)
        if (error != null) {
          if (apk.exists() && !apk.delete()) return@execute invoke.reject("无法删除无效的安装包，请清理应用缓存。")
          invoke.resolve(JSObject().apply { put("status", "invalid"); put("message", error) })
        } else if (!args.install) {
          invoke.resolve(JSObject().apply { put("status", "ready") })
        } else if (!pm.canRequestPackageInstalls()) {
          invoke.resolve(JSObject().apply { put("status", "permission") })
        } else {
          val uri = FileProvider.getUriForFile(activity, activity.packageName + ".updates", apk)
          val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          activity.startActivity(intent)
          invoke.resolve(JSObject().apply { put("status", "system") })
        }
      } catch (_: ActivityNotFoundException) {
        invoke.reject("没有可用的系统安装程序，请打开下载页。")
      } catch (_: SecurityException) {
        invoke.reject("系统阻止了安装，请检查安装权限或打开下载页。")
      } catch (_: Exception) {
        invoke.reject("无法读取或打开安装包，请重试或打开下载页。")
      }
    }
  }
}
