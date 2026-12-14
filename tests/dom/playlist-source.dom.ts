import assert from "node:assert/strict";
import { test } from "node:test";
import { nextDomEventTurn } from "./event-turn.ts";
import { deferred, fixture, importPage, playlist, track } from "./library-modal-fixture.ts";

const FAV_URL = "https://space.bilibili.com/123/favlist?fid=456";
const NETWORK_COMMANDS = new Set([
  "read_public_favorite_page",
  "search_videos",
  "get_music_ranking",
  "get_recommendations",
  "get_video_meta",
  "get_video_pages",
  "get_collection_page",
  "prepare_audio",
  "check_for_update",
]);

function playlistWithSource(id: string, name: string, url = FAV_URL) {
  return {
    ...playlist(id, name, [track(1)]),
    source: { kind: "bili-fav", mediaId: "456", url, importedAt: "1760000000001" },
  };
}

test("playlist detail shows source row only when playlist has source and opens in browser", async () => {
  const h = await fixture();
  let fetchCount = 0;
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (() => { fetchCount += 1; throw Error("unexpected fetch"); }) as typeof fetch;
  try {
    await h.seed([
      playlistWithSource("with-src", "收藏夹歌单"),
      playlist("manual", "手动歌单"),
    ]);
    await nextDomEventTurn();
    h.store.actions.library.choosePlaylist("with-src");
    const row = h.doc.querySelector("#playlist-source");
    assert.ok(row, "有 source 的歌单应显示来源行");
    assert.equal(row.querySelector(".playlist-source-label")?.textContent, "来源：B 站收藏夹");
    const copyBtn = h.doc.querySelector<HTMLButtonElement>("#copy-playlist-source-button");
    const openBtn = h.doc.querySelector<HTMLButtonElement>("#open-playlist-source-button");
    assert.equal(copyBtn?.textContent, "复制链接");
    assert.equal(openBtn?.textContent, "在 B 站打开");

    h.reply(async () => null);
    await h.click(openBtn!);
    assert.deepEqual(h.calls.at(-1), { command: "open_bilibili_favorite", args: { url: FAV_URL } });

    h.store.actions.library.choosePlaylist("manual");
    assert.equal(h.doc.querySelector("#playlist-source"), null, "无 source 的歌单不应显示来源行");
    assert.equal(fetchCount, 0);
    assert.equal(h.calls.some(c => NETWORK_COMMANDS.has(c.command)), false);
  } finally {
    globalThis.fetch = prevFetch;
    h.dispose();
  }
});

test("imported playlist saves sourceUrl and shows source row on detail page", async () => {
  const h = await fixture();
  try {
    await h.seed();
    const openImport = h.doc.querySelector<HTMLButtonElement>("#import-playlist-button")!;
    await h.click(openImport);
    h.raf();
    const [link, name] = [...h.nodes.libraryModalBody.querySelectorAll<HTMLInputElement>("input")];
    link.value = FAV_URL;
    await h.fire(link, "input");
    const read = deferred();
    h.reply(() => read.promise);
    await h.click(h.doc.querySelector<HTMLButtonElement>("#library-modal [data-library-primary]")!);
    read.resolve(importPage);
    await h.microtasks();

    const save = deferred();
    h.reply(async (command, args) => {
      if (command === "create_imported_playlist") {
        // 模拟真实后端：仅当收到 sourceUrl 时才写入 source。
        const sourceUrl = typeof args.sourceUrl === "string" && args.sourceUrl.trim() ? args.sourceUrl.trim() : null;
        return {
          ...playlist("imported", String(args.name), [track(2)]),
          ...(sourceUrl ? { source: { kind: "bili-fav", mediaId: "456", url: sourceUrl, importedAt: "1760000000001" } } : {}),
        };
      }
      return save.promise;
    });
    const confirmBtn = h.doc.querySelector<HTMLButtonElement>("#library-modal [data-library-primary]")!;
    await h.click(confirmBtn);
    await h.microtasks();
    assert.equal(name.value, "公开收藏夹");
    assert.equal(h.calls.at(-1)?.command, "create_imported_playlist");
    assert.equal(h.calls.at(-1)?.args.sourceUrl, FAV_URL);

    h.store.actions.library.choosePlaylist("imported");
    const row = h.doc.querySelector("#playlist-source");
    assert.ok(row, "导入后的歌单详情页应显示来源行");
    assert.equal(row.querySelector(".playlist-source-label")?.textContent, "来源：B 站收藏夹");
  } finally {
    h.dispose();
  }
});

test("copy playlist source shows feedback on success and falls back to selected input when clipboard fails", async () => {
  const h = await fixture();
  let fetchCount = 0;
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (() => { fetchCount += 1; throw Error("unexpected fetch"); }) as typeof fetch;
  try {
    await h.seed([playlistWithSource("with-src", "收藏夹歌单")]);
    await nextDomEventTurn();
    await h.click(h.doc.querySelector<HTMLButtonElement>('[data-view="playlists"]')!);
    h.store.actions.library.choosePlaylist("with-src");

    const copied: string[] = [];
    Object.defineProperty(h.window.navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => { copied.push(text); } },
    });
    const copyBtn = h.doc.querySelector<HTMLButtonElement>("#copy-playlist-source-button")!;
    await h.click(copyBtn);
    await h.microtasks();
    assert.deepEqual(copied, [FAV_URL]);
    assert.equal(h.doc.querySelector("#playlist-source-feedback")?.textContent, "已复制链接");
    assert.equal(h.doc.querySelector("#playlist-source-fallback"), null);

    Object.defineProperty(h.window.navigator, "clipboard", {
      configurable: true,
      value: undefined,
    });
    await h.click(copyBtn);
    await h.microtasks();
    const fallback = h.doc.querySelector<HTMLInputElement>("#playlist-source-fallback");
    assert.ok(fallback, "剪贴板不可用时应显示降级只读输入框");
    assert.equal(fallback.value, FAV_URL);
    assert.equal(h.doc.activeElement, fallback);
    assert.deepEqual([fallback.selectionStart, fallback.selectionEnd], [0, FAV_URL.length]);
    assert.match(h.doc.querySelector("#playlist-source-feedback")?.textContent ?? "", /手动复制/);
    assert.equal(fetchCount, 0);
    assert.equal(h.calls.some(c => NETWORK_COMMANDS.has(c.command)), false);
  } finally {
    globalThis.fetch = prevFetch;
    h.dispose();
  }
});
