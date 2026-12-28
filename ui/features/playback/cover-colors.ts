import { isTouch } from "../../platform/viewport.ts";
import { coverCandidates } from "../library/cover-art.ts";
import { averageOklab, blurField, coverTone, fieldLab, GRID_HEIGHT, GRID_WIDTH, paintField, renderCoverField, toneColor, type FieldScheme, type FieldSize } from "../settings/dynamic-background.ts";

/** 延伸底图和它上面该用的字色。 */
type CoverStrip = Readonly<{ url: string; ink: "light" | "dark" }>;
/** 沉浸页的色场，由 CSS 铺满窗口。 */
const IMMERSIVE_FIELD: FieldSize = { width: 420, height: 268 };
type CoverColors = Readonly<{ vars: Readonly<Record<string, string>>; field(scheme: FieldScheme): string; strip(tone: StripTone): CoverStrip }>;

const CACHE_LIMIT = 12;
const cache = new Map<string, Promise<CoverColors | null>>();

/** 封面放在卡片左侧，底图从封面右边缘镜像延伸出去再慢慢化开。网格左起 STRIP_ART 列是封面本身。 */
const STRIP_GRID: FieldSize = { width: 64, height: 18 }, STRIP: FieldSize = { width: 640, height: 184 }, STRIP_ART = 29.4;
/** cover 跟封面走，浅封面配深色字；dark 一律压成深底，浅色主题里也不会出现大片浅色。 */
type StripTone = "cover" | "dark";

/** 返回这张底图上该用深色字还是浅色字；明度收在很窄的范围里，文字对比度因此和封面无关。 */
function renderCoverStrip(grid: Uint8ClampedArray, tone: StripTone, output: Uint8ClampedArray): "light" | "dark" {
  const { width, height } = STRIP_GRID, lab = fieldLab(grid);
  // 近处还认得出封面的颜色分布，越往右化得越开。
  const near = lab.map(channel => blurField(blurField(channel, STRIP_GRID, 3), STRIP_GRID, 3));
  const wide = near.map(channel => blurField(blurField(channel, STRIP_GRID, 8), STRIP_GRID, 8));
  const edge = near.map(channel => {
    let sum = 0, count = 0;
    for (let y = 0; y < height; y++) for (let x = Math.round(STRIP_ART * .7); x < STRIP_ART; x++) { sum += channel[y * width + x]; count++; }
    return sum / count;
  });
  const light = tone === "cover" && edge[0] > .78;
  const level = light ? Math.max(.86, Math.min(.93, edge[0])) : Math.min(.41, Math.max(.3, edge[0] * .74));
  const cap = light ? .045 : .088;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x, ramp = Math.max(0, Math.min(1, (x / width - .3) / .45)), far = ramp * ramp * (3 - 2 * ramp);
    const [l, a0, b0] = near.map((channel, index) => channel[i] * (1 - far) + wide[index][i] * far);
    const even = .2 + far * .4, a = a0 * (1 - even) + edge[1] * even, b = b0 * (1 - even) + edge[2] * even;
    const hue = Math.atan2(b, a), chroma = Math.min(cap, Math.hypot(a, b));
    // 黄色压暗会发绿，往橙色转一点。
    const turned = !light && hue > .95 && hue < 2.2 ? hue - (hue - .95) * .85 : hue;
    lab[0][i] = level + Math.max(-.06, Math.min(.06, (l - edge[0]) * .42));
    lab[1][i] = Math.cos(turned) * chroma;
    lab[2][i] = Math.sin(turned) * chroma;
  }
  paintField(lab, STRIP_GRID, STRIP, output);
  return light ? "dark" : "light";
}

function toImageUrl({ width, height }: FieldSize, draw: (pixels: Uint8ClampedArray) => void): string {
  const output = document.createElement("canvas");
  output.width = width;
  output.height = height;
  const target = output.getContext("2d");
  if (!target) return "";
  const image = target.createImageData(width, height);
  draw(image.data);
  target.putImageData(image, 0, 0);
  return output.toDataURL("image/png");
}

async function decodeCover(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.referrerPolicy = "no-referrer";
  image.src = url;
  await image.decode();
  return image;
}

function whenIdle(): Promise<void> {
  return new Promise(resolve => {
    if (window.requestIdleCallback) window.requestIdleCallback(() => resolve(), { timeout: 400 });
    else setTimeout(resolve, 16);
  });
}

