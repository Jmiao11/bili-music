import assert from "node:assert/strict";
import { test } from "node:test";
import { controlsSettingsFixture } from "./controls-settings-fixture.ts";

test("playback settings no longer offer per-video progress or clearing", async () => {
  const h = await controlsSettingsFixture();
  try {
    await h.open();
    assert.ok(h.doc.querySelector("#audio-quality-select"));
    assert.equal(h.doc.querySelector("#playback-progress-mode, #clear-playback-progress-button"), null);
  } finally { h.dispose(); }
});
