import fs from "node:fs";
import path from "node:path";

export function writeAndroidVersion(project: string) {
  const config = path.resolve(project, "../../tauri.conf.json");
  const version: unknown = JSON.parse(fs.readFileSync(config, "utf8")).version;
  if (typeof version !== "string" || !/^\d+\.\d{1,3}\.\d{1,3}$/.test(version)) {
    throw new Error("tauri.conf.json 的 version 须为主版本.次版本.修订号，后两段各不超过三位。");
  }
  const [major, minor, patch] = version.split(".").map(Number);
  const code = major * 1_000_000 + minor * 1_000 + patch;
  if (code < 1 || code > 2_100_000_000) throw new Error("安卓 versionCode 超出范围。");
  fs.writeFileSync(path.join(project, "app/tauri.properties"),
    `tauri.android.versionCode=${code}\ntauri.android.versionName=${version}\n`);
}

export function checkAndroidInputs(project: string, generated: string) {
  const required = [
    path.join(project, "tauri.settings.gradle"),
    ...["tauri.properties", "tauri.build.gradle.kts", "proguard-tauri.pro"].map(name => path.join(project, "app", name)),
    ...["TauriActivity.kt", "Ipc.kt", "Logger.kt", "PermissionHelper.kt", "Rust.kt",
      "RustWebChromeClient.kt", "RustWebView.kt", "RustWebViewClient.kt", "WryActivity.kt",
      "proguard-wry.pro"].map(name => path.join(generated, name)),
  ];
  const missing = required.filter(file => !fs.statSync(file, { throwIfNoEntry: false })?.isFile());
  if (missing.length) throw new Error(`缺少安卓生成文件：\n${missing.join("\n")}\n请把 CARGO_TARGET_DIR 指向本工作目录专用的新空目录，再按原参数重新打包。`);
}
