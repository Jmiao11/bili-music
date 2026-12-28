import { controlsSettingsFixture } from "./controls-settings-fixture.ts";
import { fileURLToPath } from "node:url";
import { renderApplicationHtml } from "../../scripts/vue/shell-html.ts";
const mountedApplicationHtml = await renderApplicationHtml(fileURLToPath(new URL("../..", import.meta.url)));
import { attachSettingsVm } from "../helpers/settings-vm.ts";
import { sourceSlice } from "../helpers/source-slice.ts";
import assert from "node:assert/strict";
import { readFileSync } from "../helpers/module-syntax.ts";
import path from "node:path";
import { test } from "node:test";
import vm from "node:vm";

const source = readFileSync(path.join(import.meta.dirname, "../../ui/features/settings/appearance.ts"), "utf8");
const code = sourceSlice(source, "ui/features/settings/appearance.ts", "const THEME_KEY", "const VOLUME_KEY")
  + sourceSlice(source, "ui/features/settings/appearance.ts", "function readAccentColor(", "function resetBackground(");
const key = "bilibili-music.accent-color";
const colors: Record<string, { dark: number[]; light: number[] }> = {
  pink: { dark: [242, 139, 174], light: [127, 70, 89] },
  orange: { dark: [240, 163, 94], light: [126, 83, 45] },
  green: { dark: [94, 211, 168], light: [45, 110, 86] },
  cyan: { dark: [48, 194, 216], light: [20, 100, 113] },
  blue: { dark: [112, 179, 247], light: [55, 92, 130] },
  purple: { dark: [165, 148, 255], light: [84, 75, 134] },
};

function setup(stored = new Map<string, unknown>(), faults: { read?: boolean; write?: boolean } = {}) {
  const writes: [string, unknown][] = [];
  const root: { dataset: { theme: string }; style: Record<string, unknown> } = { dataset: { theme: "dynamic" }, style: {
    "--dynamic-color-1": "rgb(28, 32, 40)",
    setProperty(this: Record<string, unknown>, name: string, value: unknown) { this[name] = value; },
    removeProperty(this: Record<string, unknown>, name: string) { delete this[name]; },
  } };
  const options: (EventTarget & { value: string; checked: boolean; nextElementSibling: { style: Record<string, string> } })[] = Object.keys(colors).map((value) => Object.assign(new EventTarget(), {
    value, checked: false, nextElementSibling: { style: {} },
  }));
  const app = vm.createContext({
    MutationObserver: class { observe() {} },
    root, accentColorOptions: options, themeOptions: [], imageOnlyGroups: [],
    glassBlurSlider: {}, glassBlurValue: {},
    backgroundDimSlider: {}, backgroundDimValue: {},
    localStorage: {
      getItem(name: string) { if (faults.read) throw Error("Unavailable"); return stored.get(name) ?? null; },
      setItem(name: string, value: unknown) {
        if (faults.write) throw Error("Unavailable");
        writes.push([name, value]);
        stored.set(name, value);
      },
    },
  });
  attachSettingsVm(app);
  vm.runInContext(code, app);
  app.initializeAccentColor();
  return { app, root, options, stored, writes };
}

function expectColor(state: ReturnType<typeof setup>, color: string) {
  assert.deepEqual(["r", "g", "b"].map((channel) => Number(state.root.style[`--accent-${channel}`])), colors[color][["light", "dynamic"].includes(state.root.dataset.theme) ? "light" : "dark"]);
  assert.deepEqual(state.options.filter((option) => option.checked).map((option) => option.value), [color]);
}

test("missing legacy preference restores exact default pink without writing storage", () => {
  const state = setup(new Map([["bilibili-music.theme", "dynamic"]]));
  expectColor(state, "pink");
  assert.equal(state.app.readAccentColor(), "pink");
  assert.deepEqual(state.writes, []);
  assert.equal(state.root.dataset.theme, "dynamic");
  assert.equal(state.stored.has(key), false);
});

test("all six saved presets restore channels, selection and swatches without rewriting storage", () => {
  for (const color of Object.keys(colors)) {
    const state = setup(new Map([[key, color]]));
    expectColor(state, color);
    assert.equal(state.app.readAccentColor(), color);
    assert.deepEqual(state.writes, []);
    for (const option of state.options) {
      assert.equal(option.nextElementSibling.style.backgroundColor, "#" + colors[option.value].dark.map(channel => channel.toString(16).padStart(2, "0")).join(""));
    }
  }
});

test("unknown, malformed and inherited property names in storage fall back to pink", () => {
  for (const value of [null, "", "unknown", "BLUE", " blue ", "#fb7299", "null", "42", "{}", "[1,2,3]", "__proto__", "constructor", "toString"]) {
    const state = setup(new Map([[key, value]]));
    expectColor(state, "pink");
    assert.equal(state.app.readAccentColor(), "pink");
    assert.deepEqual(state.writes, []);
  }
});

test("non-string values fall back without coercion or throwing", () => {
  const state = setup();
  for (const value of [undefined, null, 0, true, [], {}, Symbol("blue"), { toString() { throw Error("Do not coerce"); } }]) {
    state.app.applyAccentColor(value, false);
    expectColor(state, "pink");
  }
  assert.deepEqual(state.writes, []);
});

