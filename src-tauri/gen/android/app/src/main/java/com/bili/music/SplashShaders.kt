package com.bili.music

internal const val SPLASH_VERTEX = """#version 300 es
uniform vec2 viewport;
uniform mat3 transform;
uniform vec4 box;
out vec2 uv;
out vec2 local;
void main() {
  uv = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  local = mix(box.xy, box.zw, uv);
  // Android Matrix 按行存放。
  vec2 point = (vec3(local, 1.) * transform).xy;
  gl_Position = vec4(point / viewport * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
}
"""

internal const val SPLASH_BACKGROUND = """#version 300 es
precision highp float;
in vec2 local;
uniform vec4 disc; // 圆心、画布边长、洞半径
uniform vec3 light;
uniform vec3 wave[4];
out vec4 color;

float edge(float d) {
  return clamp(.5 - d / max(.0001, fwidth(d)), 0., 1.);
}

void rim(float d, float width, float alpha, vec3 rgb) {
  float a = light.z * alpha * edge(abs(d) - width * .5);
  color = vec4(rgb, 1.) * a + color * (1. - a);
}

void main() {
  float r = distance(local, disc.xy);
  vec3 bg = vec3(27., 28., 32.);
  if (light.x > 0.) {
    float p = clamp((r / disc.z - .1) / (.4 + .85 * light.x), 0., 1.);
    vec4 a = vec4(255., 92., 128., .42 * light.x + .3 * light.y);
    vec4 b = vec4(190., 46., 84., .2 * light.x);
    vec4 g = p < .45 ? mix(a, b, p / .45) : mix(b, vec4(120., 20., 50., 0.), (p - .45) / .55);
    bg = mix(bg, g.rgb, g.a);
    for (int i = 0; i < 4; ++i) {
      vec3 w = wave[i];
      bg = mix(bg, vec3(255., 124., 152.), w.z * edge(abs(r - w.x) - w.y * .5));
    }
  }
  color = vec4(bg / 255., 1.);
  if (disc.w > 0.) {
    float d = r - disc.w;
    color *= edge(-d);
    rim(d, 26., .16, vec3(255., 108., 139.) / 255.);
    rim(d, 10., .4, vec3(255., 108., 139.) / 255.);
    rim(d, 3., .95, vec3(255., 227., 233.) / 255.);
  }
}
"""

internal const val SPLASH_SPRITE = """#version 300 es
precision highp float;
in vec2 uv;
in vec2 local;
uniform sampler2D image;
uniform vec4 tint;
uniform int mode;
uniform vec4 shape;
out vec4 color;

float edge(float d) {
  return clamp(.5 - d / max(.0001, fwidth(d)), 0., 1.);
}

void main() {
  color = tint;
  if (mode <= 3) color *= texture(image, uv);
  if (mode == 1) {
    color *= edge(dot(vec3(local, 1.), shape.xyz));
  } else if (mode == 2) {
    vec2 p = local - vec2(510., 632.);
    color *= edge(abs(atan(p.x, p.y)) - shape.x);
  } else if (mode == 3 || mode == 4) {
    // 封面和落点光圈共用圆角矩形的距离。
    vec2 q = abs(local) - shape.xy + shape.z;
    float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - shape.z;
    if (mode == 4) color *= edge(abs(d) - shape.w * .5);
    else color *= edge(max(d, length(local) - shape.w));
  } else if (mode == 5) {
    float d = length(uv * 2. - 1.);
    color *= d < .25 ? 1. - 1.8 * d : max(0., .55 * (1. - d) / .75);
  } else if (mode == 6) {
    color *= edge(length(local - vec2(clamp(local.x, 0., shape.y), 0.)) - shape.x);
  } else if (mode == 7) {
    color *= edge(length(uv * 2. - 1.) - 1.);
  }
}
"""

