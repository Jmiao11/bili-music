import { fileURLToPath } from "node:url";
import { renderApplicationHtml } from "../../scripts/vue/shell-html.ts";
const mountedApplicationHtml = await renderApplicationHtml(fileURLToPath(new URL("../..", import.meta.url)));
import assert from "node:assert/strict";
import { readFileSync } from "../helpers/module-syntax.ts";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.join(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

test("main titlebar exposes the mini player without changing the minimize control", () => {
  const html = mountedApplicationHtml;
  assert.match(html, /id="mini-player-button"/);
  assert.match(html, /id="window-minimize-button"/);
  const utilityIndex = html.indexOf('class="window-utility-controls"');
  const miniIndex = html.indexOf('id="mini-player-button"');
  const controlsIndex = html.indexOf('class="window-controls"');
  assert.ok(utilityIndex < miniIndex && miniIndex < controlsIndex);
  assert.ok(miniIndex < html.indexOf('id="window-minimize-button"'));
  assert.match(read("ui/app.ts"), /startMiniPlayerHost\(\);/);
  assert.ok(existsSync(path.join(root, "ui/mini.html")));
  assert.ok(existsSync(path.join(root, "ui/mini.ts")));
  assert.ok(existsSync(path.join(root, "ui/mini.css")));
});

test("mini capability is scoped to the mini window and only grants required window APIs", () => {
  const capability = JSON.parse(read("src-tauri/capabilities/mini.json"));
  assert.deepEqual(capability.windows, ["mini"]);
  assert.deepEqual(capability.permissions, [
    "core:event:default",
    "core:window:allow-start-dragging",
    "core:window:allow-start-resize-dragging",
    "core:window:allow-outer-position",
    "core:window:allow-outer-size",
    "core:window:allow-set-position",
    "core:window:allow-set-size",
    "core:window:allow-available-monitors",
  ]);
});

test("backend registers the three mini window commands and close recovery hook", () => {
  const backend = read("src-tauri/src/main.rs");
  const miniBackend = read("src-tauri/src/mini_player.rs");
  assert.match(backend, /mod mini_player;/);
  assert.match(backend, /mini_player::open_mini_player/);
  assert.match(backend, /mini_player::mini_player_ready/);
  assert.match(backend, /mini_player::exit_mini_player/);
  assert.match(backend, /on_window_event/);
  assert.match(miniBackend, /#\[cfg\(target_os = "windows"\)\]/);
  assert.doesNotMatch(miniBackend, /cfg!\(windows\)/);
  assert.match(miniBackend, /pub\s+async\s+fn\s+open_mini_player/);
});

test("小窗可以调大小，界面和原生窗口用同一组最小、最大尺寸", async () => {
  const backend = read("src-tauri/src/mini_player.rs"), { MINI_SIZE_LIMITS } = await import("../../ui/mini/view-model.ts");
  const range = (name: string) => new RegExp(`${name}: \\(f64, f64\\) = \\((\\d+)\\.0, (\\d+)\\.0\\)`).exec(backend)!.slice(1).map(Number);
  assert.deepEqual([range("MINI_MIN_SIZE"), range("MINI_MAX_SIZE")], [MINI_SIZE_LIMITS.min, MINI_SIZE_LIMITS.max]);
  assert.match(backend, /\.resizable\(true\)/);
});

test("mini window keeps rounded corners transparent on Windows and macOS", () => {
  const config = JSON.parse(read("src-tauri/tauri.conf.json"));
  const cargo = read("src-tauri/Cargo.toml");
  const miniBackend = read("src-tauri/src/mini_player.rs");
  assert.equal(config.app.macOSPrivateApi, true);
  assert.match(cargo, /tauri\s*=\s*\{[^}]*features\s*=\s*\[[^\]]*"macos-private-api"/s);
  assert.match(miniBackend, /cfg\(any\(target_os = "windows", target_os = "macos"\)\)/);
  assert.match(miniBackend, /builder\.transparent\(true\)/);
});

test("mini page controls start disabled and favorite changes are published after real results", () => {
  const miniHtml = read("ui/mini.html");
  assert.doesNotMatch(miniHtml, /id="mini-uploader"/);
  assert.doesNotMatch(miniHtml, /id="mini-status"/);
  assert.match(miniHtml, /id="mini-title-viewport"/);
  for (const id of ["mini-previous", "mini-play-pause", "mini-next", "mini-favorite"]) {
    assert.match(miniHtml, new RegExp(`id="${id}"[^>]*disabled`), id);
  }

  const main = read("ui/features/library/library-ui.ts");
  assert.ok((main.match(/bilibili-music-favorite-change/g) ?? []).length >= 2);
});
