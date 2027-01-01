import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { manifest, missingFiles, releasePlan, type Asset } from "../scripts/release/assets.ts";
import { publish } from "../scripts/release/publish.ts";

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

test("磁盘映像被占用时多等几次，其他错误立即按原错误码退出", { skip: process.platform === "win32" }, t => {
  const dir = mkdtempSync(join(tmpdir(), "hdiutil-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = join(dir, "fake"), calls = join(dir, "calls"), script = join(dir, "hdiutil");
  const source = readFileSync("scripts/release/macos/hdiutil", "utf8");
  writeFileSync(script, source.replace("/usr/bin/hdiutil", `"${fake}"`).replace("2 5 10 15 stop", "0 0 0 0 stop"));
  chmodSync(script, 0o755);
  const run = (busy: number, error: string, code: number) => {
    rmSync(calls, { force: true });
    writeFileSync(fake, `#!/usr/bin/env bash\necho "$*" >> "${calls}"\nif (( $(wc -l < "${calls}") <= ${busy} )); then echo "${error}" >&2; exit ${code}; fi\necho "/dev/disk4"\n`);
    chmodSync(fake, 0o755);
    const { status, stdout } = spawnSync(script, ["detach", "a b"], { encoding: "utf8" });
    assert.ok(existsSync(calls));
    return [status, stdout, readFileSync(calls, "utf8").trim().split("\n").length];
  };
  assert.deepEqual(run(3, "couldn't eject disk4 - Resource busy", 16), [0, "/dev/disk4\n", 4]);
  assert.deepEqual(run(9, "couldn't eject disk4 - Resource busy", 16), [16, "", 5]);
  assert.deepEqual(run(9, "create failed - No space left on device", 1), [1, "", 1]);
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

function releaseFixture(t: TestContext, testing = false) {
  const dir = mkdtempSync(join(tmpdir(), "release-job-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sha = "a".repeat(40);
  const plan = releasePlan("2.1.0", testing, true);
  const env = {
    BASE_VERSION: "2.1.0", TEST_BUILD: String(testing), BUILDS_OK: "true", HAS_KEYS: "true",
    GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: "refs/tags/" + plan.tag, GITHUB_SHA: sha,
    GITHUB_REPOSITORY: "test/repo", GITHUB_OUTPUT: join(dir, "outputs"), RUNNER_TEMP: dir,
    WINDOWS_SIG: "win", ARM64_SIG: "arm", X64_SIG: "intel",
    WINDOWS_SHA256: "1".repeat(64), ARM64_SHA256: "2".repeat(64), X64_SHA256: "3".repeat(64),
  };
  const assets: Asset[] = plan.files.map(name => ({ name, state: "uploaded", size: 12 }));
  const packages = Object.values(plan.updates).map((name, i) => {
    const asset = assets.find(a => a.name === name)!;
    asset.digest = "sha256:" + String(i + 1).repeat(64);
    return asset;
  });
  const release = { tag_name: plan.tag, draft: !testing, prerelease: testing, target_commitish: sha, assets };
  const remote = { exists: true, tagCommit: "", afterWrite: () => {} };
  const writes: string[][] = [];
  const gh = (...args: string[]) => {
    const [group, command, tag] = args;
    if (group === "api") {
      if (command === "repos/test/repo/releases/42") return JSON.stringify(release);
      if (command === "repos/test/repo/git/matching-refs/tags/" + plan.tag) {
        const ref = "refs/tags/" + plan.tag;
        return JSON.stringify([{ ref: ref + "-rc" }, ...(remote.tagCommit ? [{ ref }] : [])]);
      }
      if (command === "repos/test/repo/commits/tags/" + plan.tag) return remote.tagCommit;
      throw Error(command);
    }
    assert.equal(group, "release");
    assert.equal(tag, plan.tag);
    if (command === "view") return remote.exists ? "42" : "";
    if (command === "download") return readFileSync(join(dir, "latest.json"), "utf8");
    writes.push(args);
    if (command === "edit" && args.includes("--target")) release.target_commitish = args[args.indexOf("--target") + 1];
    remote.afterWrite();
    return "";
  };
  const run = (step: string, folder?: string) => publish(folder ? [step, folder] : [step], env, gh);
  return { dir, run, env, remote, writes, release, packages };
}

test("重跑旧清单时，任一包的远端摘要失配或缺失都不得覆盖清单", t => {
  const h = releaseFixture(t, true);
  for (const file of h.packages) {
    const digest = file.digest;
    for (const mismatch of [null, "sha256:" + "9".repeat(64)]) {
      file.digest = mismatch;
      assert.throws(() => h.run("finish"), /SHA-256.*旧作业/);
    }
    file.digest = digest;
  }
  assert.deepEqual(h.writes, []);
  h.run("finish");
  assert.equal(h.writes.length, 1);
  h.remote.afterWrite = () => { h.packages[0].digest = null; };
  assert.throws(() => h.run("finish"), /SHA-256/);
});

test("标签重跑对已公开正式版只验证，后续作业也不能写", t => {
  const h = releaseFixture(t);
  h.env.GITHUB_EVENT_NAME = "push";
  h.remote.tagCommit = h.env.GITHUB_SHA;
  h.release.draft = false;
  h.run("prepare");
  assert.match(readFileSync(h.env.GITHUB_OUTPUT, "utf8"), /allow=false/);
  assert.throws(() => h.run("finish"), /已公开/);
  assert.deepEqual(h.writes, []);
});

test("单独重跑平台作业不能撤下现有清单，每次上传前须复查草稿状态", t => {
  const h = releaseFixture(t);
  writeFileSync(join(h.dir, h.packages[0].name), "setup");
  writeFileSync(join(h.dir, h.packages[1].name), "app");
  assert.throws(() => h.run("upload", h.dir), /已有更新清单/);
  assert.deepEqual(h.writes, []);
  h.release.assets = h.release.assets.filter(a => a.name !== "latest.json");
  h.remote.afterWrite = () => { h.release.draft = false; };
  assert.throws(() => h.run("upload", h.dir), /已公开/);
  assert.deepEqual(h.writes.map(args => args[1]), ["upload"]);
});

test("功能分支的测试标签从 master 创建，说明保留实际构建提交", t => {
  const h = releaseFixture(t, true);
  h.remote.exists = false;
  h.run("prepare");
  const [create] = h.writes;
  assert.deepEqual(create.slice(0, 6), ["release", "create", "update-test-v2.1.1", "--prerelease", "--target", "master"]);
  assert.ok(create[create.indexOf("--notes") + 1].includes(h.env.GITHUB_SHA.slice(0, 7)));
});

test("未打标签的草稿跟随当前提交，已有标签不允许改指其他提交", t => {
  const h = releaseFixture(t);
  h.release.target_commitish = "b".repeat(40);
  assert.throws(() => h.run("finish"), /草稿目标已改变/);
  h.run("prepare");
  const [edit] = h.writes;
  assert.equal(edit[1], "edit");
  assert.equal(edit[edit.indexOf("--target") + 1], h.env.GITHUB_SHA);
  assert.ok(edit[edit.indexOf("--notes") + 1].includes(h.env.GITHUB_SHA));
  h.writes.length = 0;
  h.remote.tagCommit = "c".repeat(40);
  assert.throws(() => h.run("prepare"), /指向其他提交/);
  assert.throws(() => h.run("finish"), /指向其他提交/);
  assert.deepEqual(h.writes, []);
});

test("测试包只等打好的平台，清单不写缺附件的平台，全部缺少时才失败", t => {
  const h = releaseFixture(t, true);
  h.env.BUILDS_OK = "false";
  const written = () => Object.keys(JSON.parse(readFileSync(join(h.dir, "latest.json"), "utf8")).platforms);
  const drop = (tag: string) => { h.release.assets = h.release.assets.filter(a => !a.name.includes(tag)); };
  drop("OLD-Bili-Music-v2.1.0-macos-x64");
  h.run("finish");
  assert.deepEqual(written(), ["windows-x86_64", "darwin-aarch64"]);
  drop("macos");
  h.env.ARM64_SIG = h.env.ARM64_SHA256 = h.env.X64_SIG = h.env.X64_SHA256 = "";
  h.run("finish");
  assert.deepEqual(written(), ["windows-x86_64"]);
  drop("windows");
  h.run("finish");
  assert.deepEqual(written(), [], "安卓不看清单，也能单独先测");
  drop("android");
  assert.throws(() => h.run("finish"), /没有可以测试的平台/);
});

test("正式版缺任何一个附件，或任何一个平台失败，都不写清单", t => {
  const h = releaseFixture(t);
  h.env.BUILDS_OK = "false";
  assert.throws(() => h.run("finish"), /不完整/);
  h.env.BUILDS_OK = "true";
  const assets = h.release.assets;
  for (const missing of assets.filter(a => a.name !== "latest.json")) {
    h.release.assets = assets.filter(a => a !== missing);
    assert.throws(() => h.run("finish"), /不完整/, missing.name);
  }
  assert.deepEqual(h.writes, []);
});

test("测试包重新打包前清空旧附件，也可以只补跑缺少的平台", t => {
  const h = releaseFixture(t, true);
  h.run("prepare");
  assert.deepEqual(h.writes.filter(args => args[1] === "delete-asset").map(args => args[3]), h.release.assets.map(a => a.name));
  h.writes.length = 0;
  rmSync(h.env.GITHUB_OUTPUT);
  writeFileSync(join(h.dir, h.packages[1].name), "app");
  h.run("upload", h.dir);
  assert.deepEqual(h.writes.map(args => args[1]), ["delete-asset", "upload"]);
});
