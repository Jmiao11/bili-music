package com.bili.music

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import kotlin.math.*

internal data class SplashTarget(val x: Float, val y: Float, val width: Float, val height: Float, val radius: Float)

/** 落进播放条后最多停这么久，最后 160 毫秒淡出。 */
internal const val SPLASH_HOLD = 2200L
private const val PI_F = 3.1415927f
private const val DX = 464.3f
private const val DY = 630f
private fun seg(t: Float, a: Int, b: Int) = ((t - a) / (b - a)).coerceIn(0f, 1f)
private fun mix(a: Float, b: Float, t: Float) = a + (b - a) * t
private fun out(p: Float) = 1 - (1 - p).pow(3)
private fun ease(p: Float) = if (p < .5f) 4 * p * p * p else 1 - 4 * (1 - p).pow(3)
private fun spring(ms: Float, f: Int, d: Int) = if (ms <= 0) 0f else sin(ms * f / 1000) * exp(-ms * d / 1000)
private fun spin(t: Float): Float {
  val s = max(0f, (t - 885) / 1000)
  return if (s < .5f) 600 * s * s else 150 + (s - .5f) * 600
}

private fun climb(t: Float): Float {
  val p = seg(t, 90, 380) - 1
  return when {
    t < 380 -> mix(290f, 30f, 1 + 1.9f * p.pow(3) + .9f * p * p)
    t < 560 -> 30 + 3 * sin(seg(t, 380, 560) * PI_F)
    t < 630 -> 30 + 14 * sin(seg(t, 560, 630) * PI_F / 2)
    t < 730 -> 44 - 51 * out(seg(t, 630, 730))
    t < 790 -> -7 + 14 * seg(t, 730, 790).pow(2)
    else -> 7 * exp(-(t - 790) / 45) * cos((t - 790) / 38)
  }
}

// 外层用 dp，唱机和人物按原图的 1024 单位排版。所有矩阵只在绘制线程使用。
internal class SplashScene(private val gl: SplashGl) {
  private val stage = Matrix()
  private val part = Matrix()
  private val local = Matrix()
  private val plane = FloatArray(9)
  private val waves = FloatArray(12)
  private val body = gl.texture(R.drawable.splash_body)
  private val disc = gl.texture(R.drawable.splash_disc)
  private val arm = gl.texture(R.drawable.splash_arm)
  private var head = 0
  private var blink = 0
  private var left = 0
  private var right = 0
  private var neon = 0
  private var note1 = 0
  private var note2 = 0
  private var word = 0
  private var shine = 0
  private var cover = 0

  fun load(context: Context): String? {
    left = gl.texture(R.drawable.splash_arm_left)
    head = gl.texture(R.drawable.splash_head)
    right = gl.texture(R.drawable.splash_arm_right)
    blink = gl.texture(R.drawable.splash_head_rest)
    neon = gl.texture(R.drawable.splash_neon)
    note1 = gl.texture(R.drawable.splash_note1)
    note2 = gl.texture(R.drawable.splash_note2)
    val mark = Bitmap.createBitmap(1237, 268, Bitmap.Config.ARGB_8888)
    context.getDrawable(R.drawable.splash_word)!!.apply {
      setBounds(0, 0, mark.width, mark.height)
      draw(Canvas(mark))
    }
    word = gl.texture(mark)
    val arcs = Bitmap.createBitmap(768, 768, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(arcs)
    canvas.scale(2f, 2f)
    canvas.translate(192f, 192f)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = 0xffffd9d2.toInt()
      strokeWidth = 1.6f
      style = Paint.Style.STROKE
    }
    fun arc(r: Float, start: Float, sweep: Float) =
      canvas.drawArc(-r, -r, r, r, start * 180 / PI_F, sweep * 180 / PI_F, false, paint)
    arc(182f, .4f, .5f)
    arc(160f, 2.6f, .7f)
    arc(132f, 4.6f, .45f)
    arc(108f, 1.4f, .6f)
    shine = gl.texture(arcs)
    val (url, bitmap) = context.readSplashCover() ?: return null
    cover = gl.texture(bitmap)
    return url
  }

  fun dropCover() { cover = 0 }

