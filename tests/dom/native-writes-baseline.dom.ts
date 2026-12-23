import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkNativeWrites } from "../../scripts/vue/native-writes.ts";
import { fixture } from "./tracks-fixture.ts";

test("native search scroll exception rejects other offsets", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-search-scroll-guard-"));
  try {
    const config = path.join(root, "scripts/typecheck"), search = path.join(root, "ui/features/search");
    fs.mkdirSync(config, { recursive: true }); fs.mkdirSync(search, { recursive: true });
    fs.writeFileSync(path.join(config, "tsconfig.main.json"), JSON.stringify({ compilerOptions: { lib: ["ES2023", "DOM"] }, include: ["../../ui"] }));
    fs.writeFileSync(path.join(search, "search.ts"), 'declare const searchResults: HTMLUListElement; searchResults.scrollTop = 1;');
    assert.throws(() => checkNativeWrites(root), /Native UI write: ui\/features\/search\/search.ts:1: searchResults.scrollTop = 1/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("native focus presentation exception rejects unrelated document attributes", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-focus-guard-"));
  try {
    const config = path.join(root, "scripts/typecheck"), app = path.join(root, "ui/app");
    fs.mkdirSync(config, { recursive: true }); fs.mkdirSync(app, { recursive: true });
    fs.writeFileSync(path.join(config, "tsconfig.main.json"), JSON.stringify({ compilerOptions: { lib: ["ES2023", "DOM"] }, include: ["../../ui"] }));
    fs.writeFileSync(path.join(app, "main.ts"), 'document.documentElement.toggleAttribute("data-other", true);');
    assert.throws(() => checkNativeWrites(root), /Native UI write: ui\/app\/main.ts:1: document.documentElement.toggleAttribute\("data-other", true\)/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("native window visibility exception rejects other root flags", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-window-hidden-guard-"));
  try {
    const config = path.join(root, "scripts/typecheck"), app = path.join(root, "ui/app");
    fs.mkdirSync(config, { recursive: true }); fs.mkdirSync(app, { recursive: true });
    fs.writeFileSync(path.join(config, "tsconfig.main.json"), JSON.stringify({ compilerOptions: { lib: ["ES2023", "DOM"] }, include: ["../../ui"] }));
    fs.writeFileSync(path.join(app, "window-controls.ts"), 'document.documentElement.dataset.windowOther = "true";');
    assert.throws(() => checkNativeWrites(root), /Native UI write:.*dataset\.windowOther = "true"/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("accent token writes on the document root do not allow writes on Vue hosts", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-accent-guard-"));
  try {
    const config = path.join(root, "scripts/typecheck"), settings = path.join(root, "ui/features/settings");
    fs.mkdirSync(config, { recursive: true }); fs.mkdirSync(settings, { recursive: true });
    fs.writeFileSync(path.join(config, "tsconfig.main.json"), JSON.stringify({ compilerOptions: { lib: ["ES2023", "DOM"] }, include: ["../../ui"] }));
    fs.writeFileSync(path.join(settings, "settings-view.ts"), 'declare const dom: { host: HTMLElement }; declare const accent: string; dom.host.style.setProperty("--ds-accent", accent);');
    assert.throws(() => checkNativeWrites(root), /Native UI write:.*dom\.host\.style\.setProperty/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("native artwork decode exception rejects another image source write", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-artwork-guard-"));
  try {
    const config = path.join(root, "scripts/typecheck"), settings = path.join(root, "ui/features/settings");
    fs.mkdirSync(config, { recursive: true }); fs.mkdirSync(settings, { recursive: true });
    fs.writeFileSync(path.join(config, "tsconfig.main.json"), JSON.stringify({ compilerOptions: { lib: ["ES2023", "DOM"] }, include: ["../../ui"] }));
    fs.writeFileSync(path.join(settings, "dynamic-background.ts"), 'declare const generatedArtwork: HTMLImageElement; generatedArtwork.src = "other";');
    assert.throws(() => checkNativeWrites(root), /Native UI write:.*generatedArtwork.src = "other"/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("native writes baseline: appearance and purge status preserve last actual writer", async t => {
  const h = await fixture({ playback:true }); t.after(h.dispose);
  const status = h.doc.getElementById("appearance-status")!;
  h.store.actions.settings.setNotice("外观一"); assert.equal(status.textContent,"外观一");
  h.reply(async command => { if(command === "list_unavailable_tracks") throw "合成失败一"; return null; });
  await h.store.actions.library.showPurge(); assert.equal(status.textContent,"读取失效曲目失败：合成失败一");
  h.store.actions.settings.setNotice("外观二"); assert.equal(status.textContent,"外观二");
  h.reply(async command => { if(command === "list_unavailable_tracks") throw "合成失败二"; return null; });
  await h.store.actions.library.showPurge(); assert.equal(status.textContent,"读取失效曲目失败：合成失败二");
  h.store.actions.settings.setSlider("blur",13,false);
  assert.equal(status.textContent,"读取失效曲目失败：合成失败二");
  h.store.actions.settings.setNotice(""); assert.equal(status.textContent,"");
});


test("native writes baseline: unchanged appearance text does not overwrite a later purge write", async t => {
  const h=await fixture({playback:true});t.after(h.dispose);
  const status=h.doc.getElementById("appearance-status")!;
  h.store.actions.settings.setNotice("外观");
  h.reply(async command=>{if(command === "list_unavailable_tracks")throw "合成失败";return null;});
  await h.store.actions.library.showPurge();
  assert.equal(status.textContent,"读取失效曲目失败：合成失败");
  h.store.actions.settings.setNotice("外观");
  assert.equal(status.textContent,"读取失效曲目失败：合成失败");
});

test("dynamic background component paints both layers and preserves pause without rebuilding nodes", async t => {
  const h=await fixture({playback:true,nativeWrites:true});t.after(h.dispose);
  Object.defineProperty(h.doc,"hidden",{configurable:true,value:false});
  const backdrop=h.doc.querySelector(".dynamic-background")!,layers=[...backdrop.children];
  h.doc.documentElement.dataset.theme="dynamic";await h.microtasks();
  assert.equal(backdrop.classList.contains("is-paused"),false);
  assert.equal(layers.filter(layer=>layer.classList.contains("is-visible")).length,1);
  const visible=layers.find(layer=>layer.classList.contains("is-visible")) as HTMLElement;
  assert.equal(visible.style.getPropertyValue("--dynamic-color-1"),"rgb(24, 24, 24)");
  h.doc.documentElement.dataset.theme="dark";await h.microtasks();
  assert.equal(backdrop.classList.contains("is-paused"),true);
  assert.deepEqual([...backdrop.children],layers);
});

test("interactive theme stages publish the root and four image regions in one DOM batch", async t => {
  const h = await fixture({ playback:true, nativeWrites:true }); t.after(h.dispose);
  const root = h.doc.documentElement;
  Object.defineProperty(h.doc, "hidden", { configurable:true, value:false });
  const images: HTMLImageElement[] = [];
  const ownImage = Object.getOwnPropertyDescriptor(globalThis, "Image");
  const jsdomImage = h.window.Image;
  let imageDecoded = () => {};
  let ink = [240, 240, 240];
  let sampleCover = () => {};
  function stubImage() {
    const image = new jsdomImage();
    Object.defineProperties(image, { naturalWidth:{value:96}, naturalHeight:{value:96} });
    image.decode = () => image.src === "data:image/png;base64,AA==" ? Promise.resolve() : new Promise(resolve => { imageDecoded = resolve; });
    images.push(image);
    return image;
  }
  Object.defineProperty(h.window, "Image", { value:stubImage });
  Object.defineProperty(globalThis, "Image", { configurable:true, value:stubImage });
  t.after(() => ownImage ? Object.defineProperty(globalThis, "Image", ownImage) : Reflect.deleteProperty(globalThis, "Image"));
  Object.defineProperty(h.window, "requestIdleCallback", { value:(callback: () => void) => { sampleCover = callback; return 1; } });
  Object.defineProperty(h.window, "cancelIdleCallback", { value:() => { sampleCover = () => {}; } });
  Object.defineProperty(h.window.HTMLCanvasElement.prototype, "getContext", { value:() => ({
    fillRect(){}, drawImage(){}, putImageData(){},
    createImageData(width: number, height: number) { return { data: new Uint8ClampedArray(width * height * 4), width, height }; },
    getImageData(_x: number, _y: number, width: number, height: number) {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let i=0;i<data.length;i+=4) data.set([...ink,255],i);
      return { data, width, height };
    },
  }) });

  Object.defineProperty(h.window.HTMLCanvasElement.prototype, "toDataURL", { value: () => "data:image/png;base64,AA==" });
  h.store.actions.settings.applyImage({ path:"X:/fixture.jpg", dataUrl:"data:image/jpeg;base64,/9j/2Q==", width:96, height:96 });
  await h.fire(h.doc.getElementById("open-settings-button")!, "click");
  h.raf(); await h.microtasks();
  const regions = ["#sidebar", ".main-panel", "#result", ".window-titlebar"].map(s => h.doc.querySelector<HTMLElement>(s)!);
  const choose = (value: string) => h.fire(h.doc.querySelector('[data-theme-option="' + value + '"]')!, "click");
  let frame = 0;
  const batches: { frame:number; theme:string|undefined; scheme:string|undefined; regions:(string|undefined)[]; fields:string[] }[] = [];
  const observer = new h.window.MutationObserver(records => {
    const fields = records.flatMap(record => record.attributeName && (record.target === root || regions.includes(record.target as HTMLElement)) ? [record.attributeName] : []);
    if (fields.length) batches.push({ frame, theme:root.dataset.theme, scheme:root.dataset.imageScheme,
      regions:regions.map(region => region.dataset.imageRegionScheme), fields });
  });
  observer.observe(root,{attributes:true,subtree:true,attributeFilter:["data-theme","data-image-scheme","data-image-region-scheme"]});
  t.after(() => observer.disconnect());
  const advanceFrame = async () => { h.raf(++frame); await h.microtasks(); };
  function assertBatch(theme: string, scheme: string, regional: string | undefined) {
    assert.equal(batches.length, 1);
    assert.deepEqual(batches[0], { frame, theme, scheme, regions:Array(4).fill(regional), fields:batches[0].fields });
    assert.equal(batches[0].fields.filter(field => field === "data-theme").length, 1);
    assert.equal(batches[0].fields.filter(field => field === "data-image-scheme").length, theme === "image" ? 1 : 0);
    assert.equal(batches[0].fields.filter(field => field === "data-image-region-scheme").length, theme === "dark" ? 0 : 4);
    assert.ok(root.classList.contains("theme-switching"));
    batches.length = 0;
  }

  await choose("image");
  await advanceFrame();
  assert.equal(root.dataset.theme,"dark");
  assert.deepEqual(batches,[]);
  imageDecoded(); await h.microtasks();
  assertBatch("image","light","light");
  await advanceFrame();
  assert.ok(root.classList.contains("theme-switching"));
  await advanceFrame();
  assert.ok(!root.classList.contains("theme-switching"));
  assert.deepEqual(batches,[]);

  h.window.dispatchEvent(new h.window.CustomEvent("bilibili-music-trackchange", { detail: { hasCurrent:true, thumbnailUrl:"http://127.0.0.1/cover" } }));
  await choose("dynamic"); await advanceFrame();
  assert.equal(root.dataset.theme,"image");
  assert.deepEqual(batches,[]);
  ink = [230, 36, 68];
  const cover = images.at(-1)!;
  const onload = cover.onload?.(new h.window.Event("load"));
  imageDecoded();
  await onload;
  sampleCover(); await h.microtasks();
  assertBatch("dynamic","light",undefined);
  const dynamicLayer = h.doc.querySelector<HTMLElement>("#app > .dynamic-background > .is-visible")!;
  assert.notEqual(dynamicLayer.style.getPropertyValue("--dynamic-color-1"), "rgb(24, 24, 24)");
  assert.match(dynamicLayer.style.getPropertyValue("--dynamic-artwork"), /data:image\/png/);
  await advanceFrame(); await advanceFrame();
  assert.deepEqual(batches,[]);

  await choose("dark");
  assertBatch("dark","light",undefined);
  await advanceFrame(); await advanceFrame();
  assert.deepEqual(batches,[]);

  await choose("image");
  const finishOldDecode = imageDecoded;
  await choose("light");
  finishOldDecode();
  await advanceFrame(); await advanceFrame();
  assert.equal(root.dataset.theme,"light");
  assert.ok(batches.every(batch => batch.theme === "light"));
});

test("the settings backdrop clips in the panel's local box under an identity transform", async t => {
  const h = await fixture({ playback:true, nativeWrites:true }); t.after(h.dispose);
  const panel = h.doc.querySelector<HTMLElement>("#library-modal > .settings-panel")!;
  panel.style.transform = "matrix(1, 0, 0, 1, 0, 0)";
  panel.getBoundingClientRect = () => new h.window.DOMRect(270, 76, 640, 608);
  h.store.actions.library.openModal("generic", "背景裁剪测试", "");
  h.raf(); await h.microtasks();
  await h.fire(h.doc.querySelector('[data-theme-option="image"]')!, "click");
  const backdrop = panel.querySelector<HTMLElement>(":scope > .floating-backdrop")!;
  assert.ok(backdrop);
  assert.equal(panel.style.getPropertyValue("--floating-visibility"),"visible");
  const css = fs.readFileSync(new URL("../../ui/styles.css",import.meta.url),"utf8");
  const rule = css.match(/^\.floating-backdrop \{[^}]+\}/m)?.[0];
  const parent = css.match(/^#app \.settings-panel:has\(> \.floating-backdrop\) \{[^}]+\}/m)?.[0];
  assert.ok(rule);
  assert.ok(parent);
  const stylesheet = h.doc.createElement("style");
  stylesheet.textContent = parent + "\n" + rule;
  h.doc.head.append(stylesheet);
  const style = h.window.getComputedStyle(backdrop);
  assert.equal(h.window.getComputedStyle(panel).position,"relative");
  assert.equal(h.window.getComputedStyle(panel).transform,"matrix(1, 0, 0, 1, 0, 0)");
  assert.equal(style.position,"absolute");
  assert.equal(style.inset,"0");
  assert.equal(style.clipPath,"inset(0 round 7px)");
  assert.equal(panel.style.getPropertyValue("--floating-clip"),"");
});

test("the root theme transition exception rejects the same class on an application node", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-theme-guard-"));
  try {
    const config = path.join(root, "scripts/typecheck"), settings = path.join(root, "ui/features/settings");
    fs.mkdirSync(config, { recursive:true }); fs.mkdirSync(settings, { recursive:true });
    fs.writeFileSync(path.join(config, "tsconfig.main.json"), JSON.stringify({ compilerOptions:{lib:["ES2023","DOM"]}, include:["../../ui"] }));
    fs.writeFileSync(path.join(settings, "appearance.ts"), 'document.querySelector("#app")!.classList.add("theme-switching");');
    assert.throws(() => checkNativeWrites(root), /Native UI write: .*appearance\.ts:1: document\.querySelector/);
  } finally {
    fs.rmSync(root, { recursive:true, force:true });
  }
});
