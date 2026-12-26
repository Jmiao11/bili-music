import { isTouch } from "../../platform/viewport.ts";
import { createLyricClock } from "../immersive/lyric-clock.ts";
import type { Box } from "../immersive/picture.ts";
import { firstAfter, type PlacedDanmaku } from "./danmaku-layout.ts";

/** 画法：original 是 B 站的颜色加描边；plain 用画布的文字颜色；shade 是压在封面上的白字加柔影。 */
type Style = "original" | "plain" | "shade";
type Spot = Readonly<{ x: number; y: number; alpha: number }>;
type PainterPorts = {
  /** 声音的时间和状态，只读。 */
  audio(): { currentTime: number; paused: boolean; ended: boolean; playbackRate: number };
  /** 每帧开始前调用一次，量现在的位置。返回 true 说明版式还在变，暂停时也要接着画。 */
  before(): boolean;
  /** 这条现在多大（像素）。 */
  size(item: PlacedDanmaku): number;
  /** 这条现在在哪里；width 是它的实际宽度。 */
  spot(item: PlacedDanmaku, time: number, width: number): Spot;
  /** 封面现在的位置：压在它上面的部分换成白字。不给就全部按原色画。 */
  cover?(): Box | null;
};
type Sprite = { image: HTMLCanvasElement; size: number; width: number };

/** 时间一下子变了这么多，就是拖动过：清屏，从新位置接着来。 */
const JUMP_SECONDS = 1;
const FADE_SECONDS = .6;
const MAX_PIXELS = 4_000_000;

