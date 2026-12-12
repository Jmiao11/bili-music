import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

type Theme = "dark" | "light" | "dynamic";
type TokenValue = string | Record<Theme, string>;
type Token = { name: string; value: TokenValue; usage: string };
type TypeStyle = {
  name: string; fontSize: string; lineHeight: string; fontWeight: number; usage: string;
};

const sharedFamilies = ["spacing", "radius", "size", "material", "zIndex", "duration", "easing"] as const;
type Design = Record<typeof sharedFamilies[number] | "color" | "shadow", { tokens: Token[] }> & {
  type: { families: { sans: string }; groups: { family: "sans"; styles: TypeStyle[] }[] };
};

const jsonFile = new URL("../../docs/design/system/tokens.json", import.meta.url);
const cssFile = new URL("../../ui/styles/ds-tokens.css", import.meta.url);
const runtimeFile = new URL("../../ui/styles/ds-tokens.runtime.css", import.meta.url);

export function renderDesignTokens(design: Design) {
  const color = design.color.tokens;
  const themed = [...color, ...design.shadow.tokens];
  const font = { name: "font-sans", value: design.type.families.sans, usage: "系统无衬线字体栈（见 README）。" };
  const weights = [...new Set(design.type.groups.flatMap(group => group.styles.map(style => style.fontWeight)))]
    .map(weight => ({ name: "weight-" + weight, value: String(weight), usage: "字体字重。" }));
  const scope = (selector: string, theme: Theme, tokens: Token[], overrides: Record<string, string> = {}) =>
    selector + " {\n" + tokens.map(({ name, value, usage }) =>
      "  /* " + usage + " */\n  --ds-" + name + ": " +
      (overrides[name] ?? (typeof value === "string" ? value : value[theme])) + ";"
    ).join("\n") + "\n}";

  return [
    "/* 由 docs/design/system/tokens.json 生成，勿手改 */",
    scope(":root", "dark", [...themed, ...sharedFamilies.flatMap(family => design[family].tokens), font, ...weights]),
    scope(':root[data-theme="light"]', "light", themed),
    scope(':root[data-theme="dynamic"]', "dynamic", themed),
    scope([
      ':root[data-theme="image"]',
      ':root[data-theme="image"][data-image-scheme="dark"]',
      ':root[data-theme="image"] [data-image-region-scheme="dark"]',
      ':root[data-theme="image"] .mini-shell[data-image-scheme="dark"]',
    ].join(",\n"), "dynamic", themed),
    scope([
      ':root[data-theme="image"][data-image-scheme="light"]',
      ':root[data-theme="image"] [data-image-region-scheme="light"]',
      ':root[data-theme="image"] .mini-shell[data-image-scheme="light"]',
    ].join(",\n"), "light", themed, { paper: "rgba(255,255,255,0.62)", raised: "rgba(250,250,251,0.72)" }),
    ...design.type.groups.flatMap(({ family, styles }) => styles.map(style => [
      "/* " + style.usage + " */",
      ".ds-" + style.name + " {",
      "  font-size: " + style.fontSize + ";",
      "  line-height: " + style.lineHeight + ";",
      "  font-weight: " + style.fontWeight + ";",
      "  font-family: var(--ds-font-" + family + ");",
      "}",
    ].join("\n"))),
  ].join("\n\n") + "\n";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  assert.ok(args.length === 0 || (args.length === 1 && args[0] === "--check"),
    "用法：node scripts/design/generate-ds-tokens.ts [--check]");
  const css = renderDesignTokens(JSON.parse(readFileSync(jsonFile, "utf8")) as Design);
  const runtime = css.replace(/^[ \t]*\/\*.*\*\/[ \t]*\n/gm, "").trimStart();
  const outputs = [[cssFile, css], [runtimeFile, runtime]] as const;
  for (const [file, content] of outputs) {
    if (args[0] === "--check") {
      assert.ok(readFileSync(file).equals(Buffer.from(content)),
        file.pathname.split("/").at(-1) + " 已过期，请运行 node scripts/design/generate-ds-tokens.ts");
    } else {
      writeFileSync(file, content);
    }
  }
  if (args[0] === "--check") console.log("PASS 两个令牌样式表与生成内容逐字节一致");
}
