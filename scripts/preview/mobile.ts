/** 手机和平板界面预览：npm run preview:mobile，加 -- --host 可以用同一网络里的真手机打开。用合成数据，不进正式包。 */
import { fileURLToPath } from "node:url";
import { createServer, type Plugin } from "vite";
import { cover } from "./covers.ts";
import { songs } from "./songs.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const port = 1430;

/** 指定秒数的静音，播放进度照常走。 */
function silence(seconds: number): Buffer {
  const rate = 8000, size = rate * seconds, wav = Buffer.alloc(44 + size, 128);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + size, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write("data", 36); wav.writeUInt32LE(size, 40);
  return wav;
}

const choice = (name: string, label: string, options: readonly (readonly [string, string])[]) =>
  `<label>${label}<select name="${name}">${options.map(([value, text]) => `<option value="${value}">${text}</option>`).join("")}</select></label>`;
const frame = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Bili Music 手机预览</title><meta name="viewport" content="width=device-width">
<style>
  body { margin: 0; min-height: 100vh; display: grid; grid-template-rows: auto 1fr; justify-items: center; background: #dcdcdf; color: #222; font: 13px system-ui, sans-serif; }
  form { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px 18px; padding: 12px; } label { display: flex; align-items: center; gap: 6px; } select, button { font: inherit; padding: 4px 6px; }
  div { align-self: start; margin: 4px 0 24px; padding: 11px; border-radius: 55px; background: #111; box-shadow: 0 24px 60px rgba(0,0,0,.28); } iframe { display: block; border: 0; border-radius: 44px; background: #888; }
</style>
<form>
  ${choice("size", "大小", [["390x844", "390 × 844"], ["360x640", "360 × 640（矮）"], ["320x568", "320 × 568（最小）"], ["430x932", "430 × 932"], ["800x1280", "平板竖屏"], ["1280x800", "平板横屏"], ["960x600", "小平板横屏"], ["640x800", "平板分屏一半"], ["420x800", "平板分屏三分之一"]])}
  ${choice("touch", "系统", [["1", "手机和平板"], ["", "电脑窄窗口"]])}
  ${choice("theme", "主题", [["", "跟随设置"], ["light", "浅色"], ["dynamic", "动态"], ["dark", "深色"], ["image", "背景图"]])}
  ${choice("state", "状态", [["", "正常"], ["guest", "未登录"], ["empty", "全新安装"], ["offline", "没有网络"], ["many", "400 首"]])}
  ${choice("safe", "刘海和手势条", [["44,22", "留出"], ["", "不留"]])}
  <button type="button">重新打开</button>
</form>
<div><iframe title="手机预览" allow="autoplay; clipboard-write"></iframe></div>
<script>
  // 手机直接打开这个地址时不套外框。
  if (matchMedia("(hover: none)").matches) location.replace("/?touch=1");
  const form = document.querySelector("form"), view = document.querySelector("iframe");
  function show() {
    const data = new FormData(form), [width, height] = data.get("size").split("x");
    Object.assign(view.style, { width: width + "px", height: height + "px" });
    data.delete("size");
    const url = "/?" + new URLSearchParams([...data].filter(([, value]) => value));
    if (view.dataset.url !== url) view.src = view.dataset.url = url;
  }
  form.onchange = show; form.querySelector("button").onclick = () => { view.dataset.url = ""; show(); }; show();
</script></html>`;

const preview: Plugin = {
  name: "mobile-preview",
  transformIndexHtml: () => [{ tag: "script", attrs: { type: "module", src: `/@fs/${root.replaceAll("\\", "/").replace(/^\//, "")}scripts/preview/mock.ts` }, injectTo: "head-prepend" }],
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const url = new URL(request.url ?? "/", "http://preview");
      const image = /^\/__preview\/cover\/(\d+)\.svg$/.exec(url.pathname);
      if (url.pathname === "/phone") response.setHeader("content-type", "text/html; charset=utf-8").end(frame);
      else if (image) response.setHeader("content-type", "image/svg+xml").setHeader("cache-control", "max-age=3600").end(cover(Number(image[1]), songs[Number(image[1])]?.[0] ?? ""));
      else if (url.pathname === "/__preview/audio.wav") {
        const body = silence(Math.min(1200, Number(url.searchParams.get("s")) || 200)), range = /bytes=(\d+)-(\d*)/.exec(request.headers.range ?? "");
        const start = range ? Number(range[1]) : 0, end = range?.[2] ? Number(range[2]) : body.length - 1;
        response.writeHead(range ? 206 : 200, { "content-type": "audio/wav", "accept-ranges": "bytes", "content-length": end - start + 1, ...(range ? { "content-range": `bytes ${start}-${end}/${body.length}` } : {}) }).end(body.subarray(start, end + 1));
      } else next();
    });
  },
};

const host = process.argv.includes("--host");
const server = await createServer({
  configFile: `${root}vite.config.ts`, plugins: [preview], cacheDir: `${root}node_modules/.vite-preview`,
  server: { port, strictPort: true, host: host || "127.0.0.1", fs: { allow: [root] } },
});
await server.listen();
const lan = host ? server.resolvedUrls?.network.map(url => `手机打开：${url}`) ?? [] : ["要用真手机试，加上 -- --host 再启动一次。"];
console.log([`电脑打开：http://127.0.0.1:${port}/phone`, ...lan, "Ctrl+C 停止。"].join("\n"));