function startDanmakuPainter(canvas: HTMLCanvasElement, ports: PainterPorts) {
  const touch = isTouch(), maxPixels = touch ? 1_000_000 : MAX_PIXELS;
  const context = canvas.getContext("2d"), clock = createLyricClock();
  const sprites = { original: new Map<PlacedDanmaku, Sprite>(), plain: new Map<PlacedDanmaku, Sprite>(), shade: new Map<PlacedDanmaku, Sprite>() };
  let placed: readonly PlacedDanmaku[] = [], width = 0, height = 0, opacity = 1;
  let changing = false, frame = 0, syncedAt = -Infinity, lastTime = NaN, since = -Infinity, ratio = 1, longest = 0, stopped = false;

  function sync(now: number): boolean {
    const { currentTime, paused, ended, playbackRate } = ports.audio(), playing = !paused && !ended;
    if (!Number.isNaN(lastTime) && Math.abs(currentTime - (playing ? clock.now(now) : lastTime)) > JUMP_SECONDS) since = currentTime;
    clock.sync({ audioTime: currentTime, playing, playbackRate, nowMs: now });
    syncedAt = now;
    lastTime = currentTime;
    return playing;
  }
  function forget(kind: Style, item: PlacedDanmaku, { image }: Sprite): void {
    sprites[kind].delete(item);
    image.width = image.height = 0;
  }
  function clear(live?: ReadonlySet<PlacedDanmaku>): void {
    for (const kind of ["original", "plain", "shade"] as const) for (const [item, sprite] of sprites[kind]) if (!live?.has(item)) forget(kind, item, sprite);
  }
  /** 换档途中大小每帧在变，沿用画好的字缩放着画；停稳后按实际大小重画，保持清楚。 */
  function sprite(kind: Style, item: PlacedDanmaku, size: number): Sprite {
    const cached = sprites[kind].get(item);
    if (cached && Math.abs(cached.size / size - 1) < (changing ? .3 : .01)) return cached;
    if (cached) forget(kind, item, cached);
    const image = document.createElement("canvas"), paint = image.getContext("2d"), pad = size * .35, look = getComputedStyle(canvas);
    const font = `${kind === "plain" ? 500 : 600} ${size}px ${look.fontFamily}`, made = { image, size, width: 0 };
    if (paint) {
      paint.font = font;
      made.width = paint.measureText(item.text).width + pad * 2;
      image.width = Math.ceil(made.width * ratio);
      image.height = Math.ceil(size * 1.7 * ratio);
      paint.scale(ratio, ratio);
      paint.font = font;
      paint.textBaseline = "middle";
      const middle = size * .85;
      if (kind === "original") {
        const { color } = item, dark = ((color >> 16) * 299 + (color >> 8 & 255) * 587 + (color & 255) * 114) / 1000 < 48;
        paint.lineJoin = "round";
        paint.lineWidth = Math.max(2, size * .13);
        paint.strokeStyle = dark ? "rgba(255,255,255,.7)" : "rgba(0,0,0,.6)";
        paint.strokeText(item.text, pad, middle);
        paint.fillStyle = `#${color.toString(16).padStart(6, "0")}`;
      } else if (kind === "shade") {
        paint.shadowColor = "rgba(0,0,0,.62)";
        paint.shadowBlur = size * .3 * ratio;
        paint.shadowOffsetY = ratio;
        paint.fillStyle = "#fff";
        paint.fillText(item.text, pad, middle);
      } else paint.fillStyle = look.color;
      paint.fillText(item.text, pad, middle);
    }
    sprites[kind].set(item, made);
    return made;
  }
  function put(target: CanvasRenderingContext2D, kind: Style, item: PlacedDanmaku, size: number, { x, y, alpha }: Spot): void {
    const { image, size: drawn, width: own } = sprite(kind, item, size), scale = size / drawn;
    if (!image.width) return;
    target.globalAlpha = alpha;
    target.drawImage(image, x, changing ? y : Math.round(y * ratio) / ratio, own * scale, drawn * 1.7 * scale);
  }
  function draw(now: number): void {
    if (!context) return;
    const time = clock.now(now), cover = ports.cover?.(), over: [PlacedDanmaku, number, Spot][] = [], live = new Set<PlacedDanmaku>();
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const end = firstAfter(placed, time);
    for (let index = firstAfter(placed, time - longest); index < end; index++) {
      const item = placed[index];
      if (item.end <= time || item.start < since) continue;
      const size = ports.size(item), kind = ports.cover ? "plain" : "original", own = sprite(kind, item, size), wide = own.width * size / own.size, spot = ports.spot(item, time, wide);
      live.add(item);
      const fade = item.move === "still" ? Math.min(1, (time - item.start) / FADE_SECONDS, (item.end - time) / FADE_SECONDS) : 1, shown = { ...spot, alpha: opacity * item.alpha * spot.alpha * fade };
      if (shown.alpha <= .004) continue;
      // 整行算在封面上或封面外，不把字横着切开；左右经过封面边缘时才一半一半。
      const middle = spot.y + size * .85, covered = cover && middle > cover.y && middle < cover.y + cover.h && spot.x < cover.x + cover.w && spot.x + wide > cover.x;
      if (!covered) { put(context, kind, item, size, shown); continue; }
      over.push([item, size, shown]);
      if (spot.x >= cover.x && spot.x + wide <= cover.x + cover.w) continue;
      context.save();
      context.beginPath();
      context.rect(0, 0, cover.x, height);
      context.rect(cover.x + cover.w, 0, width, height);
      context.clip();
      put(context, kind, item, size, shown);
      context.restore();
    }
    if (cover && over.length) {
      context.save();
      context.beginPath();
      context.rect(cover.x, 0, cover.w, height);
      context.clip();
      for (const [item, size, spot] of over) put(context, "shade", item, size, spot);
      context.restore();
    }
    context.globalAlpha = 1;
    clear(live);
  }
  /** 空档由播放进度的下一次报时唤醒。最后一条走完后还要画一帧清屏。 */
  function needsFrame(now: number): boolean {
    if (document.hidden || !placed.length) return false;
    if (!touch || sprites.plain.size || sprites.original.size) return true;
    const time = clock.now(now);
    for (let i = firstAfter(placed, time) - 1; i >= 0 && placed[i].start >= since && placed[i].start > time - longest; i--) {
      if (placed[i].end > time) return true;
    }
    return false;
  }
  function tick(now: number): void {
    frame = 0;
    if (stopped || document.hidden) return;
    const playing = now - syncedAt >= 250 ? sync(now) : !ports.audio().paused;
    changing = ports.before();
    draw(now);
    if ((playing || changing) && needsFrame(now)) frame = requestAnimationFrame(tick);
  }
  /** 播放、暂停、拖动、换档之后调用；播放中和版式还在变时会接着画下去。 */
  function check(): void {
    if (stopped) return;
    const now = performance.now();
    sync(now);
    if (!needsFrame(now)) {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    } else if (!frame) frame = requestAnimationFrame(tick);
  }

  return {
    check,
    /** 换一批。正在飘的按同一时间接着画。 */
    show(next: readonly PlacedDanmaku[]): void {
      if (stopped) return;
      clear();
      placed = next;
      longest = next.reduce((most, item) => Math.max(most, item.end - item.start), 0);
      check();
      if (!frame) context?.clearRect(0, 0, width, height);
    },
    fade(next: number): void { opacity = next; check(); },
    /** 画布换大小会被清空，马上补画，不闪。 */
    resize(nextWidth: number, nextHeight: number): void {
      if (stopped) return;
      width = nextWidth;
      height = nextHeight;
      const before = ratio;
      ratio = Math.min(window.devicePixelRatio || 1, touch ? 1.5 : 2, Math.sqrt(maxPixels / Math.max(1, width * height)));
      if (ratio !== before) clear();
      const pixelWidth = Math.round(width * ratio), pixelHeight = Math.round(height * ratio);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
        if (placed.length && !document.hidden) { const now = performance.now(); sync(now); changing = ports.before(); draw(now); }
      }
      check();
    },
    dispose(): void {
      stopped = true;
      if (frame) cancelAnimationFrame(frame);
      clear();
      placed = [];
      canvas.width = canvas.height = 0;
    },
  };
}

export { startDanmakuPainter };
