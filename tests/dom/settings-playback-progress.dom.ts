import assert from "node:assert/strict";
import { test } from "node:test";
import { controlsSettingsFixture, openSelect, selectKey, selectValue, settingsReply } from "./controls-settings-fixture.ts";
import { track, deferred } from "./tracks-fixture.ts";
import { nextDomEventTurn } from "./event-turn.ts";

test("settings persist the three modes and only eligible playback uses its stored position", async () => {
  const h = await controlsSettingsFixture();
  try {
    const audio = h.doc.querySelector<HTMLAudioElement>("audio")!;
    Object.defineProperties(audio, {
      currentSrc: { get: () => audio.src },
      duration: { value: 100 },
      readyState: { value: 1 },
      seeking: { value: false },
      seekable: { value: { length: 1, start: () => 0, end: () => 100 } },
      load: { value: () => { audio.currentTime = 0; } },
    });
    const items = [1, 2, 3].map(index => ({ ...track(index), durationSeconds: 100 }));
    h.reply(async (command, args) => {
      if (command === "get_video_pages") return [{ page: 1, cid: 11, part: "P1", durationSeconds: 100 }];
      if (command === "get_playback_progress") return { lastPage: 1, lastCid: 11, pages: [{ page: 1, cid: 11, positionSeconds: 40, durationSeconds: 100, updatedAt: 1 }], updatedAt: 1 };
      if (command === "prepare_audio") return { audioUrl: `http://127.0.0.1/audio/${args.bvId}`, title: "音频", uploader: "作者", thumbnailUrl: "", durationSeconds: 100 };
      return settingsReply(command, args);
    });
    await h.open();
    const select = h.doc.querySelector<HTMLButtonElement>("#playback-progress-mode")!;
    const list = await openSelect(h, select);
    assert.deepEqual([...list.querySelectorAll<HTMLElement>("[role=option]")].map(option => [option.dataset.value, option.textContent]), [
      ["long_or_multipart", "仅长视频和多 P"], ["all", "所有歌曲"], ["off", "关闭"],
    ]);
    await selectKey(h, list, "Escape");
    assert.equal(select.value, "long_or_multipart");
    h.core.playListItem("favorites", items, 0); await h.microtasks();
    assert.equal(audio.currentTime, 0);
    assert.equal(h.calls.some(call => call.command === "get_playback_progress"), false);

    for (const [i, mode, position] of [[1, "all", 40], [2, "off", 0]] as const) {
      await selectValue(h, select, mode);
      assert.equal(h.store.getState().settings.playbackProgressMode, mode);
      assert.equal(h.window.localStorage.getItem("bilibili-music.playback-progress-mode"), mode);
      h.core.playListItem("favorites", items, i); await h.microtasks();
      assert.equal(audio.currentTime, position);
      audio.currentTime = 50;
      await h.fire(audio, "pause");
    }
    assert.deepEqual(h.calls.filter(call => call.command === "get_playback_progress").map(call => call.args.bvid), [items[1].bvid]);
    assert.deepEqual(h.calls.filter(call => call.command === "update_playback_progress").map(call => call.args.change), [
      { kind: "checkpoint", bvid: items[1].bvid, page: { page: 1, cid: 11 }, positionSeconds: 50, durationSeconds: 100 },
    ]);
  } finally { h.dispose(); }
});

test("clearing progress has cancel, failure and success states and restores focus", async () => {
  const h = await controlsSettingsFixture();
  try {
    h.window.confirm = () => { throw Error("Unexpected native confirmation"); };
    await h.open();
    await h.fire(h.doc.querySelector<HTMLButtonElement>("#settings-tab-playback")!, "click");
    const clear = h.doc.querySelector<HTMLButtonElement>("#clear-playback-progress-button")!;
    await h.fire(clear, "click");
    const cancel = h.doc.querySelector<HTMLButtonElement>("#cancel-clear-playback-progress-button")!;
    assert.equal(h.doc.activeElement, cancel);
    await h.fire(cancel, "click");
    assert.equal(h.doc.activeElement, clear);
    assert.equal(h.calls.some(call => call.command === "update_playback_progress"), false);

    for (const success of [false, true]) {
      const gate = deferred();
      h.reply(async command => command === "update_playback_progress" ? gate.promise : settingsReply(command));
      await h.fire(clear, "click");
      const confirm = h.doc.querySelector<HTMLButtonElement>('[aria-labelledby="clear-playback-progress-label"] button')!;
      await h.fire(confirm, "click");
      assert.equal(confirm.disabled, true);
      assert.deepEqual(h.calls.findLast(call => call.command === "update_playback_progress")?.args, { change: { kind: "clear" } });
      if (success) gate.resolve(null);
      else gate.reject(Error("write failure"));
      await h.microtasks();
      assert.equal(h.doc.querySelector("#clear-playback-progress-label"), null);
      assert.equal(h.doc.activeElement, clear);
      assert.equal(h.doc.querySelector("#appearance-status")?.textContent, success ? "已清除全部播放进度。" : "清除播放进度失败，请重试。");
    }
  } finally { h.dispose(); }
});
