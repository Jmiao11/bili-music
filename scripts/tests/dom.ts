import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { testGroups } from "./groups.ts";

const root = path.resolve(import.meta.dirname, "../..");
// 可以只跑名字里含某个词的文件：npm run test:dom -- mobile account。-- 开头的参数原样交给 node --test。
const options = process.argv.slice(2).filter(argument => argument.startsWith("--")), filters = process.argv.slice(2).filter(argument => !argument.startsWith("--"));
const files = testGroups(root).after.filter(file => !filters.length || filters.some(filter => file.includes(filter)));
if (!files.length) throw Error("没有匹配的 DOM 测试：" + filters.join(" "));
// 所有测试进程共用一份界面构建，跑完即删，不会用到旧代码。
const bundles = fs.mkdtempSync(path.join(os.tmpdir(), "bili-bundles-"));
try {
  const result = spawnSync(process.execPath, ["--test", ...options, ...files], { cwd: root, stdio: "inherit", env: { ...process.env, BILI_TEST_BUNDLES: bundles } });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  fs.rmSync(bundles, { recursive: true, force: true });
}