  fun draw(w: Float, h: Float, t: Float, exit: Float, flight: Float, target: SplashTarget?) {
    val c = minOf(w * .954f, h * .65f, 560f)
    val u0 = c / 1024
    val zoom = ease(seg(t, 0, 560))
    val u = mix(.213f, u0, zoom) * (1 + .05f * seg(t, 560, 1900))
    val ox = w / 2
    val oy = h / 2 + 126 * u0 * zoom
    val x = ox + (DX - 509) * u
    val y = oy + (DY - 633) * u
    val lit = out(seg(t, 890, 1180))
    val flash = if (t > 885) exp(-(t - 885) / 150) else 0f
    val hole = ease(seg(exit, 30, 460)) * hypot(max(x, w - x), max(y, h - y)) * 1.04f
    for (i in 0..3) {
      val p = (t - 890) / 1050 - i * .25f
      val q = max(0f, p) % 1
      waves[3 * i] = mix(210 * u, c * 1.25f, out(q))
      waves[3 * i + 1] = mix(5f, .8f, q)
      waves[3 * i + 2] = if (p > 0) (1 - q).pow(1.6f) * .55f else 0f
    }
    gl.start(w, h, x, y, c, hole, lit, flash, 1 - seg(exit, 200, 440), waves)
    val leave = seg(exit, 0, 250)
    val alpha = 1 - leave * leave
    val label = if (cover != 0) seg(t, 930, 1180) else 0f
    if (alpha > 0) {
      val hit = t - 790
      val tug = -1.1f * spring(t - 225, 34, 16) + spring(t - 335, 34, 16)
      val sq = .016f * (spring(t - 225, 30, 16) + spring(t - 335, 30, 16)) +
        .018f * sin(seg(t, 580, 760) * PI_F) + .05f * spring(hit, 23, 12)
      stage.setTranslate(ox, oy + 305 * u + leave * leave * 70 * u0)
      stage.preRotate(tug + 1.1f * spring(hit, 20, 12))
      val size = u * (1 - .1f * leave)
      stage.preScale(size * (1 + sq * .5f), size * (1 - sq))
      stage.preTranslate(-509f, -938f)

      part.set(stage)
      part.preTranslate(0f, 1880f)
      part.preScale(1f, -1f)
      gl.draw(part, body, 123f, 320f, 893f, 947f, alpha * .16f * seg(t, 0, 250), mode = 1, y = -1f, z = 800f)
      gl.draw(part, neon, 156f, 341f, 863f, 902f, alpha * .3f * lit, mode = 1, y = -1f, z = 800f)
      if (t > 90) face(t, alpha, lit)
      gl.draw(stage, body, 123f, 320f, 893f, 947f, alpha)
      if (exit <= 0 || cover == 0) {
        part.set(stage)
        part.preTranslate(DX, DY)
        record(203.5f, 70f, spin(t), label, alpha, 0f)
      }
      if (t > 890) lights(t, flash, alpha)
      val down = if (t < 885) seg(t, 790, 885).pow(2) else 1 - .075f * abs(spring(t - 885, 30, 16))
      val jig = if (hit < 0) 1.3f * (spring(t - 225, 40, 14) + spring(t - 335, 40, 14)) else 0f
      part.set(stage)
      part.preRotate(-17 * (1 - down + out(seg(exit, 0, 140))) + jig, 728.3f, 478.5f)
      gl.draw(part, arm, 511f, 439f, 783f, 824f, alpha)
      if (t > 885 && t < 1120) sparks((t - 885) / 235, alpha)
      if (t > 10) hand(t, alpha, true)
      if (t > 120) hand(t, alpha, false)
      if (t > 1010) notes(t, alpha)
      val wp = out(seg(t, 960, 1240))
      val top = oy + 352 * u + (1 - wp) * 12 + leave * 40
      part.reset()
      gl.draw(part, word, ox - c * .2f, top, ox + c * .2f, top + c * .4f * 268 / 1237, alpha * wp)
    }
    if (exit > 0 && cover != 0) {
      if (target != null) fly(target, flight, t - flight, u, c, x, y)
      else {
        val fade = seg(exit, 400, 560)
        part.setTranslate(x, y)
        record(203.5f * u, 70 * u, spin(t), label * (1 - fade), 1 - fade * fade, 0f)
      }
    }
  }

