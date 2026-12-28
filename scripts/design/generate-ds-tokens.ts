import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

type Theme = "dark" | "light" | "dynamic" | "image";
type TokenValue = string | Record<Theme, string>;
type Token = { name: string; value: TokenValue; usage: string; fallback?: string; /** 手机上换成的值。 */ mobile?: string };
type TypeStyle = {
  name: string; fontSize: string; lineHeight: string; fontWeight: number; usage: string;
  mobile?: { fontSize: string; lineHeight: string };
};

const sharedFamilies = ["spacing", "radius", "size", "material", "zIndex", "duration", "easing"] as const;
type Design = Record<typeof sharedFamilies[number] | "shadow", { tokens: Token[] }> & {
  color: {
    tokens: Token[];
    presets: Record<string, { label: string; token: string; lightInk?: string }>;
    imageLightOverrides: Record<string, string>;
  };
  type: { families: { sans: string }; groups: { family: "sans"; styles: TypeStyle[] }[] };
};

const jsonFile = new URL("../../docs/design/system/tokens.json", import.meta.url);
const cssFile = new URL("../../ui/styles/ds-tokens.css", import.meta.url);
const runtimeFile = new URL("../../ui/styles/ds-tokens.runtime.css", import.meta.url);
const mobileFile = new URL("../../ui/styles/ds-tokens.mobile.css", import.meta.url);
const settingsFile = new URL("../../ui/features/settings/settings-state.ts", import.meta.url);

function renderAccentPresets({ color }: Design, newline: string) {
  const tokens = new Map(color.tokens.map(({ name, value }) => [name, value]));
  const ink = tokens.get("ink");
  assert.ok(ink && typeof ink === "object", "缺少默认强调色的主题 ink");
  const rows = Object.entries(color.presets).map(([key, preset]) => {
    const accent = tokens.get(preset.token);
    assert.equal(typeof accent, "string", "无效强调色令牌：" + preset.token);
    const lightInk = key === "pink" ? ink.light : preset.lightInk;
    assert.ok(lightInk, "缺少浅色主题强调色：" + key);
    if (key === "pink") {
      assert.equal(accent, tokens.get("accent"), "默认强调色与 pink 预设不同");
    }
    return `  ${key}: { label: ${JSON.stringify(preset.label)}, accent: ${JSON.stringify(accent)}, ink: ${JSON.stringify(lightInk)} },`;
  });
  return ["const ACCENT_COLORS = {", ...rows, "};"].join(newline);
}

export function renderDesignTokens(design: Design) {
  const color = design.color.tokens;
  const themed = [...color, ...design.shadow.tokens];
  const font = { name: "font-sans", value: design.type.families.sans, usage: "系统无衬线字体栈（见 README）。" };
  const weights = [...new Set(design.type.groups.flatMap(group => group.styles.map(style => style.fontWeight)))]
    .map(weight => ({ name: "weight-" + weight, value: String(weight), usage: "字体字重。" }));
  const fontSizes = design.type.groups.flatMap(group => group.styles.map(({ name, fontSize, usage }) => ({ name: "font-" + name, value: fontSize, usage })));
  const scope = (selector: string, theme: Theme, tokens: Token[], overrides: Record<string, string> = {}) =>
    selector + " {\n" + tokens.map(({ name, value, usage }) =>
      "  /* " + usage + " */\n  --ds-" + name + ": " +
      (overrides[name] ?? (typeof value === "string" ? value : value[theme])) + ";"
    ).join("\n") + "\n}";

  return [
    "/* 由 docs/design/system/tokens.json 生成，勿手改 */",
    scope(":root", "dark", [...themed, ...sharedFamilies.flatMap(family => design[family].tokens), font, ...fontSizes, ...weights]),
    scope(':root[data-theme="light"]', "light", themed),
    scope(':root[data-theme="dynamic"]', "dynamic", themed),
    scope([
      ':root[data-theme="image"]',
      ':root[data-theme="image"][data-image-scheme="dark"]',
      ':root[data-theme="image"] [data-image-region-scheme="dark"]',
      ':root[data-theme="image"] .mini-shell[data-image-scheme="dark"]',
    ].join(",\n"), "image", themed),
    scope([
      ':root[data-theme="image"][data-image-scheme="light"]',
      ':root[data-theme="image"] [data-image-region-scheme="light"]',
      ':root[data-theme="image"] .mini-shell[data-image-scheme="light"]',
    ].join(",\n"), "light", themed, design.color.imageLightOverrides),
    "/* 不支持 linear() 弹簧的 WebView 用普通缓出 */\n@supports not (transition-timing-function: linear(0, 1)) {\n  :root {\n" +
      design.easing.tokens.flatMap(({ name, fallback }) => fallback ? ["    --ds-" + name + ": " + fallback + ";\n"] : []).join("") + "  }\n}",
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

/** 手机的字号和尺寸。主窗按宽度加载，迷你窗不用。 */
export function renderMobileTokens(design: Design) {
  const sizes = sharedFamilies.flatMap(family => design[family].tokens).flatMap(({ name, mobile }) => mobile ? [[name, mobile] as const] : []);
  const styles = design.type.groups.flatMap(group => group.styles).flatMap(({ name, mobile }) => mobile ? [[name, mobile] as const] : []);
  return [
    "/* 由 docs/design/system/tokens.json 生成，勿手改 */",
    ":root {\n" + [...sizes, ...styles.map(([name, { fontSize }]) => ["font-" + name, fontSize] as const)].map(([name, value]) => "  --ds-" + name + ": " + value + ";").join("\n") + "\n}",
    ...styles.map(([name, { fontSize, lineHeight }]) => ".ds-" + name + " { font-size: " + fontSize + "; line-height: " + lineHeight + "; }"),
  ].join("\n") + "\n";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  assert.ok(args.length === 0 || (args.length === 1 && args[0] === "--check"),
    "用法：node scripts/design/generate-ds-tokens.ts [--check]");
  const design = JSON.parse(readFileSync(jsonFile, "utf8")) as Design;
  const css = renderDesignTokens(design);
  const runtime = css.replace(/^[ \t]*\/\*.*\*\/[ \t]*\n/gm, "").trimStart();
  const settings = readFileSync(settingsFile, "utf8");
  const newline = settings.includes("\r\n") ? "\r\n" : "\n";
  const presetBlock = /^const ACCENT_COLORS = \{\r?\n[\s\S]*?^\};$/m;
  assert.match(settings, presetBlock, "设置模块缺少 ACCENT_COLORS 定义");
  const outputs = [
    [cssFile, css],
    [runtimeFile, runtime],
    [mobileFile, renderMobileTokens(design)],
    [settingsFile, settings.replace(presetBlock, () => renderAccentPresets(design, newline))],
  ] as const;
  for (const [file, content] of outputs) {
    if (args[0] === "--check") {
      assert.ok(readFileSync(file).equals(Buffer.from(content)),
        file.pathname.split("/").at(-1) + " 已过期，请运行 node scripts/design/generate-ds-tokens.ts");
    } else if (file !== settingsFile || content !== settings) {
      writeFileSync(file, content);
    }
  }
  if (args[0] === "--check") console.log("PASS 令牌样式表和设置强调色与源数据一致");
}
