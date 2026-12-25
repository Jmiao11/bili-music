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

function createSubtitleSession(options: {
  invoke: CommandInvoke; display: ReturnType<typeof createLyricsDisplayActions>; scope: CommandContract.SubtitleScope;
  songId: string; source: string; versionScale: number; duration: number; music: Line[]; hasMusic: boolean; pending: boolean;
  enabled: boolean; valid(): boolean; canAlign(): boolean; show(choice: Choice | null, lines: Line[]): void;
  apply(result: CommandContract.LyricAlignment): void;
}) {
  const { invoke, display, scope, music, duration, hasMusic, valid } = options;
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
    if (hasMusic && !options.pending) return;
    const human = choices.filter(c => !c.ai);
    const choice = human.find(c => choiceId(c) === preferred)
      ?? human.find(c => languageKey(c.language) === "zh") ?? human[0];
    if (choice || options.pending || !preferred.startsWith("ai:")) return choice;
    return choices.find(c => choiceId(c) === preferred)
      ?? choices.find(c => c.ai && languageKey(c.language) === languageKey(preferred.slice(3)));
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
    const manual = value !== "auto";
    const choice = manual ? choices.find(c => choiceId(c) === value) : automaticChoice();
    if (!choice) {
      if (manual && (value !== "music" || !hasMusic)) return;
      if (persist) remember(value);
      display.subtitles({ selected: hasMusic ? "music" : "", manual, active: null, message: "" });
      if (persist) options.show(null, music);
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

  async function calibrate(force: boolean) {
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
          songId: options.songId, source: options.source, versionScale: options.versionScale };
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

  async function start(force: boolean) {
    if (saved === "music" && hasMusic) display.subtitles({ manual: true });
    try {
      const result = await invoke("list_subtitles", scope);
      if (!valid()) return;
      choices = result.choices;
      const reason = choices.length ? "" : result.needLogin ? "查看字幕需要登录" : "没有可用字幕";
      display.subtitles({ choices, reason, message: result.needLogin && !choices.length ? reason : "" });
      let picked: Promise<void> | undefined;
      if (choices.length && !selection) {
        const available = saved === "music" ? hasMusic : choices.some(c => choiceId(c) === saved);
        picked = select(available ? saved : "auto", false);
      }
      void calibrate(force);
      await picked;
      if (valid()) display.subtitles({ checked: true });
    } catch (error) {
      if (valid()) display.subtitles({ checked: true, reason: String(error).includes("受限") ? "字幕请求受限" : "字幕列表获取失败" });
    }
  }
  return { start, select };
}

type Subtitles = LyricsDisplaySnapshot["subtitles"];
/** 可以切换的歌词来源；只有一条 AI 字幕时单独给按钮。 */
function lyricsSources({ choices, musicLabel, manual, active }: Subtitles) {
  const ai = !musicLabel && !active && choices.length === 1 && choices[0].ai ? choices[0] : undefined;
  const options = ai ? [] : [
    ...(musicLabel ? [{ value: "music", label: musicLabel }] : []),
    ...choices.map(c => ({ value: choiceId(c), label: `${c.ai ? "B 站 AI 字幕" : "B 站字幕"} · ${c.label}` })),
    ...(manual ? [{ value: "auto", label: "恢复自动选择" }] : []),
  ];
  return { ai, options };
}

export { captionOrigin, choiceId, createSubtitleSession, languageKey, lyricsSourceKey, lyricsSources, subtitlePreferenceKey };
