package com.bili.music

import android.content.res.Resources
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.opengl.EGL14.*
import android.opengl.EGLConfig
import android.opengl.EGLExt
import android.opengl.GLES30.*
import android.opengl.GLUtils
import android.view.Surface

internal class SplashGl(private val res: Resources) {
  private val display = eglGetDisplay(EGL_DEFAULT_DISPLAY)
  private var context = EGL_NO_CONTEXT
  private var surface = EGL_NO_SURFACE
  private lateinit var config: EGLConfig
  private val textures = mutableListOf<Int>()
  private val initial = mutableMapOf<Int, Bitmap>()
  private val values = FloatArray(9)
  private val identity = Matrix()

  private inner class Program(fragment: String) {
    val id = glCreateProgram()
    fun uniform(name: String) = glGetUniformLocation(id, name)
    init {
      fun shader(type: Int, source: String) {
        val shader = glCreateShader(type)
        glShaderSource(shader, source)
        glCompileShader(shader)
        glAttachShader(id, shader)
        glDeleteShader(shader)
      }
      shader(GL_VERTEX_SHADER, SPLASH_VERTEX)
      shader(GL_FRAGMENT_SHADER, fragment)
      glLinkProgram(id)
      val status = IntArray(1)
      glGetProgramiv(id, GL_LINK_STATUS, status, 0)
      check(status[0] == GL_TRUE) { glGetProgramInfoLog(id) }
    }
    val viewport = uniform("viewport")
    val transform = uniform("transform")
    val box = uniform("box")
    val tint = uniform("tint")
    val mode = uniform("mode")
    val shape = uniform("shape")
    val disc = uniform("disc")
    val light = uniform("light")
    val wave = uniform("wave")

    fun use(w: Float, h: Float) {
      glUseProgram(id)
      glUniform2f(viewport, w, h)
    }

    fun quad(matrix: Matrix, l: Float, t: Float, r: Float, b: Float) {
      matrix.getValues(values)
      glUniformMatrix3fv(transform, 1, false, values, 0)
      glUniform4f(box, l, t, r, b)
      glDrawArrays(GL_TRIANGLE_STRIP, 0, 4)
    }
  }

  private lateinit var background: Program
  private lateinit var sprite: Program

  fun prepare() {
    check(eglInitialize(display, null, 0, null, 0))
    val configs = arrayOfNulls<EGLConfig>(1)
    val attributes = intArrayOf(EGL_SURFACE_TYPE, EGL_WINDOW_BIT, EGL_RENDERABLE_TYPE, EGLExt.EGL_OPENGL_ES3_BIT_KHR,
      EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8, EGL_ALPHA_SIZE, 8, EGL_NONE)
    check(eglChooseConfig(display, attributes, 0, configs, 0, 1, IntArray(1), 0))
    config = checkNotNull(configs[0])
    context = eglCreateContext(display, config, EGL_NO_CONTEXT, intArrayOf(EGL_CONTEXT_CLIENT_VERSION, 3, EGL_NONE), 0)
    check(context != EGL_NO_CONTEXT)
    for (id in intArrayOf(R.drawable.splash_body, R.drawable.splash_disc, R.drawable.splash_arm)) {
      initial[id] = BitmapFactory.decodeResource(res, id)
    }
  }

  fun attach(window: Surface) {
    if (surface != EGL_NO_SURFACE) return
    surface = eglCreateWindowSurface(display, config, window, intArrayOf(EGL_NONE), 0)
    check(surface != EGL_NO_SURFACE && eglMakeCurrent(display, surface, surface, context))
    if (!::sprite.isInitialized) {
      background = Program(SPLASH_BACKGROUND)
      sprite = Program(SPLASH_SPRITE)
    }
  }

  fun texture(id: Int) = texture(initial.remove(id) ?: BitmapFactory.decodeResource(res, id))

  fun texture(bitmap: Bitmap): Int {
    val name = IntArray(1)
    glGenTextures(1, name, 0)
    textures.add(name[0])
    glBindTexture(GL_TEXTURE_2D, name[0])
    try {
      GLUtils.texImage2D(GL_TEXTURE_2D, 0, bitmap, 0)
    } finally {
      bitmap.recycle()
    }
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE)
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE)
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR_MIPMAP_LINEAR)
    glGenerateMipmap(GL_TEXTURE_2D)
    check(glGetError() == GL_NO_ERROR)
    return name[0]
  }

  fun start(w: Float, h: Float, x: Float, y: Float, c: Float, hole: Float, lit: Float, flash: Float, rim: Float, waves: FloatArray) {
    glDisable(GL_BLEND)
    background.use(w, h)
    glUniform4f(background.disc, x, y, c, hole)
    glUniform3f(background.light, lit, flash, rim)
    glUniform3fv(background.wave, 4, waves, 0)
    background.quad(identity, 0f, 0f, w, h)
    glEnable(GL_BLEND)
    sprite.use(w, h)
  }

  fun draw(matrix: Matrix, texture: Int, l: Float, t: Float, r: Float, b: Float, alpha: Float,
    plus: Boolean = false, mode: Int = 0, x: Float = 0f, y: Float = 0f, z: Float = 0f, w: Float = 0f, rgb: Int = 0xffffff) {
    if (alpha <= 0f) return
    glBlendFunc(GL_ONE, if (plus) GL_ONE else GL_ONE_MINUS_SRC_ALPHA)
    if (texture != 0) glBindTexture(GL_TEXTURE_2D, texture)
    glUniform4f(sprite.tint, (rgb shr 16) * alpha / 255, (rgb shr 8 and 255) * alpha / 255, (rgb and 255) * alpha / 255, alpha)
    glUniform1i(sprite.mode, mode)
    glUniform4f(sprite.shape, x, y, z, w)
    sprite.quad(matrix, l, t, r, b)
  }

  fun swap() = check(eglSwapBuffers(display, surface))

  fun detach() {
    if (surface == EGL_NO_SURFACE) return
    eglMakeCurrent(display, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT)
    eglDestroySurface(display, surface)
    surface = EGL_NO_SURFACE
  }

  fun release() {
    initial.values.forEach { it.recycle() }
    if (surface != EGL_NO_SURFACE) {
      glDeleteTextures(textures.size, textures.toIntArray(), 0)
      if (::sprite.isInitialized) glDeleteProgram(sprite.id)
      if (::background.isInitialized) glDeleteProgram(background.id)
      detach()
    }
    if (context != EGL_NO_CONTEXT) eglDestroyContext(display, context)
    eglTerminate(display)
    eglReleaseThread()
  }
}
