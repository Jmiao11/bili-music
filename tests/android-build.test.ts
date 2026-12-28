import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkAndroidInputs, writeAndroidVersion } from "../scripts/android/inputs.ts";

test("a warm Cargo cache cannot hide missing Android build inputs", t => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "android-inputs-"));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const generated = path.join(project, "app/generated");
  fs.mkdirSync(generated, { recursive: true });
  for (const name of ["Ipc", "Logger", "PermissionHelper", "Rust", "RustWebChromeClient", "RustWebView", "RustWebViewClient", "WryActivity"]) {
    fs.writeFileSync(path.join(generated, name + ".kt"), "test");
  }
  fs.writeFileSync(path.join(generated, "proguard-wry.pro"), "test");
  for (const file of ["tauri.settings.gradle", "app/tauri.build.gradle.kts", "app/tauri.properties", "app/generated/TauriActivity.kt", "app/proguard-tauri.pro"]) {
    const expected = path.join(project, file);
    assert.throws(() => checkAndroidInputs(project, generated), (error: Error) =>
      error.message.includes(expected) && error.message.includes("CARGO_TARGET_DIR"));
    fs.writeFileSync(expected, "test");
  }
  checkAndroidInputs(project, generated);
});

test("each Android build takes its version from the current Tauri config", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "android-version-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, "gen/android");
  fs.mkdirSync(path.join(project, "app"), { recursive: true });
  for (const [version, code] of [["1.1.0", 1001000], ["2.0.0", 2000000], ["2.12.34", 2012034]]) {
    fs.writeFileSync(path.join(root, "tauri.conf.json"), JSON.stringify({ version }));
    writeAndroidVersion(project);
    assert.equal(fs.readFileSync(path.join(project, "app/tauri.properties"), "utf8"),
      `tauri.android.versionCode=${code}\ntauri.android.versionName=${version}\n`);
  }
});
