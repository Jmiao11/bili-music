import fs from "node:fs";
import { JSDOM } from "jsdom";
import { bundleApplication } from "./application-bundle.ts";

async function renderApplicationHtml(): Promise<string> {
  const load = await bundleApplication({ entry: 'import "./app/root-mount.ts";' });
  const dom = new JSDOM(fs.readFileSync(new URL("../../ui/index.html", import.meta.url), "utf8"), { url: "http://localhost/" });
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  try {
    for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, localStorage: dom.window.localStorage, DocumentFragment: dom.window.document.createDocumentFragment().constructor, getComputedStyle: dom.window.getComputedStyle.bind(dom.window), HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, SVGElement: dom.window.SVGElement, Node: dom.window.Node, __VUE__: undefined })) {
      descriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    }
    Object.defineProperty(dom.window, "__TAURI__", { value: { core: { invoke: () => new Promise(() => {}) } } });
    await load();
    return "<!doctype html>\n" + dom.window.document.documentElement.outerHTML.replace(/ (checked|selected|disabled|hidden|data-[\w-]+)=""/g, " $1");
  } finally {
    dom.window.close();
    for (const [name, descriptor] of descriptors) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name); }
  }
}

export { renderApplicationHtml };
