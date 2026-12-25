import type { createLyricsDisplayActions, LyricsDisplaySnapshot } from "./lyrics-display-state.ts";

type Choice = CommandContract.SubtitleChoice;
type Line = CommandContract.LyricLine;
/** 上次手动选的字幕语言。 */
const subtitlePreferenceKey = "bilibili-music.subtitle-language";
/** 某个视频（分 P）手动选的歌词来源：music、human:语言 或 ai:语言。 */
const lyricsSourceKey = (bvid: string, cid: number | string) => `bilibili-music.lyrics-source:${bvid}:${cid}`;

function choiceId(choice: Choice) {
  return (choice.ai ? "ai:" : "human:") + choice.language;
}

function languageKey(language: string) {
  const key = language.toLowerCase().replace(/^ai-/, "").split(/[-_]/)[0];
  const aliases: Record<string, string> = { cn: "zh", cmn: "zh", chi: "zh", zho: "zh", jp: "ja", jpn: "ja", kor: "ko", eng: "en" };
  return aliases[key] ?? key;
}

/** 有些短视频的字幕从一小时开始记，换算回来。 */
function captionOrigin(cues: readonly { time: number }[], duration: number): number {
  return duration > 0 && duration < 3600 && cues[0].time >= 3600 && cues[cues.length - 1].time <= 3600 + duration ? 3600 : 0;
}

/** 没有把握的歌词时自动用哪条字幕：先人工，后 AI；同一类里先用选过的语言，再用中文。 */
function automaticSubtitle(choices: readonly Choice[], preferred: string, allowAi: boolean): Choice | undefined {
  for (const ai of allowAi ? [false, true] : [false]) {
    const own = choices.filter(choice => choice.ai === ai);
    const choice = own.find(choice => choiceId(choice) === preferred)
      ?? own.find(choice => languageKey(choice.language) === languageKey(preferred.replace(/^(human|ai):/, "") || "zh"))
      ?? own.find(choice => languageKey(choice.language) === "zh") ?? own[0];
    if (choice) return choice;
  }
}

type Candidate = CommandContract.Candidate;
const checks: { key: string; result: Promise<boolean> }[] = [];
/**
 * 用字幕核对没把握的候选，对得上就由后端记成自动匹配，返回是否采用。
 * 只取候选歌词（和预览同一个接口），最多三条，出错或受限就停。沉浸页和小窗同时要时只核对一次。
 */
function adoptByCaptions({ invoke, bvid, cid, duration, candidates, captions, valid }: {
  invoke: CommandInvoke; bvid: string; cid: number; duration: number; candidates: readonly Candidate[]; captions: readonly { time: number; text: string }[]; valid(): boolean;
}): Promise<boolean> {
  const rows = candidates.filter((row, index) => row.song_id && candidates.findIndex(other => other.song_id === row.song_id) === index).slice(0, 3);
  if (!rows.length || captions.length < 3) return Promise.resolve(false);
  const key = [bvid, cid, ...rows.map(row => row.song_id)].join(":");
  const running = checks.find(check => check.key === key);
  if (running) return running.result;
  const plain = <T extends { text: string }>(line: T) => ({ ...line, text: line.text.normalize("NFKC") });
  const origin = captionOrigin(captions, duration);
  const cues = captions.map(({ time, text }) => plain({ time: time - origin, text }));
  const result = (async () => {
    for (const candidate of rows) {
      if (!valid()) return false;
      const { lines } = await invoke("get_lyrics_by_id", { songId: candidate.song_id });
      if (!valid()) return false;
      if (lines.length < 3) continue;
      const lyrics = lines.map(({ time, text, translation }) => ({ time, text: text.normalize("NFKC"), translation: translation?.normalize("NFKC") }));
      if (await invoke("verify_lyrics_candidate", { bvid, cid, candidate, lyrics, captions: cues, duration })) return true;
    }
    return false;
  })().catch(error => { console.warn("字幕核对歌词失败：", error); return false; })
    .finally(() => { checks.splice(checks.findIndex(check => check.key === key), 1); });
  checks.push({ key, result });
  return result;
}

function preferredScript(lines: Line[]) {
  const text = lines.map(l => l.text).join("");
  if (/[ぁ-ヿ]/u.test(text)) return "ja";
  if (/\p{Script=Hangul}/u.test(text)) return "ko";
  if (/\p{Script=Han}/u.test(text)) return "zh";
  if (/\p{Script=Cyrillic}/u.test(text)) return "ru";
  return "en";
}

