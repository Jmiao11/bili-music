import { getApplicationStore } from "../features/home/home.ts";
import { takePreparedCaptions, identityCandidates, lyricsOptions, requestLyrics, setMiniLyricsOn, songHint } from "../features/immersive/lyrics.ts";
import { resolveEffectiveMatchInfo } from "../features/immersive/lyric-timeline.ts";
import { createLyricsRetries, lyricsExpired, displayLyrics, adoptByCaptions, comparisonLines, automaticSubtitle, captionOrigin, choiceId, lyricsSourceKey, subtitleLines, subtitleRestricted } from "../features/immersive/subtitles.ts";
import { MINI_LYRICS_KEY } from "./view-model.ts";

type MiniLyrics = TauriAppEventMap["mini-player-lyrics"];
type Choice = CommandContract.SubtitleChoice;
/** 字幕请求受限后，换账号之前不再自动请求。 */
let restrictedGeneration: number | null = null;

function readStored(storage: Pick<Storage, "getItem">, key: string): string {
  try { return storage.getItem(key) ?? ""; } catch { return ""; }
}

/**
 * 给小窗找当前这首的歌词，规则和沉浸页一样：手动选的来源 → 已确认的歌词 → 人工字幕 → AI 字幕。
 * 歌词和字幕同时找，先到先用 emit 送出；用字幕核对候选、后台补查都在显示之后做。没有时间轴的不显示。
 * 返回最后用的那份。
 */
async function findMiniLyrics({ invoke, storage, readStore, bvid, cid, valid: alive, emit, retries = createLyricsRetries(globalThis), onBlocked }: {
  invoke: CommandInvoke; storage: Pick<Storage, "getItem">; readStore: typeof getApplicationStore; bvid: string; cid: number; valid(): boolean; emit(lyrics: MiniLyrics): void; retries?: ReturnType<typeof createLyricsRetries>; onBlocked?(): void;
}): Promise<MiniLyrics> {
  const preference = () => readStored(storage, lyricsSourceKey(bvid, cid));
  const saved = preference();
  const state = readStore().getState(), { account } = state, { duration, title, part } = lyricsOptions(state, bvid, cid, false);
  const valid = () => {
    const now = readStore().getState().account;
    return alive() && account.generation === now.generation && account.epoch === now.epoch && preference() === saved;
  };
  let manualFailed = false, blocked = false, more = false, songId = "", candidates: CommandContract.Candidate[] = [], captions: CommandContract.SubtitleCue[] = [], choices: Choice[] | null = null;

  let timed: Omit<CommandContract.AlignmentTarget, "language" | "ai"> | undefined, reference: Choice | undefined;
  const automatic = () => valid() && !blocked && restrictedGeneration !== account.generation && !saved;

  async function music(further = false): Promise<MiniLyrics> {
    const outcome = await requestLyrics(invoke, readStore().getState(), bvid, cid, {
      retries, more: further, valid: () => valid() && restrictedGeneration !== account.generation,
    }).catch(error => {
      if (subtitleRestricted(error)) blocked = true;
      return null;
    });
    blocked ||= outcome?.status === "blocked";
    if (blocked && valid()) onBlocked?.();
    more = outcome?.more === true;
    candidates = identityCandidates(outcome);
    const lines = outcome?.lyrics?.lines ?? [], info = resolveEffectiveMatchInfo(outcome);
    if (outcome?.status !== "bound" && outcome?.status !== "auto" || info.identity.state === "pending" || !lines.length) return null;
    songId = outcome.song_id;
    timed = info.userCalibrated || info.originalTiming || info.evidence.includes("manualBinding") ? undefined :
      { bvid, cid, songId, duration, source: info.source ?? "unknown", versionScale: info.timeScale, lyrics: lines };
    return { lines: displayLyrics(lines.map(({ time, text }) => ({ time, text }))), timeScale: info.timeScale ?? 1, offsetMs: outcome.offset_ms, ai: false };
  }

  async function subtitle(manual = false): Promise<MiniLyrics> {
    const usable = () => {
      const now = readStore().getState().account;
      return valid() && !blocked && !now.loggingOut && now.health !== "restricted" && restrictedGeneration !== now.generation;
    };
    function failed(error: unknown) {
      const restricted = subtitleRestricted(error);
      if (restricted) restrictedGeneration = account.generation;
      if (manual) manualFailed = true;
      return manual || restricted || lyricsExpired(error);
    }
    const scope = { bvid, cid, generation: account.generation, loggedIn: account.status === "authenticated" };
    if (!usable()) return null;
    const prepared = takePreparedCaptions(scope);
    try {
      choices ??= (await retries.get("list", () => invoke("list_subtitles", scope), usable, prepared?.list)).choices;
    } catch (error) {
      if (usable()) failed(error);
      choices = [];
      return null;
    }
    const hint = songHint(part || title);
    while (usable()) {
      const choice: Choice | undefined = manual ? choices.find(row => choiceId(row) === saved) : automaticSubtitle(choices, hint);
      if (!choice) return null;
      let cues: CommandContract.SubtitleCue[];
      try {
        const id = choiceId(choice);
        cues = await retries.get(id, () => subtitleLines(invoke, scope, choice), usable, prepared?.lines.get(id));
      } catch (error) {
        if (!usable() || failed(error)) return null;
        choices = choices.filter(row => row !== choice);
        continue;
      }
      if (!usable()) return null;
      reference = choice;
      captions = cues;
      const origin = captionOrigin(cues, duration);
      // 两句之间空得久就留一个空行，让小窗回到歌名。
      const lines = cues.flatMap(({ time, end, text }, index) => [{ time: time - origin, text },
        ...(end > time && (cues[index + 1]?.time ?? Infinity) - end > 3 ? [{ time: end - origin, text: "" }] : [])]);
      return { lines: displayLyrics(lines, choice, manual), timeScale: 1, offsetMs: 0, ai: choice.ai };
    }
    return null;
  }

  const chosen = /^(human|ai):/.test(saved) ? await subtitle(true) : null;
  if (chosen) emit(chosen);
  if (chosen || !valid() || manualFailed && restrictedGeneration === account.generation) return chosen;

  let settled = false;
  const captioning = manualFailed ? Promise.resolve(null) : subtitle();
  // 用户指定要正式歌词时，字幕不抢先显示。
  if (saved !== "music") void captioning.then(found => { if (found && !settled && valid()) emit(found); });
  let lyrics = await music();
  settled = true;
  if (!valid()) return null;
  async function useCaptions() {
    const found = await captioning;
    if (!valid()) return;
    lyrics = found;
    emit(lyrics);
    if (!lyrics || !candidates.length || !automatic()) return;
    const verified = await adoptByCaptions({ invoke, bvid, cid, duration, candidates, captions, valid: automatic,
      onError(error) { if (valid() && subtitleRestricted(error)) restrictedGeneration = account.generation; } });
    if (!verified || !automatic()) return;
    const adopted = await music();
    if (adopted && automatic()) emit(lyrics = adopted);
  }

  if (lyrics) emit(lyrics);
  else await useCaptions();
  if (more && valid() && restrictedGeneration !== account.generation) {
    const known = songId, better = await music(true);
    if (!valid()) return null;
    if (better && songId !== known) emit(lyrics = better);
    else if (candidates.length) {
      timed = undefined;
      await useCaptions();
    }
  }
  if (lyrics && timed && state.settings.lyrics.autoAlign && automatic()) {
    const found = await captioning;
    if (found && reference && automatic()) {
      const target = { ...timed, language: reference.language, ai: reference.ai, lyrics: comparisonLines(timed.lyrics) };
      const result = await invoke("align_lyrics", { generation: account.generation, loggedIn: account.status === "authenticated",
        target, captions: comparisonLines(captions), force: false }).catch(error => { console.warn("小窗歌词校准失败：", error); return null; });
      if (result && automatic()) {
        if (result.timingConflict) emit(lyrics = found);
        else if (!result.reason) emit(lyrics = { ...lyrics, timeScale: timed.versionScale * result.scale, offsetMs: result.biasMs });
      }
    }
  }
  await captioning;
  return lyrics;
}

