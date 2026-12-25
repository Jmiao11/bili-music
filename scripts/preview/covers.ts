/** 预览用的合成封面：几种简单画面按色相换着画，不含任何真实图片。 */
const WIDTH = 640, HEIGHT = 400;
/** 固定种子的随机数，同一首歌每次画出来都一样。 */
function random(seed: number): () => number {
  let state = seed * 7919 + 13;
  return () => (state = (state * 16807) % 2147483647) / 2147483647;
}

const wave = (y: number, height: number, fill: string, shift: number) => {
  const points = Array.from({ length: 9 }, (_, i) => `${i * 80},${(y + Math.sin(i * 1.1 + shift) * height).toFixed(1)}`);
  return `<path d="M0,${HEIGHT} L${points.join(" L")} L${WIDTH},${HEIGHT}Z" fill="${fill}"/>`;
};

const scenes: readonly ((hue: number, next: () => number) => string)[] = [
  // 落日和海
  (hue, next) => `<circle cx="${220 + next() * 200}" cy="210" r="86" fill="hsl(${hue + 40} 95% 78%)"/>${[250, 290, 330].map((y, i) => wave(y, 10 + i * 5, `hsl(${hue - 20} 48% ${44 - i * 12}%)`, i + next() * 3)).join("")}`,
  // 夜里的楼
  (hue, next) => `<circle cx="500" cy="92" r="36" fill="hsl(50 60% 92%)"/>${Array.from({ length: 13 }, (_, i) => { const h = 90 + next() * 170; return `<rect x="${i * 50}" y="${HEIGHT - h}" width="46" height="${h}" fill="hsl(${hue} 42% ${12 + next() * 12}%)"/>${Array.from({ length: 5 }, (_, k) => next() > .5 ? `<rect x="${i * 50 + 10 + next() * 18}" y="${HEIGHT - h + 14 + k * 24}" width="8" height="10" fill="hsl(46 90% 70%)"/>` : "").join("")}`; }).join("")}`,
  // 山
  (hue, next) => [180, 230, 285, 340].map((y, i) => wave(y, 46 - i * 8, `hsl(${hue + i * 6} 34% ${66 - i * 14}%)`, next() * 6)).join(""),
  // 唱片
  (hue, next) => { const x = 380 + next() * 60; return `<circle cx="${x}" cy="200" r="150" fill="hsl(${hue} 20% 10%)"/>${[120, 96, 72].map(r => `<circle cx="${x}" cy="200" r="${r}" fill="none" stroke="hsl(${hue} 20% 24%)" stroke-width="2"/>`).join("")}<circle cx="${x}" cy="200" r="46" fill="hsl(${hue + 150} 80% 62%)"/><circle cx="${x}" cy="200" r="7" fill="#fff"/>`; },
  // 花瓣
  (hue, next) => Array.from({ length: 60 }, () => `<ellipse cx="${next() * WIDTH}" cy="${150 + next() * 250}" rx="${10 + next() * 16}" ry="${7 + next() * 8}" transform="rotate(${next() * 180} 320 280)" fill="hsl(${hue + next() * 26} 82% ${60 + next() * 26}%)" opacity=".85"/>`).join(""),
  // 几何
  (hue, next) => Array.from({ length: 40 }, (_, i) => `<rect x="${(i % 8) * 80}" y="${Math.floor(i / 8) * 80}" width="80" height="80" fill="hsl(${hue + next() * 120} 62% ${34 + next() * 36}%)"/>${next() > .5 ? `<circle cx="${(i % 8) * 80 + 40}" cy="${Math.floor(i / 8) * 80 + 40}" r="${14 + next() * 20}" fill="hsl(${hue + 180} 70% 82%)"/>` : ""}`).join(""),
];
/** 夜色和深色画面、浅色画面、鲜艳画面都要有，才看得出取色的边界情况。 */
const skies = [[52, 74], [10, 26], [72, 88], [56, 66], [28, 56], [40, 60]] as const;

function cover(seed: number, title: string): string {
  const next = random(seed + 1), kind = seed % scenes.length, hue = Math.round(next() * 360);
  const [top, bottom] = skies[kind];
  const text = title.replace(/[&<>"]/g, "").slice(0, 8);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}"><defs><linearGradient id="s" x2="0" y2="1"><stop stop-color="hsl(${hue + 24} 62% ${top}%)"/><stop offset="1" stop-color="hsl(${hue} 74% ${bottom}%)"/></linearGradient></defs><rect width="${WIDTH}" height="${HEIGHT}" fill="url(#s)"/>${scenes[kind](hue, next)}<text x="50%" y="52%" text-anchor="middle" dominant-baseline="middle" fill="#fff" stroke="rgba(0,0,0,.18)" stroke-width="1" font-family="serif" font-size="68" font-weight="700">${text}</text></svg>`;
}

export { cover };
