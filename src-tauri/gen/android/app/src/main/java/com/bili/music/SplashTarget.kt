package com.bili.music

internal const val SPLASH_TARGET = """(address => {
  const image = document.getElementById("thumbnail");
  if (!image) return null;
  if (address === null) {
    image.getAnimations().find(a => a.id === "splash-cover")?.cancel();
    return null;
  }
  const key = url => url.replace(/^(https?:)?\/\//i, "").split(/[?#]/)[0].replace(/@[^/]*$/, "");
  // 播放状态比首页晚到，这时播放条还空着；已经换成别的歌就不飞。
  const shown = image.currentSrc || image.src;
  if (shown && key(shown) !== key(address)) return null;
  // 没有歌时图片本身没有尺寸，按外层按钮取位置。
  const slot = image.parentElement, hiding = image.getAnimations().some(a => a.id === "splash-cover");
  const { left, top, width, height } = slot.getBoundingClientRect();
  if (!(width > 0 && height > 0 && left >= 0 && top >= 0 && left + width <= innerWidth && top + height <= innerHeight)) return null;
  for (let node = hiding || !shown ? slot : image; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.visibility !== "visible" || style.display === "none" || style.opacity === "0") return null;
  }
  const radius = parseFloat(getComputedStyle(slot).borderTopLeftRadius) || 0;
  // 只在飞行和交接期间遮住原图。即便原生回调中断，动画到期也自动恢复。
  if (!hiding) image.animate([{ opacity: 0 }, { opacity: 0 }], { id: "splash-cover", duration: 2500 });
  return [left + width / 2, top + height / 2, width, height, radius, innerWidth, shown && image.complete && image.naturalWidth ? 1 : 0];
})"""
