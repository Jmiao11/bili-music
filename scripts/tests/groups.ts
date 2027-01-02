import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { maskCommentsAndStrings } from "../../tests/helpers/js-source.ts";

function sourceImports(source: string) {
  const code = maskCommentsAndStrings(source);
  return [...source.matchAll(/\b(?:import|export)\s*(?:(?:[^;]*?\bfrom\s*)?["']([^"']+)["']|\(\s*["']([^"']+)["'])/g)]
    .filter(match => /^(?:import|export)\b/.test(code.slice(match.index)))
    .map(match => match[1] || match[2]);
}

function testGroups(root: string) {
  const before: string[] = [], after: string[] = [];
  function visit(directory: string) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      const file = path.relative(root, absolute).replace(/\\/g, "/");
      if (entry.isDirectory()) {
        if (!["node_modules", "dist", "target", ".git"].includes(entry.name)) visit(absolute);
      } else if (/\.(?:test|spec|dom)\.ts$/.test(file)) {
        // DOM 测试用 .dom.ts 结尾，避开安装依赖之前的 node --test。
        if (/^tests\/dom\/[^/]+\.dom\.ts$/.test(file)) after.push(file);
        else {
          assert.ok(/^tests\/(?!dom\/).+\.test\.ts$/.test(file), `Ungrouped test: ${file}`);
          before.push(file);
        }
      }
    }
  }
  visit(root);
  const visited = new Set<string>();
  function checkImports(file: string) {
    if (visited.has(file)) return;
    visited.add(file);
    for (const specifier of sourceImports(fs.readFileSync(file, "utf8"))) {
      assert.ok(specifier.startsWith("node:") || specifier.startsWith("."), `Before-install third-party import: ${path.relative(root, file)} -> ${specifier}`);
      if (specifier.startsWith(".")) {
        const target = path.resolve(path.dirname(file), specifier);
        if (target.endsWith(".ts")) checkImports(target);
      }
    }
  }
  for (const file of before) checkImports(path.join(root, file));
  return { before: before.sort(), after: after.sort() };
}

export { sourceImports, testGroups };
