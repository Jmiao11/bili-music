import {checkNativeWrites} from "./native-writes.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { compileTemplate, parse } from "vue/compiler-sfc";

const productSfc = (file: string) => /^ui\/shared\/Ds[A-Z][^/]*\.vue$/.test(file) || /^ui\/(?:app|mini|features\/[^/]+)\/(?:components\/)?[^/]+\.vue$/.test(file);
const fixture = "tests/fixtures/vue/ToolchainSmoke.vue";
const vueImports: Record<string, string[]> = {
  "ui/shared/DsImagePreview.vue": ["vue"],
  "ui/shared/DsSelect.vue": ["vue"],
  "ui/shared/DsButton.vue": ["vue"],
  "ui/app/components/Icon.vue": ["vue"],
  "ui/app/components/MobileNavBar.vue": ["vue"],
  "ui/shared/DsIconButton.vue": ["vue"],
  "ui/shared/DsSwitch.vue": ["vue"],
  "ui/shared/DsSlider.vue": ["vue"],
  "ui/shared/DsTextField.vue": ["vue"],
  "ui/shared/DsDialog.vue": ["vue"],
  "ui/shared/DsEmpty.vue": ["vue"],
  "ui/shared/DsMenu.vue": ["vue"],
  "ui/features/playback/components/PlaybackBar.vue": ["vue"],
  "ui/features/playback/components/QueueDrawer.vue": ["vue"],
  "ui/features/playback/components/QueueDrawerRow.vue": ["vue"],
  "ui/app/track-columns.ts": ["vue"],
  "ui/features/immersive/components/ImmersivePlayer.vue": ["vue"],
  "ui/features/video/components/VideoLayer.vue": ["vue"],
  "ui/features/danmaku/components/DanmakuPage.vue": ["vue"],
  "ui/features/danmaku/components/DanmakuVideo.vue": ["vue"],
  "ui/features/video/components/VideoStage.vue": ["vue"],
  "ui/features/immersive/components/StageOverlay.vue": ["vue"],
  "ui/features/immersive/components/LyricsDisplay.vue": ["vue"],
  "ui/features/immersive/components/LyricsMatchPanel.vue": ["vue"],
  "ui/features/immersive/components/LyricsEmpty.vue": ["vue"],
  "ui/features/immersive/components/LyricWords.vue": ["vue"],
  "ui/features/home/components/HomeDiscovery.vue": ["vue"],
  "ui/features/home/components/HomeShelf.vue": ["vue"],
  "ui/features/pages/components/PagesList.vue": ["vue"],
  "ui/features/library/components/BiliFavoritesPage.vue": ["vue"],
  "ui/features/home/components/HomeSpotlight.vue": ["vue"],
  "ui/features/home/components/HomeAiBanner.vue": ["vue"],
  "ui/features/playback/components/CoverStrip.vue": ["vue"],
  "ui/features/home/components/HomeHint.vue":["vue"],
  "ui/features/search/components/SearchForm.vue":["vue"],
  "ui/mini/root-mount.ts": ["vue"],
  "ui/features/settings/components/SettingsPanel.vue": ["vue"],
  "ui/features/settings/components/SettingsAppearanceSection.vue": ["vue"],
  "ui/features/settings/components/SettingsAiSection.vue": ["vue"],
  "ui/features/settings/components/SettingsSyncSection.vue": ["vue"],
  "ui/features/settings/components/SettingsAboutSection.vue": ["vue"],
  "ui/features/tracks/components/ListHost.vue": ["vue"],
  "ui/app/components/Sidebar.vue": ["vue"],
  "ui/app/components/AppShell.vue": ["vue"],
  "ui/features/interactions/CommentItem.vue": ["vue"],
  "ui/features/interactions/CommentPanel.vue": ["vue"],
  "ui/features/interactions/InteractionDialog.vue": ["vue"],
  "ui/features/playback/components/PlaybackFrozenDialog.vue": ["vue"],
  "ui/app/components/CloseDialog.vue": ["vue"],
  "ui/features/home/components/IntroDialog.vue": ["vue"],
  "ui/features/home/components/ReleaseRecord.vue": ["vue"],
  "ui/features/home/components/UpdateDialog.vue": ["vue"],
  "ui/features/tracks/components/TrackContextMenu.vue": ["vue"],
  "ui/features/account/components/AccountDialog.vue": ["vue"],
  "ui/features/account/components/MobileMe.vue": ["vue"],
  "ui/features/library/components/MobileLibrary.vue": ["vue"],
  "ui/features/search/components/HeaderSearchPopover.vue": ["vue"],
  "ui/shared/sheet.ts": ["vue"],
  "ui/features/tracks/row-swipe.ts": ["vue"],
  "ui/app/root-mount.ts": ["vue"],
  "ui/features/library/components/CoverImage.vue": ["vue"],
  "ui/features/library/components/PlaylistList.vue": ["vue"],
  "ui/features/library/components/PlaylistCard.vue": ["vue"],
  "ui/features/library/components/LibraryCover.vue": ["vue"],
  "ui/features/library/components/StackedCover.vue": ["vue"],
  "ui/features/tracks/components/TrackList.vue": ["vue"],
  "ui/features/tracks/components/TrackTable.vue": ["vue"],
  "ui/features/tracks/components/TrackRow.vue": ["vue"],
  "ui/features/library/components/LibraryModalBody.vue": ["vue"],
  "scripts/vue/check.ts": ["vue/compiler-sfc"],
  "tests/dom/vue-smoke.dom.ts": ["vue"],
  "tests/dom/pages-runtime.ts": ["vue"],
};
const playlistForbidden = ["focus", "queueSource", "queueSearchVersion", "getApplicationStore", "useAppState"];
const sfcAdditionalForbidden: Record<string, string[]> = { "ui/features/library/components/PlaylistList.vue": playlistForbidden, "ui/features/library/components/PlaylistCard.vue": playlistForbidden, "ui/features/tracks/components/TrackList.vue": ["focus", "queueSource", "queueSearchVersion", "getApplicationStore", "useAppState"], "ui/features/tracks/components/TrackRow.vue": ["focus", "queueSource", "queueSearchVersion", "getApplicationStore", "useAppState"], "ui/features/library/components/LibraryModalBody.vue": ["focus"] };
function inspect(source: string, file: string, visit: (node: ts.Node) => void) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  function walk(node: ts.Node) { visit(node); ts.forEachChild(node, walk); }
  walk(tree);
}

