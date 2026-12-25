import assert from "node:assert/strict";
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import stylelint, { type RuleBase } from "stylelint";

type ValueNode = { type: string; name?: string; value?: string; unit?: string; children?: Iterable<ValueNode> };
// Reuse the CSS parser pinned by the Stylelint lockfile.
const { parse, walk, lexer } = await import(import.meta.resolve("css-tree")) as {
  parse(value: string, options: { context: "value" }): ValueNode;
  walk(root: ValueNode, enter: (node: ValueNode) => void): void;
  lexer: { matchType(type: string, node: ValueNode): { matched: unknown } };
};
const root = fileURLToPath(new URL("../../", import.meta.url));
const baselineFile = new URL("../../docs/design/stylelint-baseline.json", import.meta.url);
const allowed = new Set(["0", "inherit", "currentcolor", "transparent", "none"]);
const colorFunctions = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|color-contrast|contrast-color|device-cmyk|light-dark)$/i;
const colorProperties = /(?:color$|^(?:background|border|outline|column-rule|text-decoration|text-emphasis|fill|stroke|flood|lighting|stop|box-shadow|text-shadow|filter|backdrop-filter))/;
const motionEasing = /^(?:linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|steps|cubic-bezier)$/i;
const fontSizeWord = /^(?:xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|larger|smaller|math)$/i;
const fontWeightWord = /^(?:normal|bold|bolder|lighter)$/i;
const ruleNames = ["color", "radius", "font-size", "font-weight", "motion-time", "motion-easing", "z-index"] as const;
type RuleName = typeof ruleNames[number];

function isAllowed(node: ValueNode) {
  return (node.type === "Function" && node.name?.toLowerCase() === "var") ||
    (node.type === "Operator" && ["/", ","].includes(node.value ?? "")) ||
    allowed.has((node.name ?? node.value ?? "").toLowerCase()) && ["Identifier", "Number"].includes(node.type);
}

