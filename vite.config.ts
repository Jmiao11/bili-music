import { miniWindowBundle } from "./scripts/vite/mini-bundle.ts";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { vueFeatureFlags } from "./scripts/vue/features.ts";
import { preserveHtmlScripts, ordinaryTypeScriptScripts } from "./scripts/vite/preserve-html.ts";

const ui = fileURLToPath(new URL("./ui/", import.meta.url));
const host = process.env.TAURI_DEV_HOST;
const tauriConfig = JSON.parse(fs.readFileSync(new URL("./src-tauri/tauri.conf.json", import.meta.url), "utf8")) as { version?: string };

export default defineConfig({
  root: "ui",
  base: "./",
  publicDir: false,
  clearScreen: false,
  plugins: [preserveHtmlScripts(), ordinaryTypeScriptScripts(), vue(), miniWindowBundle()],
  define: {
    ...vueFeatureFlags,
    __OPENCC_LICENSE__: JSON.stringify(fs.readFileSync(new URL("./src-tauri/src/lyrics/OPENCC-LICENSE", import.meta.url), "utf8")),
    __APP_VERSION__: JSON.stringify(tauriConfig.version ?? "2.1.0"),
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    modulePreload: false,
    minify: false,
    target: "esnext",
    sourcemap: false,
    // CSP 的 style-src 不允许 data:，小样式文件也要保留成文件。
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: { main: `${ui}index.html` },
    },
  },
});