const failures: Record<string, string> = {
  insufficient: "可用的匹配句或覆盖范围不足", ambiguous: "存在多个可信时间轴", inconsistent: "不同段落的偏移不一致",
  range: "漂移倍率超出范围", drift: "存在漂移，证据不足以缩放", nonlinear: "各段误差未同时改善，可能存在剪辑或变速",
};

type MusicState = Readonly<{
  /** 正式歌词已经有结论。 */ ready: boolean; songId: string; source: string; versionScale: number; lines: Line[]; hasMusic: boolean;
  /** 没把握的候选；有字幕时用来核对。 */ candidates: readonly Candidate[]; /** 纯音乐不自动用 AI 字幕。 */ allowAi: boolean;
}>;

function createSubtitleSession(options: {
  invoke: CommandInvoke; display: ReturnType<typeof createLyricsDisplayActions>; scope: CommandContract.SubtitleScope;
  duration: number; /** 正式歌词目前的情况；字幕和它同时找，谁先到都行。 */ music(): MusicState; adopted(): void;
  /** 正在显示的字幕。 */ shown(): string;
  enabled: boolean; valid(): boolean; canAlign(): boolean; show(choice: Choice | null, lines: Line[]): void;
  apply(result: CommandContract.LyricAlignment): void;
}) {
  const { invoke, display, scope, duration, valid } = options;
  const key = lyricsSourceKey(scope.bvid, scope.cid);
  let preferred = "";
  let saved = "";
  try {
    const storage = window.localStorage;
    preferred = storage.getItem(subtitlePreferenceKey) ?? "";
    const legacy = storage.getItem(subtitlePreferenceKey + "-track")?.match(/^(BV[\da-z]{10}:\d+):/i);
    if (legacy && preferred) {
      const [bvid, cid] = legacy[1].split(":"), oldKey = lyricsSourceKey(bvid, cid);
      if (storage.getItem(oldKey) === null) storage.setItem(oldKey, preferred);
      storage.removeItem(subtitlePreferenceKey + "-track");
    }
    saved = storage.getItem(key) ?? "";
  } catch {
    display.setCalibrationNotice("歌词来源偏好存储不可用");
  }
  const requests = new Map<string, Promise<CommandContract.SubtitleCue[]>>();
  let choices: Choice[] = [];
  let selection = 0;
  let stopped = false;
  let manualChoice = false;
  let listed = false;
  let force = false;

  function cues(choice: Choice) {
    const id = choiceId(choice);
    const existing = requests.get(id);
    if (existing) return existing;
    const request = invoke("get_subtitle_lines", { ...scope, language: choice.language, ai: choice.ai }).catch(error => {
      requests.delete(id);
      if (String(error).includes("受限")) stopped = true;
      throw error;
    });
    requests.set(id, request);
    return request;
  }

  function automaticChoice() {
    const { ready, lines, candidates, allowAi } = options.music();
    // 能跟唱的正式歌词直接用；纯文本没有时间轴，不如字幕。
    if (ready && lines.length && !candidates.length) return;
    return automaticSubtitle(choices, preferred, !ready || allowAi);
  }

  /** 正在自动用字幕、又有没把握的候选时，拿字幕核对，对得上就换成正式歌词。 */
  async function verify() {
    const choice = automaticChoice(), { candidates } = options.music();
    if (!choice || !candidates.length || stopped) return;
    try {
      const captions = await cues(choice);
      const current = () => valid() && !stopped && !manualChoice;
      if (await adoptByCaptions({ invoke, bvid: scope.bvid, cid: Number(scope.cid), duration, candidates, captions, valid: current }) && current()) options.adopted();
    } catch { /* 字幕取不到时 select 已经写明原因。 */ }
  }

  function remember(value: string) {
    try {
      if (value === "auto") window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
      if (value !== "auto" && value !== "music") {
        preferred = value;
        window.localStorage.setItem(subtitlePreferenceKey, value);
      }
    } catch {
      display.setCalibrationNotice("歌词来源偏好保存失败");
    }
  }

  async function select(value: string, persist = true) {
    if (!valid()) return;
    const current = ++selection;
    const manual = manualChoice = value !== "auto";
    const choice = manual ? choices.find(c => choiceId(c) === value) : automaticChoice(), { hasMusic } = options.music();
    if (!choice) {
      if (manual && (value !== "music" || !hasMusic)) return;
      if (persist) remember(value);
      display.subtitles({ selected: hasMusic ? "music" : "", manual, active: null, message: "" });
      if (persist) options.show(null, options.music().lines);
      return;
    }
    if (stopped) return;
    try {
      const lines = await cues(choice);
      if (!valid() || current !== selection) return;
      const origin = captionOrigin(lines, duration);
      if (persist) remember(value);
      display.subtitles({ selected: choiceId(choice), manual, active: choice, message: "" });
      options.show(choice, lines.map(({ time, text }) => ({ time: time - origin, text })));
    } catch {
      if (valid() && current === selection) display.subtitles({ message: stopped ? "字幕请求受限" : "字幕加载失败" });
    }
  }

  async function calibrate() {
    const { lines: music, songId, source, versionScale } = options.music();
    const current = () => valid() && options.canAlign() && !stopped;
    if (!current() || !music.length || !choices.length) return;
    if (!options.enabled) {
      display.subtitles({ reason: "自动校准已在设置中关闭" });
      return;
    }
    const script = preferredScript(music);
    const rank = (c: Choice) => (languageKey(c.language) === script ? 0 : 2) + Number(c.ai);
    const ordered = [...choices].sort((a, b) => rank(a) - rank(b));
    const lyrics = music.map(line => ({ ...line, text: line.text.normalize("NFKC"), translation: line.translation?.normalize("NFKC") }));
    const { generation, loggedIn, bvid, cid } = scope;
    display.subtitles({ busy: true, reason: "", alignment: null });
    try {
      for (const choice of ordered) {
        if (!current()) return;
        display.subtitles({ reference: choice });
        const target = { bvid, cid, language: choice.language, ai: choice.ai, lyrics, duration,
          songId, source, versionScale };
        const args = { generation, loggedIn, target, force };
        let result = force ? null : await invoke("align_lyrics", args);
        if (!current()) return;
        if (!result) {
          const lines = await cues(choice);
          if (!current()) return;
          const captions = lines.map(({ time, text }) => ({ time, text: text.normalize("NFKC") }));
          result = await invoke("align_lyrics", { ...args, captions });
        }
        if (!current() || !result) return;
        const reason = result.reason ? failures[result.reason] ?? "未达到校准条件" : "";
        display.subtitles({ alignment: result, reason });
        if (!result.reason) options.apply(result);
        if (result.reason !== "insufficient") return;
      }
    } catch {
      if (valid() && options.canAlign()) display.subtitles({ reason: stopped ? "字幕请求受限" : "无法获取字幕或计算校准结果" });
    } finally {
      if (valid()) display.subtitles({ busy: false });
    }
  }

  const savedChoice = () => saved === "music" ? options.music().hasMusic : choices.some(c => choiceId(c) === saved);

  /** 先把字幕列出来、能显示的先显示，不等正式歌词；用户指定要正式歌词的除外。 */
  async function start(again: boolean) {
    force = again;
    try {
      const result = await invoke("list_subtitles", scope);
      if (!valid()) return;
      choices = result.choices;
      const reason = choices.length ? "" : result.needLogin ? "查看字幕需要登录" : "没有可用字幕";
      display.subtitles({ choices, reason, message: result.needLogin && !choices.length ? reason : "" });
      listed = true;
      if (options.music().ready) return await settle();
      if (choices.length && !selection && saved !== "music") await select(savedChoice() ? saved : "auto", false);
    } catch (error) {
      listed = true;
      choices = [];
      if (valid()) display.subtitles({ checked: true, reason: String(error).includes("受限") ? "字幕请求受限" : "字幕列表获取失败" });
    }
  }

  /** 字幕列表和正式歌词都有结论后定下来：选来源、校准、核对候选。 */
  async function settle() {
    if (!listed || !valid()) return;
    if (choices.length && !manualChoice) {
      const value = savedChoice() ? saved : "auto", choice = value === "auto" ? automaticChoice() : undefined;
      // 正在显示的就是要用的那条，不重新渲染。
      if (value !== "auto" || !choice || choiceId(choice) !== options.shown()) await select(value, false);
    }
    if (!valid()) return;
    void calibrate();
    display.subtitles({ checked: true });
    if (!manualChoice) void verify();
  }

  /** 受限后不再发任何请求，已经显示的留着。 */
  function halt() { stopped = true; }
  return { start, settle, select, halt };
}

type Subtitles = LyricsDisplaySnapshot["subtitles"];
/** 可以切换的歌词来源。 */
function lyricsSources({ choices, musicLabel, manual }: Subtitles) {
  return [
    ...(musicLabel ? [{ value: "music", label: musicLabel }] : []),
    ...choices.map(c => ({ value: choiceId(c), label: `${c.ai ? "B 站 AI 字幕" : "B 站字幕"} · ${c.label}` })),
    ...(manual ? [{ value: "auto", label: "恢复自动选择" }] : []),
  ];
}

export { adoptByCaptions, automaticSubtitle, captionOrigin, choiceId, createSubtitleSession, languageKey, lyricsSourceKey, lyricsSources, subtitlePreferenceKey };
