import { readFileSync } from "node:fs";

const [, , mode, path] = process.argv;
if (!path || !["release", "test"].includes(mode)) throw Error("用法：node scripts/check-update-source.ts release|test 主程序路径");
const binary = readFileSync(path);
const marker = "update-test";
const found = binary.includes(marker) || binary.includes(Buffer.from(marker, "utf16le"));
if (!binary.length || found !== (mode === "test")) throw Error(`更新源检查失败（${mode}）：${path}`);