  private fun face(t: Float, alpha: Float, lit: Float) {
    val beat = if (t > 1180) sin((t - 1180) * 2 * PI_F / 580) else 0f
    val sway = when {
      t < 380 -> -6 + 6 * seg(t, 110, 380)
      t < 560 -> 2 * sin(seg(t, 380, 560) * PI_F)
      else -> beat * 1.1f
    }
    val sq = .05f * spring(t - 790, 24, 13)
    part.set(stage)
    part.preTranslate(320f, 335 + climb(t) + abs(beat) * 3)
    part.preRotate(sway)
    part.preScale(1 + sq, 1 - sq)
    part.preTranslate(-320f, -335f)
    val closed = (t > 455 && t < 520) || (t > 770 && t < 900) || (t > 1500 && (t - 1500) % 2700 < 90)
    val image = if (closed) blink else head
    gl.draw(part, image, 129.5f, 78.5f, 486.5f, 341.5f, alpha)
    gl.draw(part, image, 129.5f, 78.5f, 486.5f, 341.5f, alpha * .16f * lit, true)
  }

  private fun hand(t: Float, alpha: Float, first: Boolean) {
    val p = t - if (first) 10 else 120
    val px = if (first) 196f else 492f
    val py = if (first) 380f else 340f
    val f = out(seg(p, 0, 150))
    val d = ease(seg(p, 110, 235))
    val y = 116 - 123 * f + 7 * d + if (t > 730) climb(t) * .35f else 0f
    val sq = .07f * spring(p - 215, 30, 17) + .08f * spring(t - 790, 24, 13)
    local.setTranslate(px, py + y)
    local.preRotate((1 - f * .4f - d * .6f) * if (first) -13f else 13f)
    local.preTranslate(346 - px, 392 - py)
    local.preScale(1 + sq * .5f, 1 - sq)
    local.preTranslate(-346f, -392f)
    local.getValues(plane)
    part.setConcat(stage, local)
    val clip = if (d < 1) 1 else 0
    val edge = plane[5] - 336 - 74 * d
    if (first) gl.draw(part, left, 173.5f, 316f, 356f, 392f, alpha, false, clip, plane[3], plane[4], edge)
    else gl.draw(part, right, 355f, 283f, 509f, 363.5f, alpha, false, clip, plane[3], plane[4], edge)
  }

  private fun glow(x: Float, y: Float, radius: Float, alpha: Float, color: Int) {
    gl.draw(stage, 0, x - radius, y - radius, x + radius, y + radius, alpha, true, 5, rgb = color)
  }

  private fun lights(t: Float, flash: Float, alpha: Float) {
    val p = ease(seg(t, 890, 1180))
    val mode = if (p < 1) 2 else 0
    val angle = p * PI_F
    val extra = .25f + .5f * flash + if (p == 1f) .5f * exp(-(t - 1180) / 120) else .35f
    gl.draw(stage, neon, 156f, 341f, 863f, 902f, alpha, false, mode, angle)
    gl.draw(stage, neon, 156f, 341f, 863f, 902f, alpha * extra, true, mode, angle)
    if (p < 1) for (side in -1..1 step 2) for (i in 0..8) {
      val a = PI_F / 2 + side * max(0f, angle - i * .045f)
      val radius = ring[((a * 120 / PI_F).roundToInt() + 240) % 240]
      glow(510 + cos(a) * radius, 632 + sin(a) * radius, 64 - 6.25f * i,
        alpha * (1 - i / 9f) * .8f * min(1f, .25f + p * 5), if (i == 0) 0xffecf0 else 0xff6084)
    }
  }

  private fun sparks(p: Float, alpha: Float) {
    glow(546f, 788f, 130 * (1 - p * .4f), alpha * (1 - p).pow(1.5f), 0xffbec8)
    for (i in 0..10) {
      val a = i * 2.399f + .5f
      val distance = (70 + i * 47 % 60) * out(p)
      val dx = cos(a) * distance
      val dy = sin(a) * distance
      val end = dy * .45f + 30 * p * p
      val length = hypot(dx * .45f, end)
      part.set(stage)
      part.preTranslate(546 + dx * .55f, 788 + dy * .55f)
      part.preRotate(atan2(end, dx * .45f) * 180 / PI_F)
      gl.draw(part, 0, -4f, -4f, length + 4, 4f, alpha * (1 - p), mode = 6,
        x = 2.5f * (1 - p), y = length, rgb = 0xffd3da)
    }
  }

