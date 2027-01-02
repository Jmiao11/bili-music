import path from "node:path";
import { spawn } from "node:child_process";

const root = path.resolve(import.meta.dirname, "../..");
const vue = "node_modules/vue-tsc/bin/vue-tsc.js";
const projects = [
  ["主窗", vue, "scripts/typecheck/tsconfig.main.json"],
  ["迷你窗", vue, "scripts/typecheck/tsconfig.mini.json"],
  ["脚本和测试", "node_modules/typescript/bin/tsc", "scripts/typecheck/tsconfig.node.json"],
  ["SFC 夹具", vue, "tests/fixtures/vue/tsconfig.json"],
];
// 几个项目互不依赖，同时检查。输出各自攒齐再打印，不会混在一起。
await Promise.all(projects.map(([name, compiler, config]) => new Promise<void>((resolve, reject) => {
  const child = spawn(process.execPath, [compiler, "-p", config, "--pretty", "false"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  const output: Buffer[] = [];
  child.stdout.on("data", chunk => output.push(chunk));
  child.stderr.on("data", chunk => output.push(chunk));
  child.on("error", reject);
  child.on("close", code => {
    console.log(`${code === 0 ? "通过" : "失败"}：${name}\n${Buffer.concat(output).toString("utf8")}`.trimEnd());
    if (code !== 0) process.exitCode = 1;
    resolve();
  });
})));
