import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { manifest, missingFiles, releasePlan, type Asset } from "./assets.ts";

const env = process.env;
const test = env.TEST_BUILD === "true", mac = env.MACOS_IN_APP_UPDATE !== "false";
const base = env.BASE_VERSION || JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")).version;
const plan = releasePlan(base, test, mac);
const { tag, version } = plan;
const repo = env.GITHUB_REPOSITORY!;
const downloads = `https://github.com/${repo}/releases/download/${tag}`;
const api = `https://api.github.com/repos/${repo}/releases/tags/${tag}`;
const tagPush = env.GITHUB_EVENT_NAME === "push" && env.GITHUB_REF === "refs/tags/" + tag;
if (env.GITHUB_EVENT_NAME !== "workflow_dispatch" && (!tagPush || test)) throw Error("触发事件或版本与标签不符：" + tag);
const gh = (...args: string[]) => execFileSync("gh", ["release", ...args, "--repo", repo], { encoding: "utf8" });

function view(creating = false): { isDraft: boolean; assets: Asset[] } | undefined {
  const result = spawnSync("gh", ["release", "view", tag, "--repo", repo, "--json", "tagName,isDraft,isPrerelease,assets"], { encoding: "utf8" });
  if (result.error) throw result.error;
  if (creating && result.status === 1 && /release not found/i.test(result.stderr)) return;
  if (result.status !== 0) throw Error(result.stderr);
  const release = JSON.parse(result.stdout);
  if (release.tagName !== tag || typeof release.isDraft !== "boolean" || !Array.isArray(release.assets)
    || (test && (!release.isPrerelease || release.isDraft))) throw Error("发布状态不符合预期：" + tag);
  return release;
}

function prepare() {
  if (!test && env.HAS_KEYS !== "true") throw Error("正式构建缺少更新公私钥或安卓签名配置");
  const current = view(true);
  const allow = !current || current.isDraft || test || tagPush;
  if (!current) {
    const prefix = "Bili-Music-" + tag;
    const notes = test
      ? "仅用于验证应用内更新。请安装 OLD- 开头的旧版，再在应用内检查更新。同一次构建的新旧包配套使用。"
      : [`构建版本 ${tag}（${env.GITHUB_SHA!.slice(0, 7)}）。请选择对应平台的安装包。`,
        "", "## 下载", "", "| 平台 | 文件 |", "| --- | --- |",
        `| Windows x64 安装版 | ${prefix}-windows-x64-setup.exe |`,
        `| Windows x64 免安装版 | ${prefix}-windows-x64.zip |`,
        `| macOS Apple 芯片 | ${prefix}-macos-arm64.dmg |`,
        `| macOS Intel 芯片 | ${prefix}-macos-x64.dmg |`,
        `| Android 9 及以上（arm64） | ${prefix}-android-arm64.apk |`,
        "", "## macOS 首次打开", "", "应用尚未公证。macOS 15 及以上请先尝试打开一次。如系统阻止，请确认下载来源后到「系统设置 → 隐私与安全性」点「仍要打开」。",
        "", "如果仍提示应用已损坏，请先重新下载并确认来自本仓库的发布页。仅在确认文件可信后，才在终端移除该应用的隔离标记。",
        "", "```sh", 'sudo xattr -r -d com.apple.quarantine "/Applications/Bili Music.app"', "```",
        "", `变更见 [CHANGELOG.md](https://github.com/${repo}/blob/${env.GITHUB_SHA}/CHANGELOG.md)。`].join("\n");
    gh("create", tag, test ? "--prerelease" : "--draft", "--target", env.GITHUB_SHA!, "--title", "Bili Music " + tag, "--notes", notes);
  } else if (!allow) {
    console.log(tag + " 已发布，本次只构建验证，不上传。");
  } else {
    for (const { name } of current.assets) {
      if (name === "latest.json" || (!mac && ["arm64", "x64"].some(arch => name === `Bili-Music-v${version}-macos-${arch}.app.tar.gz`))) gh("delete-asset", tag, name, "--yes");
    }
  }
  appendFileSync(env.GITHUB_OUTPUT!, `base=${base}\nversion=${version}\nallow=${allow}\napi=${api}\ndownloads=${downloads}\n`);
}

function writable() {
  const release = view()!;
  if (!test && !tagPush && !release.isDraft) throw Error("拒绝覆盖已发布版本");
  return release.assets;
}

function upload(folder: string) {
  // GitHub 单独重跑平台作业时不重新跑 prepare。先撤下与旧包配套的签名。
  if (writable().some(a => a.name === "latest.json")) {
    try { gh("delete-asset", tag, "latest.json", "--yes"); }
    catch (error) { if (writable().some(a => a.name === "latest.json")) throw error; }
  }
  const files = readdirSync(folder);
  if (!files.length || files.some(name => !plan.files.includes(name) || name === "latest.json")) throw Error("产物名称不正确：" + files);
  gh("upload", tag, ...files.map(name => folder + "/" + name), "--clobber");
}

function finish() {
  const assets = writable();
  const missing = missingFiles(plan.files.filter(name => name !== "latest.json"), assets);
  for (const name of missing) console.error("::error::缺少、未传完或为空：" + name);
  if (missing.length || env.BUILDS_OK !== "true") throw Error("构建或上传不完整，不发布 latest.json");
  const expected = manifest(plan, downloads, {
    "windows-x86_64": env.WINDOWS_SIG, "darwin-aarch64": env.ARM64_SIG, "darwin-x86_64": env.X64_SIG,
  });
  writeFileSync("latest.json", JSON.stringify(expected, null, 2));
  gh("upload", tag, "latest.json", "--clobber");
  const failures = missingFiles(plan.files, writable());
  for (const name of failures) console.error("::error::缺少、未传完或为空：" + name);
  if (failures.length) throw Error("附件不完整");
  const actual = JSON.parse(gh("download", tag, "--pattern", "latest.json", "--output", "-"));
  if (!isDeepStrictEqual(actual, expected)) throw Error("latest.json 版本、平台、地址或签名不匹配");
  console.log(tag, "已核对", plan.files.length, "个附件及清单");
}

switch (process.argv[2]) {
  case "prepare": prepare(); break;
  case "upload": upload(process.argv[3]); break;
  case "finish": finish(); break;
  default: throw Error("未知发布步骤");
}
