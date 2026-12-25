import { createLyricClock } from "../immersive/lyric-clock.ts";
import { firstAfter, positionAt, type PlacedDanmaku } from "./danmaku-layout.ts";

type Zone = Readonly<{ x: number; y: number; width: number; height: number; /** 擦掉多少，1 是完全不显示。 */ hide: number }>;
type PainterPorts = {
  /** 声音的时间和状态，只读。 */
  audio(): { currentTime: number; paused: boolean; ended: boolean; playbackRate: number };
  /** 用原来的颜色加描边；否则用画布的文字颜色，不描边。 */
  original: boolean;
  /** 一直在动、要让开的地方，例如正在滑动的当前句。 */
  focus?(): Zone | null;
};
type Plan = Readonly<{ placed: readonly PlacedDanmaku[]; width: number; height: number; opacity: number; zones?: readonly Zone[] }>;

/** 时间一下子变了这么多，就是拖动过：清屏，从新位置接着来。 */
const JUMP_SECONDS = 1;
const FADE_SECONDS = .6;
const MAX_PIXELS = 4_000_000;
/** 遮罩画得很小再放大，边缘自然化开。 */
const MASK_SCALE = 32;

function startDanmakuPainter(canvas: HTMLCanvasElement, ports: PainterPorts) {
  const context = canvas.getContext("2d"), clock = createLyricClock();
  const sprites = new Map<PlacedDanmaku, HTMLCanvasElement>();
  let plan: Plan = { placed: [], width: 0, height: 0, opacity: 1 }, mask: HTMLCanvasElement | null = null;
  let frame = 0, syncedAt = -Infinity, lastTime = NaN, since = -Infinity, ratio = 1, longest = 0, stopped = false;

  function sync(now: number): boolean {
    const { currentTime, paused, ended, playbackRate } = ports.audio(), playing = !paused && !ended;
    if (!Number.isNaN(lastTime) && Math.abs(currentTime - (playing ? clock.now(now) : lastTime)) > JUMP_SECONDS) since = currentTime;
    clock.sync({ audioTime: currentTime, playing, playbackRate, nowMs: now });
    syncedAt = now;
    lastTime = currentTime;
    return playing;
  }
  function sprite(item: PlacedDanmaku): HTMLCanvasElement {
    const cached = sprites.get(item);
    if (cached) return cached;
    const image = document.createElement("canvas"), paint = image.getContext("2d"), pad = item.size * .2, style = getComputedStyle(canvas);
    const font = `${ports.original ? 600 : 500} ${item.size}px ${style.fontFamily}`;
    if (paint) {
      paint.font = font;
      image.width = Math.ceil((paint.measureText(item.text).width + pad * 2) * ratio);
      image.height = Math.ceil(item.size * 1.5 * ratio);
      paint.scale(ratio, ratio);
      paint.font = font;
      paint.textBaseline = "middle";
      const middle = item.size * .75;
      if (ports.original) {
        const { color } = item, dark = ((color >> 16) * 299 + (color >> 8 & 255) * 587 + (color & 255) * 114) / 1000 < 48;
        paint.lineJoin = "round";
        paint.lineWidth = Math.max(2, item.size * .13);
        paint.strokeStyle = dark ? "rgba(255,255,255,.7)" : "rgba(0,0,0,.6)";
        paint.strokeText(item.text, pad, middle);
        paint.fillStyle = `#${color.toString(16).padStart(6, "0")}`;
      } else paint.fillStyle = style.color;
      paint.fillText(item.text, pad, middle);
    }
    sprites.set(item, image);
    return image;
  }
  function forget(item: PlacedDanmaku, image: HTMLCanvasElement): void {
    sprites.delete(item);
    image.width = image.height = 0;
  }
  function draw(now: number): void {
    if (!context) return;
    const { placed, width, height, opacity } = plan, time = clock.now(now);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const end = firstAfter(placed, time), live = new Set<PlacedDanmaku>();
    for (let index = firstAfter(placed, time - longest); index < end; index++) {
      const item = placed[index];
      if (item.end <= time || item.start < since) continue;
      live.add(item);
      const fade = item.velocity ? 1 : Math.min(1, (time - item.start) / FADE_SECONDS, (item.end - time) / FADE_SECONDS), image = sprite(item);
      if (!image.width) continue;
      context.globalAlpha = opacity * item.alpha * fade;
      context.drawImage(image, positionAt(item, time), item.y, image.width / ratio, image.height / ratio);
    }
    for (const [item, image] of sprites) if (!live.has(item)) forget(item, image);
    context.globalAlpha = 1;
    if (!live.size) return;
    context.globalCompositeOperation = "destination-out";
    if (mask) context.drawImage(mask, 0, 0, width, height);
    const focus = ports.focus?.();
    if (focus) erase(context, focus);
    context.globalCompositeOperation = "source-over";
  }
  /** 上下两边化开，中间完全擦掉。 */
  function erase(target: CanvasRenderingContext2D, { x, y, width, height, hide }: Zone): void {
    const soft = Math.min(.45, 14 / Math.max(1, height)), fill = target.createLinearGradient(0, y, 0, y + height);
    for (const [at, alpha] of [[0, 0], [soft, hide], [1 - soft, hide], [1, 0]] as const) fill.addColorStop(at, `rgba(0,0,0,${alpha})`);
    target.fillStyle = fill;
    target.fillRect(x, y, width, height);
  }
  function tick(now: number): void {
    frame = 0;
    if (stopped) return;
    const playing = now - syncedAt >= 250 ? sync(now) : !ports.audio().paused;
    draw(now);
    if (playing && plan.placed.length) frame = requestAnimationFrame(tick);
  }

  /** 播放、暂停、拖动之后马上重画一次；播放中会接着画下去。 */
  function check(): void {
    if (stopped) return;
    sync(performance.now());
    if (!frame) frame = requestAnimationFrame(tick);
  }

  return {
    check,
    /** 换一批，或换了大小、设置。正在飘的按同一时间接着画。 */
    show(next: Plan): void {
      if (stopped) return;
      const { width, height, zones = [] } = next;
      for (const [item, image] of sprites) forget(item, image);
      plan = next;
      longest = next.placed.reduce((most, item) => Math.max(most, item.end - item.start), 0);
      ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(MAX_PIXELS / Math.max(1, width * height)));
      const pixelWidth = Math.round(width * ratio), pixelHeight = Math.round(height * ratio);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) { canvas.width = pixelWidth; canvas.height = pixelHeight; }
      mask = null;
      if (zones.length && width && height) {
        mask = document.createElement("canvas");
        mask.width = Math.max(1, Math.round(width / MASK_SCALE));
        mask.height = Math.max(1, Math.round(height / MASK_SCALE));
        const paint = mask.getContext("2d");
        paint?.scale(mask.width / width, mask.height / height);
        for (const zone of zones) { if (paint) { paint.fillStyle = `rgba(0,0,0,${zone.hide})`; paint.fillRect(zone.x, zone.y, zone.width, zone.height); } }
      }
      check();
    },
    dispose(): void {
      stopped = true;
      if (frame) cancelAnimationFrame(frame);
      for (const [item, image] of sprites) forget(item, image);
      plan = { placed: [], width: 0, height: 0, opacity: 1 };
      mask = null;
      canvas.width = canvas.height = 0;
    },
  };
}

export { startDanmakuPainter };
export type { Zone };