test("storage read errors safely restore pink", () => {
  const state = setup(new Map(), { read: true });
  expectColor(state, "pink");
  assert.equal(state.app.readAccentColor(), "pink");
  assert.deepEqual(state.writes, []);
});

test("radio changes persist only the color key and survive restart, including a return to pink", () => {
  const state = setup(new Map([["bilibili-music.theme", "image"], ["bilibili-music.background-path", "saved.png"]]));
  for (const color of ["blue", "purple", "green", "orange", "cyan", "pink"]) {
    const option = state.options.find((option) => option.value === color);
    if (option === undefined) throw new Error(`Missing color option: ${color}`);
    option.dispatchEvent(new Event("change"));
    expectColor(state, color);
    assert.equal(state.stored.get(key), color);
    expectColor(setup(state.stored), color);
  }
  assert.ok(state.writes.every(([name]) => name === key));
  assert.equal(state.stored.get("bilibili-music.theme"), "image");
  assert.equal(state.stored.get("bilibili-music.background-path"), "saved.png");
});

test("storage write errors preserve the session choice without throwing", () => {
  const state = setup(new Map(), { write: true });
  const option = state.options.find((option) => option.value === "cyan");
  if (option === undefined) throw new Error("Missing cyan option");
  option.dispatchEvent(new Event("change"));
  expectColor(state, "cyan");
  assert.equal(state.stored.has(key), false);
});

test("all 24 color and theme combinations remain independent of each other and dynamic colors", () => {
  const state = setup();
  for (const color of Object.keys(colors)) {
    for (const theme of ["dark", "light", "image", "dynamic"]) {
      state.app.applyTheme(theme);
      const before = { ...state.root.style };
      state.app.applyAccentColor(color);
      assert.equal(state.root.dataset.theme, theme);
      assert.equal(state.stored.get("bilibili-music.theme"), theme);
      for (const [name, value] of Object.entries(before)) {
        if (!["--ds-accent", "--ds-ink", "--ds-ink-light", "--accent-r", "--accent-g", "--accent-b"].includes(name)) assert.equal(state.root.style[name], value);
      }
      state.app.applyTheme(theme);
      expectColor(state, color);
      assert.equal(state.stored.get(key), color);
      assert.equal(state.root.style["--dynamic-color-1"], "rgb(28, 32, 40)");
    }
  }
});

test("picker uses six named native radios in the existing disclosure before AI settings", () => {
  const html = mountedApplicationHtml;
  const settingsMatch = html.match(/<section id="accent-color-settings" class="settings-group">([\s\S]*?)<\/section>/);
  if (settingsMatch === null) throw new Error("Accent settings block is missing");
  // Normalize equivalent DOM form-attribute order for the unchanged source-era assertions.
  const block = settingsMatch[1].replace(/( data-accent-color(?: checked)?)( value="[^"]+")/g, "$2$1");
  const values = [...block.matchAll(/type="radio" name="accent-color" value="([^"]+)" data-accent-color/g)].map((match) => match[1]);
  assert.deepEqual(values, Object.keys(colors));
  assert.equal((block.match(/ checked/g) || []).length, 1);
  assert.ok(block.includes('value="pink" data-accent-color checked'));
  assert.match(block, /class="ds-swatches settings-swatches" role="radiogroup" aria-label="主题色"/);
  for (const name of ["粉", "蓝", "紫", "绿", "橙", "青"]) assert.ok(block.includes(`<span>${name}</span>`));
  assert.ok(html.indexOf('id="accent-color-settings"') < html.indexOf('id="settings-panel-ai"'));
  assert.match(source, /^initializeAccentColor\(\);$/m);
});

test("real settings project six presets and the matching ink to the root in all themes", async t => {
  const h = await controlsSettingsFixture();
  t.after(h.dispose);
  await h.open();
  const root = h.doc.documentElement;
  const radios = [...h.doc.querySelectorAll<HTMLInputElement>("#accent-color-settings input")];
  assert.deepEqual(radios.map(radio => radio.value), ["pink", "orange", "green", "cyan", "blue", "purple"]);
  const hex = (channels: number[]) => "#" + channels.map(channel => channel.toString(16).padStart(2, "0")).join("");
  for (const radio of radios) {
    await h.fire(radio, "click");
    const palette = colors[radio.value];
    for (const [theme, scheme] of [["dark", ""], ["light", ""], ["dynamic", ""], ["image", "dark"], ["image", "light"]]) {
      h.store.actions.settings.setTheme(theme, false);
      if (theme === "image") {
        root.dataset.imageScheme = scheme;
        await h.microtasks();
      }
      // 动态主题是浅底：兼容通道用浅色值，--ds-ink 由令牌按强调色压暗。
      const channels = palette[["light", "dynamic"].includes(theme) || scheme === "light" ? "light" : "dark"];
      assert.equal(root.style.getPropertyValue("--ds-accent"), hex(palette.dark), radio.value + "/" + theme);
      assert.equal(root.style.getPropertyValue("--ds-ink-light"), hex(palette.light));
      assert.equal(root.style.getPropertyValue("--ds-ink"), theme === "light" || scheme === "light" ? hex(channels) : "", radio.value + "/" + theme + "/" + scheme);
      assert.deepEqual(["r", "g", "b"].map(channel => Number(root.style.getPropertyValue("--accent-" + channel))), channels);
    }
  }
});
