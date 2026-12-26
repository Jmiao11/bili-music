package com.bili.music

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * 登录和 WebDAV 凭据。用系统密钥库里的密钥加密后存成一个文件，密钥拿不出这台设备。
 * 只有界面进程调用 [write] 和 [clear]；[read] 不改任何东西，播放进程也能用。
 */
internal class AccountVault(context: Context, name: String = "account") {
  private val alias = "bili-$name"
  private val file = File(context.noBackupFilesDir, "$name.bin")
  private val draft = File(file.path + ".tmp")
  private val keys by lazy { KeyStore.getInstance("AndroidKeyStore").apply { load(null) } }

  /** 没登录返回 null；文件损坏或密钥没了会抛异常。 */
  fun read(): String? {
    val bytes = try { file.readBytes() } catch (_: FileNotFoundException) { return null }
    val cipher = Cipher.getInstance(CIPHER)
    cipher.init(Cipher.DECRYPT_MODE, checkNotNull(keys.getKey(alias, null)), GCMParameterSpec(128, bytes, 0, IV))
    return String(cipher.doFinal(bytes, IV, bytes.size - IV))
  }

  fun write(text: String) {
    // 密钥可能因系统升级或换锁屏方式而失效，换一把新的再试。
    val bytes = runCatching { encrypt(text) }.getOrElse { keys.deleteEntry(alias); encrypt(text) }
    // 先写完整再改名，播放进程不会读到半个文件。
    FileOutputStream(draft).use { it.write(bytes); it.fd.sync() }
    check(draft.renameTo(file))
  }

  fun clear() {
    draft.delete()
    check(file.delete() || !file.exists())
    keys.deleteEntry(alias)
  }

  private fun encrypt(text: String): ByteArray {
    val key = keys.getKey(alias, null) ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
      init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256).build())
      generateKey() as SecretKey
    }
    val cipher = Cipher.getInstance(CIPHER)
    cipher.init(Cipher.ENCRYPT_MODE, key)
    return cipher.iv + cipher.doFinal(text.toByteArray())
  }

  private companion object {
    const val CIPHER = "AES/GCM/NoPadding"
    const val IV = 12
  }
}
