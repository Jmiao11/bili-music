package com.bili.music

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.net.Uri
import androidx.media3.common.MediaMetadata
import androidx.media3.common.util.BitmapLoader
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSourceBitmapLoader
import androidx.media3.session.CacheBitmapLoader
import com.google.common.util.concurrent.ListenableFuture
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.util.concurrent.Executors

private const val SIDE = 384
private val Context.coverFile get() = File(cacheDir, "splash-cover")

// 两个进程只交换一个完整文件。缓存可能被系统回收，也可能损坏。
internal fun Context.readSplashCover(): Pair<String, Bitmap>? = runCatching {
  DataInputStream(coverFile.inputStream().buffered()).use { input ->
    val address = input.readUTF()
    require(address.startsWith("https://"))
    require(input.available() in 1..SIDE * SIDE * 5)
    val bytes = input.readBytes()
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    require(bounds.outWidth in 1..SIDE && bounds.outHeight == bounds.outWidth)
    address to requireNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size))
  }
}.getOrNull()

@UnstableApi
internal class SplashCoverLoader(
  private val context: Context,
  private val loader: BitmapLoader = CacheBitmapLoader(DataSourceBitmapLoader.Builder(context).build()),
) : BitmapLoader by loader {
  private val file = context.coverFile
  private var saved: String? = null
  @Volatile private var current: String? = null
  private companion object {
    val writer = Executors.newSingleThreadExecutor()
  }

  /** 缓存只对当前这首歌有效，换歌或清空就作废，下次开屏不会拿错封面。 */
  fun keep(address: String) {
    if (address == current) return
    current = address
    writer.execute {
      if (saved == null) saved = context.readSplashCover()?.let { (key, image) -> image.recycle(); key }
      if (saved != address) {
        file.delete()
        saved = null
      }
    }
  }

  override fun loadBitmap(uri: Uri) = remember(uri, loader.loadBitmap(uri))

  override fun loadBitmapFromMetadata(metadata: MediaMetadata): ListenableFuture<Bitmap>? {
    val result = loader.loadBitmapFromMetadata(metadata) ?: return null
    val uri = metadata.artworkUri ?: return result
    return if (metadata.artworkData == null) remember(uri, result) else result
  }

  private fun remember(uri: Uri, result: ListenableFuture<Bitmap>): ListenableFuture<Bitmap> {
    // 只旁听通知已有的加载，失败、取消或缓存写入失败都不改变通知结果。
    result.addListener({
      runCatching {
        val source = result.get()
        val address = uri.toString()
        if (address != current || saved == address && file.exists()) return@runCatching
        val crop = minOf(source.width, source.height)
        val left = (source.width - crop) / 2
        val top = (source.height - crop) / 2
        val side = minOf(crop, SIDE)
        val square = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
        val temp = File(file.parent, "splash-cover.tmp")
        try {
          Canvas(square).drawBitmap(source, Rect(left, top, left + crop, top + crop),
            Rect(0, 0, side, side), Paint(Paint.FILTER_BITMAP_FLAG))
          DataOutputStream(temp.outputStream().buffered()).use {
            it.writeUTF(address)
            check(square.compress(Bitmap.CompressFormat.PNG, 100, it))
          }
          check(temp.renameTo(file))
          saved = address
        } finally {
          square.recycle()
          temp.delete()
        }
      }
    }, writer)
    return result
  }
}