async function sampleCover(url: string): Promise<CoverColors | null> {
  const primary = coverCandidates([{ key: url, url }], 320, true)[0]?.url ?? url;
  const image = await decodeCover(primary).catch(error => primary === url ? Promise.reject(error) : decodeCover(url));
  await whenIdle();
  const canvas = document.createElement("canvas");
  canvas.width = GRID_WIDTH;
  canvas.height = GRID_HEIGHT;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, GRID_WIDTH, GRID_HEIGHT);
  const grid = context.getImageData(0, 0, GRID_WIDTH, GRID_HEIGHT).data, average = averageOklab(grid), deep = coverTone(grid, GRID_WIDTH);
  const fields: Partial<Record<FieldScheme, string>> = {}, strips: Partial<Record<StripTone, CoverStrip>> = {};
  return {
    vars: {
      "--cover-tone-light": toneColor(average, "light"), "--cover-tone-dark": toneColor(average, "dark"), "--cover-tone-deep": toneColor(deep, "deep"),
      "--cover-glow-light": toneColor(average, "glowLight"), "--cover-glow-dark": toneColor(average, "glowDark"), "--cover-glow-deep": toneColor(deep, "glowDeep"),
    },
    field(scheme) {
      const size = isTouch() ? { width: 210, height: 134 } : IMMERSIVE_FIELD;
      return fields[scheme] ??= toImageUrl(size, pixels => renderCoverField(grid, scheme, pixels, size));
    },
    strip(tone) {
      const ready = strips[tone];
      if (ready) return ready;
      const { width, height } = STRIP_GRID;
      canvas.width = width;
      canvas.height = height;
      context.imageSmoothingQuality = "high";
      context.drawImage(image, 0, 0, STRIP_ART, height);
      context.translate(STRIP_ART * 2, 0);
      context.scale(-1, 1);
      context.drawImage(image, 0, 0, STRIP_ART, height);
      context.setTransform(1, 0, 0, 1, 0, 0);
      const last = Math.floor(STRIP_ART * 2) - 1;
      context.drawImage(canvas, last - 2, 0, 1, height, last, 0, width - last, height);
      const pixels = context.getImageData(0, 0, width, height).data;
      let ink: CoverStrip["ink"] = "light";
      const url = toImageUrl(STRIP, output => { ink = renderCoverStrip(pixels, tone, output); });
      return strips[tone] = { url, ink };
    },
  };
}

/** 每张封面只取一次色。读不到像素时返回 null，界面用令牌里的默认颜色，下次再试。 */
function readCoverColors(url: string): Promise<CoverColors | null> {
  const hit = cache.get(url);
  if (hit) return hit;
  const colors = sampleCover(url).catch(() => null);
  cache.set(url, colors);
  void colors.then(value => { if (!value) cache.delete(url); });
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value ?? "");
  return colors;
}

/** 沉浸页的色场；算好就缓存在这首歌上，读不到颜色时返回空字符串。 */
async function readCoverField(url: string, scheme: FieldScheme): Promise<string> {
  const colors = await readCoverColors(url);
  if (!colors) return "";
  await whenIdle();
  return colors.field(scheme);
}

/** 延伸底图；读不到颜色时返回 null，由样式里的中性底色代替。 */
async function readCoverStrip(url: string, tone: StripTone): Promise<CoverStrip | null> {
  const colors = url ? await readCoverColors(url) : null;
  if (!colors) return null;
  await whenIdle();
  return colors.strip(tone);
}

let shown = "";
/** 播放栏的晕光和浮层底色跟着封面走；连续切歌只认最后一首。 */
async function showCoverColors(url: string): Promise<void> {
  if (url === shown) return;
  shown = url;
  const colors = url ? await readCoverColors(url) : null;
  if (url !== shown) return;
  for (const name of ["--cover-tone-light", "--cover-tone-dark", "--cover-tone-deep", "--cover-glow-light", "--cover-glow-dark", "--cover-glow-deep"]) {
    document.documentElement.style.setProperty(name, colors?.vars[name] ?? "");
  }
}

export { STRIP, STRIP_GRID, readCoverColors, readCoverField, readCoverStrip, renderCoverStrip, showCoverColors };
export type { CoverStrip, FieldScheme, StripTone };
