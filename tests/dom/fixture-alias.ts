import path from "node:path";

// DOM 副本只复制 ui/，依赖和两处品牌素材仍从项目读取。
function fixtureAlias(project: string) {
  return {
    viewerjs: path.join(project, "node_modules/viewerjs/dist/viewer.esm.js"),
    "reka-ui": path.join(project, "node_modules/reka-ui/dist/index.js"),
    vue: path.join(project, "node_modules/vue/dist/vue.runtime.esm-bundler.js"),
    "../../../../design": path.join(project, "design"),
    "../../../../src-tauri/gen/android": path.join(project, "src-tauri/gen/android"),
  };
}

export { fixtureAlias };
