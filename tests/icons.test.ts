import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { iconGlyph, icons } from "../ui/shared/icons.ts";

const root = path.resolve(import.meta.dirname, "..");
const files = (fs.readdirSync(path.join(root, "ui"), { recursive: true }) as string[]).map(file => "ui/" + file.replaceAll("\\", "/")).filter(file => /\.(?:vue|ts|css|html)$/.test(file));
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");

const rawGraphics = (source: string) => source.match(/<(?:svg|path|polygon|polyline)\b|\bh\(\s*["'](?:svg|path)["']|createElementNS|image\/svg\+xml/g)?.length ?? 0;
/** 样式里改了图标内部画法，或绕开 --icon-size 直接给图标定大小的规则。 */
function iconOverrides(css: string): string[] {
  const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{};]+)\{([^{}]*)\}/g)];
  return rules.filter(([, selector, body]) => /(?:^|[;\s])(?:fill|stroke(?:-[a-z]+)?)\s*:/.test(body)
    || selector.trim() !== ".ui-icon" && /(?:^|[\s>+~(,])(?:svg|\S*\.ui-icon)[^\s>+~]*\s*(?:,|$)/.test(selector) && /(?:^|[;\s])(?:width|height)\s*:/.test(body)).map(([rule]) => rule.trim());
}

test("图形只写在 icons.ts", () => {
  // 账号二维码是扫码数据画出来的，不是图标。
  const allowed: Record<string, number> = { "ui/shared/icons.ts": Infinity, "ui/app/components/Icon.vue": 2, "ui/features/account/components/AccountDialog.vue": 2 };
  assert.deepEqual(files.filter(file => rawGraphics(read(file)) > (allowed[file] ?? 0)), [], "请把图形加进 ui/shared/icons.ts，再用 <Icon name>");
  for (const sample of ['<svg viewBox="0 0 24 24">', 'h("svg", {})', "h('path')", 'url("data:image/svg+xml,…")']) assert.equal(rawGraphics(sample), 1, sample);
});

test("样式表不引用本地图片：打包时按原样输出，图片不会进安装包", () => {
  const local = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "").match(/url\(\s*["']?(?!data:|#)[^)]*\)/g) ?? [];
  assert.deepEqual(files.filter(file => file.endsWith(".css")).flatMap(file => local(read(file)).map(rule => `${file}: ${rule}`)), []);
  assert.equal(local('.a { background: url("../b.webp") }').length, 1);
});

test("样式不改图标的线条和填充，大小只走 --icon-size", () => {
  assert.deepEqual(files.filter(file => file.endsWith(".css")).flatMap(file => iconOverrides(read(file)).map(rule => `${file}: ${rule}`)), []);
  for (const sample of [".a .is-active svg { fill: currentColor; }", ".a { stroke-width: 2; }", ".a > svg { width: 20px; }", ".a svg:last-of-type, .b { height: 1em; }"]) assert.equal(iconOverrides(sample).length, 1, sample);
  for (const sample of [".a { --fill: red; --icon-size: 20px; }", ".a svg { color: red; }", ".a svg + b { width: 1px; }"]) assert.equal(iconOverrides(sample).length, 0, sample);
});

test("选中换成选中的图形，没有的保持原样；没有用不到的图标", () => {
  assert.equal(iconGlyph("play", true), icons.play.on);
  assert.equal(iconGlyph("play"), icons.play.off);
  assert.equal(iconGlyph("shuffle", true), iconGlyph("shuffle"));
  const source = files.filter(file => /\.(?:vue|ts)$/.test(file) && file !== "ui/shared/icons.ts").map(read).join("\n");
  assert.deepEqual(Object.keys(icons).filter(name => !new RegExp(`["']${name}["']`).test(source)), []);
});
