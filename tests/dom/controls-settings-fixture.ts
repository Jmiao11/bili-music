import assert from "node:assert/strict";
import { nextDomEventTurn } from "./event-turn.ts";
import { fixture, responses } from "./tracks-fixture.ts";
import { playbackStructure } from "./playback-ui-fixture.ts";

const aiConfig = { apiFormat: "openai-chat-completions", baseUrl: "https://example.test/v1", model: "test-model", hasKey: true, keyHint: "••••1234" };
const syncConfig: CommandContract.SyncConfigView = {
  url: "", remoteDir: "", username: "", hasPassword: false, configured: false, deviceId: "",
  lastSyncedAt: null, lastResult: "idle", lastError: "", autoSync: true, checkIntervalMinutes: 10,
  status: "unconfigured", hasPendingChanges: false, nextCheckAt: null,
};
// ai.rs:182-191; audio_cache.rs:60-67; appearance.rs:16-23; shortcut_config.rs:31.
async function settingsReply(command: string, args: Record<string, unknown> = {}): Promise<unknown> {
  if (["list_favorites", "list_playlists", "list_unavailable_tracks"].includes(command)) return [];
  if (command === "get_ai_config" || command === "set_ai_config") return aiConfig;
  if (command === "test_ai_connection") return { ok: true, message: "ok" };
  if (["get_sync_config", "get_sync_status", "save_sync_config", "set_sync_auto_settings", "clear_sync_credentials"].includes(command)) return syncConfig;
  if (command === "test_sync_connection") return { ok: true, message: "ok" };
  if (command === "sync_now") return { downloaded: false, uploaded: false, favorites: 0, playlists: 0, history: 0, lastSyncedAt: 1700000000000 };
  if (command === "get_audio_cache_settings") return { enabled: true, maxBytes: 2147483648 };
  if (command === "set_audio_cache_settings") return args;
  if (command === "get_audio_cache_usage") return { bytes: 1048576, items: 2 };
  if (command === "get_stream_source") return "guest";
  if (command === "set_stream_source") return args.source;
  if (command === "get_yt_dlp_availability") return { available: true };
  if (command === "get_account_status") return { status: "guest", profile: null, health: "idle", notice: null, activePlaybackSource: "guest", cookiesFileState: "missing", generation: 0, checkedAt: null };
  if (command === "choose_background_image") return { path: "X:/test/背景.jpg", displayName: "背景.jpg", dataUrl: "data:image/jpeg;base64,/9j/2Q==", width: 2, height: 3 };
  return responses()(command);
}
async function controlsSettingsFixture(options: {privacy?:boolean;displayCounters?:boolean;shortcutReply?:Promise<unknown>;normalizationFailure?:boolean;initialSync?:CommandContract.SyncConfigView;queueCounters?:boolean;desktop?: boolean | "macos"} = {}) {
  const h = await fixture({ playback: true, settingsPrivacy: options.privacy, displayCounters: options.displayCounters, shortcutReply:options.shortcutReply, normalizationFailure:options.normalizationFailure, initialSync:options.initialSync, queueCounters: options.queueCounters, desktop: options.desktop });
  const node = <T extends HTMLElement = HTMLElement>(id: string) => h.doc.getElementById(id) as T;
  h.reply(settingsReply);
  const input = async (id: string, value: string, event = "input") => { node<HTMLInputElement>(id).value = value; await h.fire(node(id), event); };
  const open = async () => { await h.fire(node("open-settings-button"), "click"); h.raf(); await h.microtasks(); };
  return { ...h, node, input, open };
}
type SelectFixture = Pick<Awaited<ReturnType<typeof fixture>>, "doc" | "fire" | "raf" | "advance">;
async function selectKey(h: SelectFixture, target: EventTarget, key: string) {
  await nextDomEventTurn();
  await h.fire(target, "keydown", { key, code: key === " " ? "Space" : key });
  await nextDomEventTurn();
  await h.advance(0);
  h.raf();
  await h.advance(0);
}
async function openSelect(h: SelectFixture, trigger: HTMLButtonElement, key = "Enter") {
  const details = trigger.closest("details");
  if (details && !details.open) await h.fire(details.querySelector("summary")!, "click");
  trigger.focus();
  await selectKey(h, trigger, key);
  const list = h.doc.body.querySelector<HTMLElement>(".ds-listbox[role=listbox]");
  assert.ok(list, "Select opens a listbox in the body");
  return list;
}
async function selectValue(h: SelectFixture, trigger: HTMLButtonElement, value: string) {
  const list = await openSelect(h, trigger);
  const option = [...list.querySelectorAll<HTMLElement>("[role=option]")].find(item => item.dataset.value === value);
  assert.ok(option, "Select has option " + value);
  option.focus();
  await selectKey(h, option, "Enter");
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
}
const controlsStructure = playbackStructure;
export { aiConfig, controlsSettingsFixture, controlsStructure, openSelect, selectKey, selectValue, settingsReply, syncConfig };
