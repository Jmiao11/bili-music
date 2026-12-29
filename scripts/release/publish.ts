import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { manifest, missingFiles, releasePlan, type Asset } from "./assets.ts";

function runGh(...args: string[]) {
  const result = spawnSync("gh", args, { encoding: "utf8" });
  if (result.error) throw result.error;
  if (args[1] === "view" && result.status === 1 && /release not found/i.test(result.stderr)) return "";
  if (result.status !== 0) throw Error(result.stderr);
  return result.stdout.trim();
}

type Release = { tag_name: string; draft: boolean; prerelease: boolean; target_commitish: string; assets: Asset[] };

export function publish([action, folder]: string[], env: NodeJS.ProcessEnv, gh = runGh) {
  const test = env.TEST_BUILD === "true", mac = env.MACOS_IN_APP_UPDATE !== "false";
  const base = env.BASE_VERSION || JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")).version;
  const plan = releasePlan(base, test, mac);
  const { tag, version } = plan;
  const repo = env.GITHUB_REPOSITORY!, sha = env.GITHUB_SHA!;
  const downloads = `https://github.com/${repo}/releases/download/${tag}`;
  const api = `https://api.github.com/repos/${repo}/releases/tags/${tag}`;
  const tagPush = env.GITHUB_EVENT_NAME === "push" && env.GITHUB_REF === "refs/tags/" + tag;
  if (env.GITHUB_EVENT_NAME !== "workflow_dispatch" && (!tagPush || test)) throw Error("触发事件或版本与标签不符：" + tag);
  const release = (command: string, ...options: string[]) => gh("release", command, tag, ...options, "--repo", repo);

  function view(): Release | undefined {
    // gh release view 能查到草稿，但部分 CLI 版本的 assets 没有 digest。
    const id = release("view", "--json", "databaseId", "--jq", ".databaseId");
    if (!id) return;
    if (!/^\d+$/.test(id)) throw Error("无效的发布编号");
    const current: Release = JSON.parse(gh("api", `repos/${repo}/releases/${id}`));
    if (current.tag_name !== tag || typeof current.draft !== "boolean" || !Array.isArray(current.assets)
      || (test && (current.prerelease !== true || current.draft))) throw Error("发布状态不符合预期：" + tag);
    return current;
  }

  function checkTag() {
    if (test) return false;
    const refs: { ref: string }[] = JSON.parse(gh("api", `repos/${repo}/git/matching-refs/tags/${tag}`));
    if (!refs.some(item => item.ref === "refs/tags/" + tag)) return false;
    // 轻量标签和附注标签都核对最终提交。
    if (gh("api", `repos/${repo}/commits/tags/${tag}`, "--jq", ".sha") !== sha) {
      throw Error(tag + " 已指向其他提交，拒绝替换附件");
    }
    return true;
  }

  function writable() {
    const tagged = checkTag();
    const current = view();
    if (!current || (!test && !current.draft)) throw Error("发布不存在或已公开，拒绝写入：" + tag);
    if (!test && !tagged && current.target_commitish !== sha) throw Error("草稿目标已改变，请重新运行完整工作流");
    return current.assets;
  }

  function prepare() {
    if (!test && env.HAS_KEYS !== "true") throw Error("正式构建缺少更新公私钥、macOS 证书或安卓签名配置");
    const tagged = checkTag();
    const current = view();
    const allow = !current || current.draft || test;
    const prefix = "Bili-Music-" + tag;
    const notes = test
      ? `测试包构建提交 ${sha.slice(0, 7)}。请安装 OLD- 开头的配套旧版，再在应用内检查更新。`
      : [`构建版本 ${tag}（${sha.slice(0, 7)}）。请选择对应平台的安装包。`,
        "", "## 下载", "", "| 平台 | 文件 |", "| --- | --- |",
        `| Windows x64 安装版 | ${prefix}-windows-x64-setup.exe |`,
        `| Windows x64 免安装版 | ${prefix}-windows-x64.zip |`,
        `| macOS Apple 芯片 | ${prefix}-macos-arm64.dmg |`,
        `| macOS Intel 芯片 | ${prefix}-macos-x64.dmg |`,
        `| Android 9 及以上（arm64） | ${prefix}-android-arm64.apk |`,
        "", "## macOS 首次打开", "", "应用尚未公证。macOS 15 及以上请先尝试打开一次。如系统阻止，请确认下载来源后到「系统设置 → 隐私与安全性」点「仍要打开」。",
        "", "如果仍提示应用已损坏，请先重新下载并确认来自本仓库的发布页。仅在确认文件可信后，才在终端移除该应用的隔离标记。",
        "", "```sh", 'sudo xattr -r -d com.apple.quarantine "/Applications/Bili Music.app"', "```",
        "", `变更见 [CHANGELOG.md](https://github.com/${repo}/blob/${sha}/CHANGELOG.md)。`].join("\n");
    if (!allow) {
      console.log(tag + " 已发布，本次只构建验证，不上传。");
    } else if (!current) {
      release("create", test ? "--prerelease" : "--draft", "--target", test ? "master" : sha, "--title", "Bili Music " + tag, "--notes", notes);
    } else {
      if (test) release("edit", "--notes", notes);
      else if (!tagged) release("edit", "--target", sha, "--notes", notes);
      for (const { name } of current.assets) {
        // 测试包每次换密钥，上次留下的附件和这次的对不上。
        if (test || name === "latest.json" || (!mac && ["arm64", "x64"].some(arch => name === `Bili-Music-v${version}-macos-${arch}.app.tar.gz`))) {
          writable();
          release("delete-asset", name, "--yes");
        }
      }
    }
    appendFileSync(env.GITHUB_OUTPUT!, `base=${base}\nversion=${version}\nallow=${allow}\napi=${api}\ndownloads=${downloads}\n`);
  }

  function upload() {
    const files = readdirSync(folder);
    if (!files.length || files.some(name => !plan.files.includes(name) || name === "latest.json")) throw Error("产物名称不正确：" + files);
    for (const name of files) {
      if (writable().some(a => a.name === "latest.json")) {
        // 只有完整构建的 prepare 能撤下清单，防止单独重跑旧作业破坏新附件。测试包可以补跑没排到机器的平台。
        if (!test) throw Error("已有更新清单，请重跑完整工作流");
        release("delete-asset", "latest.json", "--yes");
      }
      release("upload", join(folder, name), "--clobber");
    }
  }

  /** 测试包按平台放行：附件齐全的先测，其余不写进清单。正式发布不走这里。 */
  function skipMissing(missing: string[]) {
    const platforms = { "windows-x86_64": "windows-x64", "darwin-aarch64": "macos-arm64", "darwin-x86_64": "macos-x64", android: "android-arm64" };
    const ready = Object.entries(platforms).filter(([platform, tag]) => {
      if (!missing.some(name => name.includes(tag))) return true;
      delete plan.updates[platform];
      console.log("::warning::这次没有打好，不写进测试清单：" + tag);
      return false;
    });
    if (!ready.length) throw Error("没有可以测试的平台");
  }

  function verifyAssets(withManifest: boolean) {
    const assets = writable();
    const missing = missingFiles(plan.files.filter(name => withManifest || name !== "latest.json"), assets);
    if (test) skipMissing(missing);
    else for (const name of missing) console.error("::error::缺少、未传完或为空：" + name);
    if (test ? missing.includes("latest.json") : missing.length || env.BUILDS_OK !== "true") throw Error("构建或上传不完整");
    const hashes: Record<string, string | undefined> = {
      "windows-x86_64": env.WINDOWS_SHA256, "darwin-aarch64": env.ARM64_SHA256, "darwin-x86_64": env.X64_SHA256,
    };
    for (const [platform, file] of Object.entries(plan.updates)) {
      const hash = hashes[platform];
      if (!hash || !/^[a-f0-9]{64}$/.test(hash) || assets.find(a => a.name === file)?.digest !== "sha256:" + hash) {
        throw Error(file + " 的 SHA-256 缺失或与签名作业不符，可能重跑了旧作业，请重跑完整工作流");
      }
    }
  }

  function finish() {
    verifyAssets(false);
    const expected = manifest(plan, downloads, {
      "windows-x86_64": env.WINDOWS_SIG, "darwin-aarch64": env.ARM64_SIG, "darwin-x86_64": env.X64_SIG,
    });
    const path = join(env.RUNNER_TEMP!, "latest.json");
    writeFileSync(path, JSON.stringify(expected, null, 2));
    release("upload", path, "--clobber");
    verifyAssets(true);
    const actual = JSON.parse(release("download", "--pattern", "latest.json", "--output", "-"));
    if (!isDeepStrictEqual(actual, expected)) throw Error("latest.json 版本、平台、地址或签名不匹配");
    console.log(tag, "已核对", plan.files.length, "个附件及清单");
  }

  switch (action) {
    case "prepare": return prepare();
    case "upload": return upload();
    case "finish": return finish();
    default: throw Error("未知发布步骤");
  }
}

if (import.meta.main) publish(process.argv.slice(2), process.env);
