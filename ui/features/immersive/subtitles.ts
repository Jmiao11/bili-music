import type { createLyricsDisplayActions } from "./lyrics-display-state.ts";

type Choice = CommandContract.SubtitleChoice;
type Line = CommandContract.LyricLine;
const preferenceKey = "bilibili-music.subtitle-language";

function choiceId(choice: Choice) {
  return (choice.ai ? "ai:" : "human:") + choice.language;
}

function languageKey(language: string) {
  const key = language.toLowerCase().replace(/^ai-/, "").split(/[-_]/)[0];
  const aliases: Record<string, string> = { cn: "zh", cmn: "zh", chi: "zh", zho: "zh", jp: "ja", jpn: "ja", kor: "ko", eng: "en" };
  return aliases[key] ?? key;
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
  songId: string; source: string; versionScale: number; duration: number; music: Line[]; hasMusic: boolean;
  enabled: boolean; valid(): boolean; canAlign(): boolean; show(choice: Choice | null, lines: Line[]): void;
  apply(result: CommandContract.LyricAlignment): void;
}) {
  const { invoke, display, scope, music, duration, hasMusic, valid } = options;
  const overrideKey = preferenceKey + "-track";
  const track = [scope.bvid, scope.cid, options.songId].join(":");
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

  async function select(value: string, remember = true) {
    if (!valid()) return;
    const current = ++selection;
    let preferred = "";
    let sameTrack = false;
    try {
      if (remember) {
        if (value === "auto" || value === "music") {
          window.localStorage.removeItem(preferenceKey);
          window.localStorage.removeItem(overrideKey);
        } else {
          window.localStorage.setItem(preferenceKey, value);
          window.localStorage.setItem(overrideKey, track);
        }
      }
      preferred = window.localStorage.getItem(preferenceKey) ?? "";
      sameTrack = window.localStorage.getItem(overrideKey) === track;
    } catch {
      display.setCalibrationNotice("字幕偏好存储不可用");
    }
    const human = choices.filter(c => !c.ai);
    const saved = choices.find(c => choiceId(c) === preferred);
    if (!remember && sameTrack && saved) value = preferred;
    if (!remember && hasMusic && value === "auto") return;
    const choice = value === "auto"
      ? hasMusic ? undefined : human.find(c => choiceId(c) === preferred)
        ?? human.find(c => languageKey(c.language) === "zh") ?? human[0]
        ?? saved ?? (preferred.startsWith("ai:") ? choices.find(c => c.ai && languageKey(c.language) === languageKey(preferred.slice(3))) : undefined)
      : choices.find(c => choiceId(c) === value);
    if (!choice) {
      display.subtitles({ selected: value, active: null, message: "" });
      options.show(null, music);
      return;
    }
    if (stopped) return;
    try {
      const lines = await cues(choice);
      if (!valid() || current !== selection) return;
      const origin = duration > 0 && duration < 3600 && lines[0].time >= 3600 && lines[lines.length - 1].time <= 3600 + duration ? 3600 : 0;
      display.subtitles({ selected: value === "auto" && choice.ai ? choiceId(choice) : value, active: choice, message: "" });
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
    try {
      const result = await invoke("list_subtitles", scope);
      if (!valid()) return;
      choices = result.choices;
      const reason = choices.length ? "" : result.needLogin ? "查看字幕需要登录" : "没有可用字幕";
      display.subtitles({ choices, reason, message: result.needLogin && !choices.length ? reason : "" });
      if (choices.length) void select("auto", false);
      void calibrate(force);
    } catch (error) {
      if (valid()) display.subtitles({ reason: String(error).includes("受限") ? "字幕请求受限" : "字幕列表获取失败" });
    }
  }
  return { start, select };
}

export { choiceId, createSubtitleSession };