function literalRules(property: string, value: string) {
  const prop = property.toLowerCase().replace(/^-(?:webkit|moz|ms|o)-/, "");
  const tree = parse(value, { context: "value" });
  const parts = [...tree.children!];
  const nodes: ValueNode[] = [];
  walk(tree, node => { if (node !== tree) nodes.push(node); });
  const hits = new Set<RuleName>();
  const hasLiteral = () => parts.some(node => !isAllowed(node));

  if (prop.startsWith("--") || colorProperties.test(prop)) {
    if (nodes.some(node =>
      node.type === "Hash" && /^(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(node.value!) ||
      node.type === "Function" && colorFunctions.test(node.name!) ||
      node.type === "Identifier" && !isAllowed(node) && lexer.matchType("color", node).matched
    )) hits.add("color");
  }
  if (/^border(?:-[a-z]+)*-radius$/.test(prop) && hasLiteral()) hits.add("radius");
  if (prop === "font-size" && hasLiteral()) hits.add("font-size");
  if (prop === "font-weight" && hasLiteral()) hits.add("font-weight");
  if (prop === "font") {
    const fontSize = parts.findIndex(node => ["Dimension", "Percentage"].includes(node.type) ||
      node.type === "Identifier" && fontSizeWord.test(node.name!));
    const weights = fontSize === -1 ? parts : parts.slice(0, fontSize);
    if (fontSize !== -1) hits.add("font-size");
    if (weights.some(node => !isAllowed(node) && (node.type === "Number" ||
      node.type === "Identifier" && fontWeightWord.test(node.name!)))) hits.add("font-weight");
  }
  if (/^(transition|animation)-(duration|delay)$/.test(prop) && hasLiteral()) hits.add("motion-time");
  if (/^(transition|animation)-timing-function$/.test(prop) && hasLiteral()) hits.add("motion-easing");
  if (prop === "transition" || prop === "animation") {
    if (nodes.some(node => node.type === "Dimension" && /^(ms|s)$/i.test(node.unit!))) hits.add("motion-time");
    if (nodes.some(node => (node.type === "Identifier" || node.type === "Function") &&
      motionEasing.test(node.name!))) hits.add("motion-easing");
  }
  if (prop === "z-index" && hasLiteral()) hits.add("z-index");
  return hits;
}

const plugins = ruleNames.map(name => {
  const ruleName = "ds/" + name;
  const messages = stylelint.utils.ruleMessages(ruleName, { expected: "请使用设计令牌代替字面值" });
  const rule: RuleBase = () => (css, result) => {
    css.walkDecls(declaration => {
      if (!literalRules(declaration.prop, declaration.value).has(name)) return;
      stylelint.utils.report({
        ruleName, result, node: declaration,
        message: messages.expected,
      });
    });
  };
  return stylelint.createPlugin(ruleName, Object.assign(rule, { ruleName, messages }));
});

const configuredRules = Object.fromEntries(ruleNames.map(name => ["ds/" + name, true]));
type Counts = Record<string, Record<string, number>>;

// 按钮统一走 DsButton / DsIconButton；导航项、卡片、标签页这类整块可点的结构留在基线里，只减不增。
const bareButtons = (source: string) => source.match(/<button(?=[\s>])|\bh\("button"/g)?.length ?? 0;
export async function readCounts(): Promise<Counts> {
  const { results } = await stylelint.lint({
    cwd: root, files: ["ui/**/*.css", "!ui/styles/tokens.css", "!ui/styles/ds-tokens.css", "!ui/styles/ds-tokens.runtime.css", "!ui/styles/ds-tokens.mobile.css"],
    config: { plugins, rules: configuredRules },
  });
  const counts: Counts = Object.create(null);
  for (const result of results) {
    assert.ok(result.source, "Stylelint result is missing its file path");
    const file = relative(root, result.source).split(sep).join("/");
    for (const warning of result.warnings) {
      assert.ok(Object.hasOwn(configuredRules, warning.rule), file + ": " + warning.text);
      counts[file] ??= Object.create(null);
      counts[file][warning.rule] = (counts[file][warning.rule] ?? 0) + 1;
    }
  }
  for (const path of globSync("ui/**/*.vue", { cwd: root })) {
    const file = path.split(sep).join("/");
    const count = /^ui\/shared\/Ds/.test(file) ? 0 : bareButtons(readFileSync(new URL(file, new URL("../../", import.meta.url)), "utf8"));
    if (count) counts[file] = { "ds/bare-button": count };
  }
  return counts;
}

function compareCounts(baseline: Counts, counts: Counts) {
  const increases: string[] = [];
  const decreases: string[] = [];
  for (const file of new Set([...Object.keys(baseline), ...Object.keys(counts)])) {
    const previous = baseline[file] ?? {};
    const current = counts[file] ?? {};
    for (const rule of new Set([...Object.keys(previous), ...Object.keys(current)])) {
      const before = previous[rule] ?? 0;
      const after = current[rule] ?? 0;
      if (before === after) continue;
      (after > before ? increases : decreases).push(file + " " + rule + " " + before + " → " + after);
    }
  }
  return { increases, decreases };
}

export function serializeCounts(counts: Counts) {
  const sorted = <T>(entries: Record<string, T>) =>
    Object.fromEntries(Object.keys(entries).sort().map(key => [key, entries[key]]));
  return JSON.stringify(sorted(Object.fromEntries(Object.entries(counts)
    .map(([file, rules]) => [file, sorted(rules)]))), null, 2) + "\n";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  assert.ok(args.length === 0 || (args.length === 1 && args[0] === "--update"),
    "用法：npm run lint:css [-- --update]");

  assert.deepEqual([...literalRules("background", "linear-gradient(var(--ds-air), red)")], ["color"]);
  assert.deepEqual([...literalRules("background", "linear-gradient(var(--ds-air), transparent)")], []);
  assert.deepEqual([...literalRules("border-radius", "0 var(--ds-radius-md) / var(--ds-radius-lg)")], []);
  assert.deepEqual([...literalRules("font", "600 13px/20px sans-serif")], ["font-size", "font-weight"]);
  assert.deepEqual([...literalRules("animation", "fade 200ms steps(3)")], ["motion-time", "motion-easing"]);
  assert.equal(bareButtons('<button type="button">a</button><DsButton /><button>b</button>'), 2);
  assert.deepEqual(compareCounts({ sample: { color: 2, radius: 1 } }, { sample: { color: 1, radius: 2 } }),
    { increases: ["sample radius 1 → 2"], decreases: ["sample color 2 → 1"] });

  const baseline = JSON.parse(readFileSync(baselineFile, "utf8")) as Counts;
  const counts = await readCounts();
  const { increases, decreases } = compareCounts(baseline, counts);
  assert.ok(increases.length === 0, "设计规则计数增加（请用令牌和 DsButton / DsIconButton）：\n" + increases.join("\n"));
  if (decreases.length > 0) {
    if (args[0] === "--update") {
      writeFileSync(baselineFile, serializeCounts(counts));
      console.log("已降低设计规则基线：\n" + decreases.join("\n"));
    } else {
      console.log("以下计数已降低，请运行 npm run lint:css -- --update：\n" + decreases.join("\n"));
    }
  }
  console.log("PASS 写死的颜色、字号和裸按钮未增加");
}