/** 小窗打开期间跟着当前歌曲送歌词；开关关掉时不匹配。返回停止函数。 */
function startMiniLyrics({ invoke, window, send, readStore = getApplicationStore, find = findMiniLyrics }: {
  invoke: CommandInvoke; window: Window; send(payload: MiniLyrics): void; readStore?: typeof getApplicationStore; find?: typeof findMiniLyrics;
}): { setEnabled(enabled: boolean): void; stop(): void } {
  const storage = { getItem: (key: string) => window.localStorage.getItem(key) };
  let version = 0, enabled = false, shown = false, lyricTrack = { bvid: "", cid: 0 };
  let retries = createLyricsRetries(globalThis);
  async function load(): Promise<void> {
    const mine = ++version, { bvid, cid } = lyricTrack;
    if (shown) { shown = false; send(null); }
    if (!enabled || !bvid || cid <= 0) return;
    const valid = () => mine === version;
    let ready = false, blocked = false;
    setMiniLyricsOn(() => ready && !blocked && restrictedGeneration !== readStore().getState().account.generation);
    try {
      await find({ invoke, storage, readStore, bvid, cid, valid, retries, onBlocked() { blocked = true; }, emit(lyrics) {
        if (!valid() || !lyrics && !shown) return;
        shown = Boolean(lyrics);
        send(lyrics);
      } });
      ready = true;
    } catch (error) { console.warn("mini lyrics failed:", error); }
  }
  const changed = ({ detail }: WindowEventMap["bili-track-changed"]) => {
    const bvid = detail?.bvid ?? "", cid = Number(detail?.cid) || 0;
    if (bvid === lyricTrack.bvid && cid === lyricTrack.cid) return;
    lyricTrack = { bvid, cid };
    retries.cancel();
    retries = createLyricsRetries(globalThis);
    void load();
  };
  function setEnabled(next: boolean): void {
    if (next === enabled) return;
    enabled = next;
    retries.cancel();
    setMiniLyricsOn(next ? () => false : undefined);
    void load();
  }
  const { playbackDisplay, playbackSession, playbackQueue } = readStore().getState();
  lyricTrack = { bvid: playbackDisplay.currentTrack.bvid, cid: playbackSession.currentPages[playbackQueue.currentPageIndex]?.cid ?? 0 };
  window.addEventListener("bili-track-changed", changed);
  setEnabled(readStored(storage, MINI_LYRICS_KEY) !== "false");
  return { setEnabled, stop() { version++; retries.cancel(); setMiniLyricsOn(); window.removeEventListener("bili-track-changed", changed); } };
}

export { findMiniLyrics, startMiniLyrics };