  private fun notes(t: Float, alpha: Float) {
    for (i in 0..3) {
      val p = (t - 1010) / 1500 - i * .25f
      if (p < 0) break
      val q = p % 1
      val size = .55f + .6f * out(q)
      part.set(stage)
      part.preTranslate(640 + 190 * q + sin(q * 7 + i) * 16, 330 - 240 * out(q))
      part.preRotate(sin(q * 6 + i * 2) * .22f * 180 / PI_F)
      part.preScale(size, size)
      val opacity = alpha * min(1f, q * 7) * (1 - q).pow(.7f)
      if (i % 2 == 0) gl.draw(part, note1, -36.5f, -39.5f, 36.5f, 39.5f, opacity)
      else gl.draw(part, note2, -34f, -35.5f, 34f, 35.5f, opacity)
    }
  }

  private fun record(r: Float, label: Float, rotation: Float, progress: Float, alpha: Float, square: Float) {
    val k = r / 203.5f
    local.set(part)
    local.preScale(k, k)
    gl.draw(local, disc, 250 - DX, 416 - DY, 679 - DX, 845 - DY, alpha * (1 - square))
    if (square == 0f && rotation != 0f) {
      local.preRotate(rotation)
      gl.draw(local, shine, -192f, -192f, 192f, 192f, alpha * .16f)
    }
    if (progress > 0) {
      local.set(part)
      local.preRotate(rotation)
      gl.draw(local, cover, -label, -label, label, label, alpha, false, 3, label, label,
        label * (1 - .54f * square), if (progress == 1f) label * 2 else label * 1.02f * progress)
      if (square == 0f) outline(label, label, max(1f, 5 * k), alpha * progress)
    }
    if (square == 0f) {
      gl.draw(part, 0, -11 * k, -11 * k, 11 * k, 11 * k, alpha, mode = 7, rgb = 0x5b4743)
      gl.draw(part, 0, -7 * k, -8 * k, k, 0f, alpha, mode = 7, rgb = 0xc9b0a8)
    }
  }

  private fun outline(size: Float, radius: Float, width: Float, alpha: Float) {
    val edge = size + width + 1
    gl.draw(part, 0, -edge, -edge, edge, edge, alpha, false, 4, size, size, radius, width, 0xff8ea5)
  }

  private fun fly(bar: SplashTarget, ms: Float, start: Float, u: Float, c: Float, x: Float, y: Float) {
    val half = bar.width / 2
    if (ms >= 500) {
      val t = ms - 500
      val p = seg(t, 0, 420)
      val bounce = 1 + .16f * exp(-t / 70) * cos(t / 48)
      part.setTranslate(bar.x, bar.y)
      outline(half + 26 * out(p), bar.radius + 16 * p, 2.5f * (1 - p), .8f * (1 - p))
      part.preScale(bounce, bounce)
      val h = bar.height / 2
      gl.draw(part, cover, -half, -h, half, h, 1 - seg(ms, SPLASH_HOLD.toInt() - 160, SPLASH_HOLD.toInt()), false, 3, half, h, bar.radius, half + h)
      return
    }
    val p = ease(seg(ms, 20, 500))
    val lift = sin(seg(ms, 0, 230) * PI_F) * c * .1f
    val sx = mix(x, bar.x, p)
    val sy = mix(y, bar.y, p * p * .55f + p * .45f) - lift * (1 - p)
    val r = mix(203.5f * u, bar.width * .46f, p)
    val initial = spin(start)
    val rotation = mix(initial, (ceil(initial / 360) + 1) * 360, out(seg(ms, 0, 500)))
    part.setTranslate(sx + 6, sy + 16 + lift * .4f)
    gl.draw(part, 0, -r * 1.02f, -r, r * 1.02f, r, .45f * (1 - p), mode = 7, rgb = 0)
    part.setTranslate(sx, sy)
    record(r, mix(70 * u, half, p), rotation, max(seg(start, 930, 1180), seg(ms, 0, 180)), 1f, seg(ms, 330, 480))
  }
}
