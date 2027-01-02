import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setImmediate as eventTurn, setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import type { Plugin } from "vite";
import { vueFeatureFlags } from "./features.ts";

type Application = {
  /** 入口源码，路径相对 ui/。 */
  entry: string;
  /** 影响 plugins 和 prepare 的全部开关。漏写会让两种构建共用一份结果。 */
  variant?: unknown;
  plugins?: () => Promise<Plugin[]> | Plugin[];
  /** 构建前改 ui/ 的临时副本。 */
  prepare?: (root: string) => void;
};

const project = path.resolve(import.meta.dirname, "../..");
// 构建的是 ui/ 的副本，依赖和两处品牌素材仍从项目读取。
const applicationAlias = {
  viewerjs: path.join(project, "node_modules/viewerjs/dist/viewer.esm.js"),
  "reka-ui": path.join(project, "node_modules/reka-ui/dist/index.js"),
  vue: path.join(project, "node_modules/vue/dist/vue.runtime.esm-bundler.js"),
  "../../../../design": path.join(project, "design"),
  "../../../../src-tauri/gen/android": path.join(project, "src-tauri/gen/android"),
};
const shared = process.env.BILI_TEST_BUNDLES;
let directory = shared;
const scripts = new Map<string, Promise<vm.Script>>();

function bundleDirectory() {
  if (!directory) {
    const own = directory = fs.mkdtempSync(path.join(os.tmpdir(), "bili-bundles-"));
    process.on("exit", () => fs.rmSync(own, { recursive: true, force: true }));
  }
  return directory;
}

async function compile(root: string, output: string, application: Application) {
  // 构建工具很占内存，多数测试进程拿到的是现成结果，用不着加载。
  const [{ build }, { default: vue }] = await Promise.all([import("vite"), import("@vitejs/plugin-vue")]);
  // 只复制跟踪文件，运行时数据不会进入副本。
  for (const file of execFileSync("git", ["ls-files", "-z", "--", "ui"], { cwd: project, encoding: "utf8" }).split("\0").filter(Boolean)) {
    const target = path.join(root, file.slice(3));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(project, file), target);
  }
  fs.writeFileSync(path.join(root, "package.json"), '{"type":"module"}');
  application.prepare?.(root);
  const entry = path.join(root, "fixture-entry.ts");
  fs.writeFileSync(entry, application.entry);
  // 库模式不替换 NODE_ENV，写明后和正式包一样用生产版 Vue，也省掉运行时反复读环境变量。
  await build({ configFile: false, root, logLevel: "silent", plugins: [vue(), ...await application.plugins?.() ?? []], define: { ...vueFeatureFlags, "process.env.NODE_ENV": JSON.stringify("production"), "import.meta.url": JSON.stringify(pathToFileURL(entry).href) },
    resolve: { alias: applicationAlias },
    build: { outDir: output, minify: false, lib: { entry, formats: ["cjs"], fileName: () => "application.cjs" } },
  });
}

/** 第一个进程负责构建，其他进程等它写出标记。 */
async function compileOnce(key: string, application: Application) {
  const root = path.join(bundleDirectory(), key), ready = root + ".ready", failed = root + ".failed";
  try { fs.mkdirSync(root); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    for (let waited = 0; waited < 120_000; waited += 50) {
      if (fs.existsSync(ready)) return;
      if (fs.existsSync(failed)) throw Error("界面测试构建失败：" + fs.readFileSync(failed, "utf8"));
      await sleep(50);
    }
    throw Error("等待界面测试构建超时");
  }
  try {
    await compile(path.join(root, "ui"), path.join(root, "compiled"), application);
    fs.writeFileSync(ready, "");
  } catch (error) {
    fs.writeFileSync(failed, error instanceof Error ? error.stack ?? error.message : String(error));
    throw error;
  }
}

async function script(key: string, application: Application) {
  await compileOnce(key, application);
  const filename = path.join(bundleDirectory(), key, "compiled/application.cjs");
  return new vm.Script(`(function (exports) {"use strict";${fs.readFileSync(filename, "utf8")}\n})`, { filename });
}

/**
 * 相同的界面代码只构建、解析一次。每次调用返回值都从头执行，模块状态不共享。
 * 不用 import：Node 不会释放导入过的模块，每个用例的整套界面都会留在内存里。
 */
async function bundleApplication<T>(application: Application): Promise<() => Promise<T>> {
  const key = createHash("sha256").update(JSON.stringify([application.entry, application.variant ?? null])).digest("hex").slice(0, 16);
  let compiled = scripts.get(key);
  if (!compiled) scripts.set(key, compiled = script(key, application));
  const run = (await compiled).runInThisContext() as (exports: object) => void;
  return async () => {
    const exports = {};
    run(exports);
    // 和动态导入一样，启动后先让出一轮事件循环。
    await eventTurn();
    return exports as T;
  };
}

export { applicationAlias, bundleApplication };
