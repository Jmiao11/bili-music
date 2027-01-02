import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";

/** 已加载完的真实首页。应用从页面就绪后启动，不会收到 DOMContentLoaded。jsdom 查 #id 会走遍整棵树，这里改用等价的 getElementById。 */
async function applicationDom() {
  const dom = new JSDOM(fs.readFileSync(path.join(import.meta.dirname, "../../ui/index.html"), "utf8"), { url: "http://127.0.0.1/" });
  const prototype = (dom.window as typeof dom.window & { Document: typeof Document }).Document.prototype;
  const query = prototype.querySelector;
  prototype.querySelector = function(this: Document, selector: string) {
    return /^#[A-Za-z][\w-]*$/.test(selector) ? this.getElementById(selector.slice(1)) : query.call(this, selector);
  } as typeof query;
  if (dom.window.document.readyState !== "complete") await new Promise(resolve => dom.window.addEventListener("load", resolve, { once: true }));
  return dom;
}

export { applicationDom };