function checkImports(source: string, file: string) {
  inspect(source, file, node => {
    let specifier: string | undefined;
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) specifier = node.moduleSpecifier.text;
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const argument = node.arguments[0];
      if (argument && ts.isStringLiteral(argument)) specifier = argument.text;
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) specifier = node.argument.literal.text;
    if (!specifier) return;
    if (specifier === "vue" || specifier.startsWith("vue/")) assert.ok(vueImports[file]?.includes(specifier), `Unregistered Vue import: ${file} -> ${specifier}`);
    if (specifier.endsWith(".vue")) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
      const product = file.startsWith("ui/") && productSfc(target);
      // The smoke test uses Vite's entry API; only infrastructure can import this exact fixture.
      const testFixture = file === "tests/dom/vue-smoke.dom.ts" && target === fixture;
      assert.ok(product || testFixture, `Unregistered SFC import: ${file} -> ${target}`);
      assert.ok(ts.isImportDeclaration(node) && node.importClause?.name, `SFC import must be a default import: ${file}`);
    }
  });
}

function checkSfc(source: string, file: string) {
  const forbidden = ["window", "__TAURI__", "invoke", "actions", ...(sfcAdditionalForbidden[file] ?? [])];
  const { descriptor, errors } = parse(source, { filename: file });
  assert.equal(errors.length, 0, `${file}: invalid SFC`);
  assert.equal(descriptor.script?.src, undefined, `${file}: external script forbidden`);
  assert.equal(descriptor.scriptSetup?.src, undefined, `${file}: external script forbidden`);
  const sources = [descriptor.script?.content, descriptor.scriptSetup?.content].filter((source): source is string => source !== undefined);
  if (descriptor.template) {
    const template = compileTemplate({ source: descriptor.template.content, filename: file, id: file });
    assert.equal(template.errors.length, 0, `${file}: invalid template`);
    sources.push(template.code);
  }
  for (const source of sources) inspect(source, file, node => {
    if (ts.isIdentifier(node)) assert.ok(!forbidden.includes(node.text), `${file}: forbidden component access: ${node.text}`);
    if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)) assert.ok(!forbidden.includes(node.argumentExpression.text), `${file}: forbidden component access`);
  });
  for (const script of [descriptor.script, descriptor.scriptSetup]) if (script) checkImports(script.content, file);
}

function checkRepository(root: string) {
  function visit(directory: string) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      const file = path.relative(root, absolute).replace(/\\/g, "/");
      if (entry.isDirectory()) {
        if (!["node_modules", "dist", "target", ".git"].includes(entry.name)) visit(absolute);
      } else if (file.endsWith(".vue")) {
        assert.ok(productSfc(file) || file === fixture, `Unregistered SFC file: ${file}`);
        checkSfc(fs.readFileSync(absolute, "utf8"), file);
      } else if (file.endsWith(".ts")) checkImports(fs.readFileSync(absolute, "utf8"), file);
    }
  }
  visit(root);
}

// Guard self-checks run after installation; no third-party dependency enters node --test.
assert.throws(() => checkImports('import { ref } from "vue";', "ui/app.ts"), /Unregistered Vue import/);
assert.throws(() => checkImports('import X from "../tests/fixtures/vue/ToolchainSmoke.vue";', "ui/app.ts"), /Unregistered SFC import/);
assert.doesNotThrow(() => checkImports('import X from "./app/components/X.vue";', "ui/app.ts"));
for (const expression of ["window.location", "window.__TAURI__", "invoke('x')", "actions.update()", "globalThis['window']"]) {
  assert.throws(() => checkSfc(`<script setup lang="ts">${expression};</script><template><button /></template>`, fixture), /forbidden component access/);
  assert.throws(() => checkSfc(`<template><button>{{ ${expression} }}</button></template>`, fixture), /forbidden component access/);
}
assert.throws(() => checkSfc('<script setup lang="ts">element.focus();</script><template><button /></template>', "ui/features/library/components/LibraryModalBody.vue"), /forbidden component access/);
for (const file of ["ui/features/library/components/PlaylistList.vue", "ui/features/tracks/components/TrackList.vue", "ui/features/tracks/components/TrackRow.vue"]) for (const expression of ["element.focus()", "queueSource", "queueSearchVersion", "getApplicationStore()", "useAppState()", "actions.update()"]) {
  assert.throws(() => checkSfc(`<script setup lang="ts">${expression};</script>`, file), /forbidden component access/);
}
checkRepository(path.resolve(import.meta.dirname, "../.."));
checkNativeWrites(path.resolve(import.meta.dirname,"../.."));
console.log("PASS Vue import and SFC content guards");
