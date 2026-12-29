import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { manifest, missingFiles, releasePlan } from "../scripts/release/assets.ts";

test("正式版需要八个完整附件和三份签名，关闭 Mac 更新仍保留两个 DMG", () => {
  const plan = releasePlan("2.1.0", false, true);
  assert.equal(plan.tag, "v2.1.0");
  assert.equal(plan.files.length, 8);
  const assets = plan.files.map(name => ({ name, state: "uploaded", size: 1 }));
  assets[0].size = 0;
  assets[1].state = "starter";
  assets[2].name = assets[2].name.replace("2.1.0", "2.0.0");
  assert.deepEqual(missingFiles(plan.files, assets), plan.files.slice(0, 3));
  const signatures = { "windows-x86_64": "win", "darwin-aarch64": "arm", "darwin-x86_64": "intel" };
  const url = "https://example.test/releases/download/v2.1.0";
  assert.deepEqual(manifest(plan, url, signatures), { version: "2.1.0", platforms: {
    "windows-x86_64": { signature: "win", url: url + "/Bili-Music-v2.1.0-windows-x64-setup.exe" },
    "darwin-aarch64": { signature: "arm", url: url + "/Bili-Music-v2.1.0-macos-arm64.app.tar.gz" },
    "darwin-x86_64": { signature: "intel", url: url + "/Bili-Music-v2.1.0-macos-x64.app.tar.gz" },
  } });
  assert.throws(() => manifest(plan, url, { ...signatures, "darwin-x86_64": " " }), /x64.app.tar.gz/);
  const manual = releasePlan("2.1.0", false, false);
  assert.deepEqual(manual.files, plan.files.filter(name => !name.endsWith(".tar.gz")));
  assert.deepEqual(Object.keys(manifest(manual, url, signatures).platforms), ["windows-x86_64"]);
  assert.throws(() => manifest(manual, url, {}), /setup.exe/);
});

test("测试发布只用预发行标签，新版补丁号加一，旧版四个安装包另加前缀", () => {
  const plan = releasePlan("2.1.9", true, true);
  assert.equal(plan.tag, "update-test-v2.1.10");
  assert.equal(plan.version, "2.1.10");
  assert.equal(plan.files.length, 12);
  assert.equal(plan.files.filter(n => n.startsWith("OLD-Bili-Music-v2.1.9-")).length, 4);
  assert.throws(() => releasePlan("2.1.0-beta", true, true));
});

test("打包检查能在正式和测试两个方向拒绝错误更新源", t => {
  const dir = mkdtempSync(join(tmpdir(), "release-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "binary");
  const check = (mode: string) => spawnSync(process.execPath, ["scripts/check-update-source.ts", mode, file]).status;
  writeFileSync(file, "release");
  assert.equal(check("release"), 0);
  assert.equal(check("test"), 1);
  for (const encoding of ["utf8", "utf16le"] as const) {
    writeFileSync(file, "update-test", encoding);
    assert.equal(check("test"), 0);
    assert.equal(check("release"), 1);
  }
});

test("NSIS 安装与卸载使用应用图标及合规尺寸位图", () => {
  const nsis = JSON.parse(readFileSync("src-tauri/tauri.windows.conf.json", "utf8")).bundle.windows.nsis;
  assert.equal(nsis.installerIcon, "icons/icon.ico");
  assert.equal(nsis.uninstallerIcon, nsis.installerIcon);
  for (const [path, width, height] of [[nsis.headerImage, 150, 57], [nsis.sidebarImage, 164, 314]]) {
    const data = readFileSync("src-tauri/" + path);
    assert.equal(data.toString("ascii", 0, 2), "BM");
    assert.equal(data.readUInt32LE(18), width);
    assert.equal(data.readUInt32LE(22), height);
  }
});
