export type Asset = { name: string; state: string; size: number; digest?: string | null };
type Signature = { signature: string; url: string };

export function releasePlan(base: string, test: boolean, mac: boolean) {
  if (!/^\d+\.\d{1,3}\.\d{1,3}$/.test(base)) throw Error("版本格式错误：" + base);
  const version = test ? base.replace(/\d+$/, n => String(Number(n) + 1)) : base;
  const tag = (test ? "update-test-v" : "v") + version;
  const prefix = "Bili-Music-v" + version + "-";
  const installers = ["windows-x64-setup.exe", "macos-arm64.dmg", "macos-x64.dmg", "android-arm64.apk"];
  const updates: Record<string, string> = { "windows-x86_64": prefix + installers[0] };
  if (mac) {
    updates["darwin-aarch64"] = prefix + "macos-arm64.app.tar.gz";
    updates["darwin-x86_64"] = prefix + "macos-x64.app.tar.gz";
  }
  const files = [prefix + "windows-x64.zip", ...installers.map(name => prefix + name), ...Object.values(updates).slice(1), "latest.json"];
  if (test) files.push(...installers.map(name => "OLD-Bili-Music-v" + base + "-" + name));
  return { version, tag, updates, files };
}

export function missingFiles(names: string[], assets: Asset[]) {
  return names.filter(name => !assets.some(a => a.name === name && a.state === "uploaded" && a.size > 0));
}

export function manifest(plan: ReturnType<typeof releasePlan>, downloads: string, signatures: Record<string, string | undefined>) {
  const platforms: Record<string, Signature> = {};
  for (const [platform, file] of Object.entries(plan.updates)) {
    const signature = signatures[platform]?.trim();
    if (!signature) throw Error("缺少更新签名：" + file);
    platforms[platform] = { signature, url: downloads + "/" + file };
  }
  return { version: plan.version, platforms };
}
