import type { createLyricsDisplayActions, LyricsDisplaySnapshot } from "./lyrics-display-state.ts";

type Choice = CommandContract.SubtitleChoice;
type Line = CommandContract.LyricLine;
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

/** 一段文字主要是什么语言；拉丁字母的都算 en。 */
function textLanguage(texts: readonly string[]): string {
  const text = texts.join("\n"), count = (pattern: RegExp) => text.match(pattern)?.length ?? 0;
  const kana = count(/[ぁ-ゖァ-ヺ]/gu), han = count(/\p{Script=Han}/gu), hangul = count(/\p{Script=Hangul}/gu), russian = count(/\p{Script=Cyrillic}/gu), words = count(/[a-z]+/giu);
  const total = kana + han + hangul + russian + words;
  if (!total) return "";
  // 中文里偶尔夹一个「の」不算日语。
  if (kana > 1 && kana * 10 > kana + han) return "ja";
  if (hangul * 4 > total) return "ko";
  if (han * 3 > total) return "zh";
  return russian > words ? "ru" : "en";
}

/** 判断这首歌唱的是什么语言的依据：已找到的歌词最准，其次是歌名。 */
type SongHint = Readonly<{ title: string; lyrics: readonly string[] }>;

/** 同一类字幕里哪种语言是原文。拿不准就当中文歌，只显示中文。 */
function sungLanguage(own: readonly Choice[], { title, lyrics }: SongHint): string {
  const foreign = [...new Set(own.map(choice => languageKey(choice.language)).filter(key => key !== "zh"))];
  const known = textLanguage(lyrics), named = textLanguage([title]);
  if (known) return foreign.includes(known) ? known : known === "en" ? foreign.find(key => !["ja", "ko", "ru"].includes(key)) ?? "zh" : "zh";
  if (["ja", "ko"].includes(named)) return foreign.includes(named) ? named : "zh";
  // 平台会给中文歌配上几种 AI 译文，也有人给中文歌配英文字幕，都不能说明原文是外语。
  if (foreign.length !== 1 || own.some(choice => choice.ai)) return "zh";
  return foreign[0] === "en" && named !== "en" ? "zh" : foreign[0];
}

/** 没有把握的歌词时自动用哪条字幕：先人工，后 AI；同一类里先用原文，再用中文。 */
function automaticSubtitle(choices: readonly Choice[], allowAi: boolean, hint: SongHint): Choice | undefined {
  for (const ai of allowAi ? [false, true] : [false]) {
    const own = choices.filter(choice => choice.ai === ai), sung = sungLanguage(own, hint);
    const choice = own.find(choice => languageKey(choice.language) === sung) ?? own.find(choice => languageKey(choice.language) === "zh") ?? own[0];
    if (choice) return choice;
  }
}

/** 可以当翻译用的中文字幕。只有一条 AI 中文、没有别的 AI 语言时，多半是把外语歌硬听成了中文，不用。 */
function chineseSubtitle(choices: readonly Choice[], allowAi: boolean): Choice | undefined {
  const chinese = (ai: boolean) => choices.find(choice => choice.ai === ai && languageKey(choice.language) === "zh");
  return chinese(false) ?? (allowAi && choices.some(choice => choice.ai && languageKey(choice.language) !== "zh") ? chinese(true) : undefined);
}

type Cue = CommandContract.SubtitleCue;
/** 两边的开头最多差这么多秒，才算同一句。 */
const PAIR_SLACK = .6;
/**
 * 把中文字幕按时间配给每一句原文。整句落在原文这句的时间里才算，一句原文可以配连着的几句中文；
 * 跨了两句、开头对不上或只盖住一小半的都不配，宁可只显示原文。没有 end 的行到下一行开始为止。
 */
function pairTranslations(rows: readonly { time: number; end?: number; text: string }[], cues: readonly Cue[]): string[] {
  const found: Cue[][] = rows.map(() => []);
  let at = 0;
  for (const cue of cues) {
    while (at + 1 < rows.length && rows[at + 1].time <= cue.time + PAIR_SLACK) at++;
    const row = rows[at], own = found[at], last = own?.at(-1);
    if (!row?.text.trim() || !/\p{Script=Han}/u.test(cue.text) || cue.text.trim() === row.text.trim()) continue;
    const inside = Math.min(cue.end, row.end ?? rows[at + 1]?.time ?? Infinity) - Math.max(cue.time, row.time);
    if (inside < 0 || inside < (cue.end - cue.time) * .7) continue;
    if (Math.abs(cue.time - (last?.end ?? row.time)) > PAIR_SLACK) continue;
    own.push(cue);
  }
  return found.map((own, index) => {
    const { time, end } = rows[index], covered = own.length ? own[own.length - 1].end - own[0].time : 0;
    return end !== undefined && covered < (end - time) / 2 ? "" : own.map(cue => cue.text.trim()).join(" ");
  });
}

/** 给没有翻译的正式歌词补上中文字幕。至少五句、六成的句子对得上才补，返回 null 表示不够准。 */
function translateLyrics(lines: readonly Line[], cues: readonly Cue[], shownAt: (time: number) => number): Line[] | null {
  const texts = pairTranslations(lines.map(({ time, text }) => ({ time: shownAt(time), text })), cues);
  const matched = texts.filter(Boolean).length;
  if (matched < 5 || matched < lines.filter(line => line.text.trim()).length * .6) return null;
  return lines.map((line, index) => texts[index] ? { ...line, translation: texts[index] } : line);
}

/** 校准和核对只比较规范化文字，不改显示用的原文和逐字时间。 */
function comparisonLines(lines: readonly Line[]) {
  return lines.map(({ time, text, translation, words }) => ({ time, text: text.normalize("NFKC"), translation: translation?.normalize("NFKC"), words }));
}

type Candidate = CommandContract.Candidate;
const checks = new Map<string, Promise<boolean>>();
/**
 * 用字幕核对没把握的候选，对得上就由后端记成自动匹配，返回是否采用。
 * 只取候选歌词（和预览同一个接口），最多三条，出错或受限就停。沉浸页和小窗同时要时只核对一次。
 */
function adoptByCaptions({ invoke, bvid, cid, duration, candidates, captions, valid, onError }: {
  invoke: CommandInvoke; bvid: string; cid: number; duration: number; candidates: readonly Candidate[]; captions: readonly { time: number; text: string }[]; valid(): boolean;
  onError?(error: unknown): void;
}): Promise<boolean> {
  const rows = candidates.filter((row, index) => row.song_id && candidates.findIndex(other => other.song_id === row.song_id) === index).slice(0, 3);
  if (!rows.length || captions.length < 3) return Promise.resolve(false);
  const key = [bvid, cid, ...rows.map(row => row.song_id)].join(":");
  const failed = (error: unknown) => {
    onError?.(error);
    console.warn("字幕核对歌词失败：", error);
    return false;
  };
  const running = checks.get(key);
  if (running) return running.catch(failed);
  const cues = comparisonLines(captions);
  const result = (async () => {
    for (const candidate of rows) {
      if (!valid()) return false;
      const { lines } = await invoke("get_lyrics_by_id", { songId: candidate.song_id });
      if (!valid()) return false;
      if (lines.length < 3) continue;
      const lyrics = comparisonLines(lines);
      if (await invoke("verify_lyrics_candidate", { bvid, cid, candidate, lyrics, captions: cues, duration })) return true;
    }
    return false;
  })().finally(() => checks.delete(key));
  checks.set(key, result);
  return result.catch(failed);
}

const failures: Record<string, string> = {
  insufficient: "可用的匹配句或覆盖范围不足", ambiguous: "存在多个可信时间轴", inconsistent: "不同段落的偏移不一致",
  range: "漂移倍率超出范围", drift: "存在漂移，证据不足以缩放", nonlinear: "各段误差未同时改善，可能存在剪辑或变速",
};

type MusicState = Readonly<{
  /** 正式歌词已经有结论。 */ ready: boolean; songId: string; source: string; versionScale: number; lines: Line[]; hasMusic: boolean;
  candidates: readonly Candidate[]; manualBinding: boolean; /** 纯音乐不自动用 AI 字幕。 */ allowAi: boolean;
  hint: SongHint; /** 某一句在视频里的时间；时间轴不可信时为 null。 */ shownAt: ((time: number) => number) | null;
}>;

function createSubtitleSession(options: {
  invoke: CommandInvoke; display: ReturnType<typeof createLyricsDisplayActions>; scope: CommandContract.SubtitleScope;
  duration: number; /** 正式歌词目前的情况；字幕和它同时找，谁先到都行。 */ music(): MusicState; adopted(): void; checked(reason?: string): void;
  /** 正在显示的字幕。 */ shown(): string;
  enabled: boolean; valid(): boolean; canAlign(): boolean; show(choice: Choice | null, lines: Line[]): void;
  apply(result: CommandContract.LyricAlignment): void;
  /** 同一批句子补上了翻译；captioned 表示补的是正在显示的字幕，否则是正式歌词。 */
  translated(lines: Line[], captioned: boolean): void;
}) {
  const { invoke, display, scope, duration, valid } = options;
  const key = lyricsSourceKey(scope.bvid, scope.cid);
  let saved = "";
  try {
    saved = window.localStorage.getItem(key) ?? "";
  } catch {
    display.setCalibrationNotice("歌词来源偏好存储不可用");
  }
  const requests = new Map<string, Promise<CommandContract.SubtitleCue[]>>();
  let choices: Choice[] = [];
  // 自动选源、翻译和校准都跳过本次失败的字幕，菜单仍允许用户手动重选。
  let available: Choice[] = [];
  let selection = 0;
  /** 正在显示的字幕。 */
  let showing: { choice: Choice; rows: Cue[] } | null = null;
  let stopped = false;
  let manualChoice = false;
  let fallback: Choice | undefined;
  let listed = false;
  let force = false;

  function stopIfRestricted(error: unknown) {
    if (/受限|歌词服务拒绝请求/.test(String(error))) stopped = true;
  }

  function cues(choice: Choice) {
    const id = choiceId(choice);
    const existing = requests.get(id);
    if (existing) return existing;
    const request = invoke("get_subtitle_lines", { ...scope, language: choice.language, ai: choice.ai }).catch(error => {
      requests.delete(id);
      stopIfRestricted(error);
      throw error;
    });
    requests.set(id, request);
    return request;
  }

  function automaticChoice() {
    const { ready, lines, candidates, allowAi, hint } = options.music();
    // 能跟唱的正式歌词直接用；纯文本没有时间轴，不如字幕。
    if (ready && lines.length && !candidates.length && (!fallback || available.includes(fallback))) return fallback;
    return automaticSubtitle(available, !ready || allowAi, hint);
  }

  async function verify() {
    const { candidates } = options.music(), own = showing;
    if (!own || !candidates.length) return;
    const current = () => valid() && !stopped && !manualChoice && !saved && own === showing && candidates === options.music().candidates;
    if (!current()) return;
    const adopted = await adoptByCaptions({ invoke, bvid: scope.bvid, cid: scope.cid, duration, candidates, captions: own.rows, valid: current, onError: stopIfRestricted });
    if (adopted && current()) options.adopted();
  }

  function remember(value: string) {
    saved = value === "auto" ? "" : value;
    try {
      if (value === "auto") window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    } catch {
      display.setCalibrationNotice("歌词来源偏好保存失败");
    }
  }

  async function select(value: string, persist = true) {
    if (!valid()) return;
    const current = ++selection;
    const manual = value !== "auto";
    let choice = manual ? choices.find(c => choiceId(c) === value) : automaticChoice();
    if (!choice) {
      const { hasMusic } = options.music();
      if (!persist && !hasMusic && !showing) return;
      if (manual && (value !== "music" || !hasMusic)) return;
      manualChoice = manual;
      if (persist) remember(value);
      showing = null;
      display.subtitles({ selected: hasMusic ? "music" : "", manual, active: null, message: "" });
      if (persist) {
        options.show(null, options.music().lines);
        void translate();
      }
      return;
    }
    if (stopped || !persist && !available.includes(choice)) return;
    const previous = manualChoice;
    manualChoice = manual;
    let lines: Cue[], origin: number;
    for (;;) {
      try {
        lines = await cues(choice);
        origin = captionOrigin(lines, duration);
        break;
      } catch {
        if (!valid() || current !== selection) return;
        available = available.filter(c => c !== choice);
        const next = !manual && !stopped && automaticChoice();
        if (next) { choice = next; continue; }
        manualChoice = previous;
        display.subtitles({ message: stopped ? "字幕请求受限" : "字幕加载失败" });
        return;
      }
    }
    if (!valid() || current !== selection || stopped) return;
    if (persist) remember(value);
    display.subtitles({ selected: choiceId(choice), manual, active: choice, message: "" });
    showing = { choice, rows: lines.map(({ time, end, text }) => ({ time: time - origin, end: end - origin, text })) };
    options.show(choice, showing.rows.map(({ time, text }) => ({ time, text })));
    void translate();
    if (!manual && persist) void verify();
  }

  /** 外语歌补中文：原文先显示，中文到了再加上，不重新渲染。只多取一条中文字幕，取不到就只有原文。 */
  async function translate() {
    const { ready, lines, allowAi, shownAt } = options.music(), own = showing, chosen = selection;
    const chinese = chineseSubtitle(available, !ready || allowAi);
    if (!chinese || stopped || !valid()) return;
    if (own ? languageKey(own.choice.language) === "zh"
      : !shownAt || lines.some(line => line.translation?.trim()) || ["", "zh"].includes(textLanguage(lines.map(line => line.text)))) return;
    try {
      const found = await cues(chinese), origin = captionOrigin(found, duration);
      if (!valid() || chosen !== selection || own !== showing) return;
      const rows = found.map(cue => ({ ...cue, time: cue.time - origin, end: cue.end - origin }));
      if (own) {
        const texts = pairTranslations(own.rows, rows);
        if (texts.some(Boolean)) options.translated(own.rows.map(({ time, text }, index) => ({ time, text, ...(texts[index] ? { translation: texts[index] } : {}) })), true);
      } else if (options.music().lines === lines && shownAt) {
        const translated = translateLyrics(lines, rows, shownAt);
        if (translated) options.translated(translated, false);
      }
    } catch { /* 只是少了翻译，原文照常。 */ }
  }

  async function calibrate() {
    const { lines: music, songId, source, versionScale } = options.music();
    const current = () => valid() && options.canAlign() && !stopped && options.music().lines === music;
    if (!current() || !music.length || !choices.length) return;
    if (!options.enabled) {
      display.subtitles({ reason: "自动校准已在设置中关闭" });
      return;
    }
    const script = textLanguage(music.map(line => line.text)) || "en";
    const rank = (c: Choice) => (languageKey(c.language) === script ? 0 : 2) + Number(c.ai);
    const ordered = [...choices].sort((a, b) => rank(a) - rank(b));
    const lyrics = comparisonLines(music);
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
          if (!available.includes(choice)) continue;
          const lines = await cues(choice);
          if (!current()) return;
          const captions = comparisonLines(lines);
          result = await invoke("align_lyrics", { ...args, captions });
        }
        if (!current() || !result) return;
        const reason = result.reason ? failures[result.reason] ?? "未达到校准条件" : "";
        display.subtitles({ alignment: result, reason });
        if (!result.reason) options.apply(result);
        else if (result.timingConflict && !options.music().manualBinding) {
          fallback = choice;
          if (!manualChoice && !saved) await select("auto", false);
        }
        if (result.reason !== "insufficient") return;
      }
    } catch (error) {
      stopIfRestricted(error);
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
      choices = available = result.choices;
      const reason = choices.length ? "" : result.needLogin ? "查看字幕需要登录" : "没有可用字幕";
      const needLogin = Boolean(result.needLogin && !choices.length);
      display.subtitles({ choices, reason, message: needLogin ? reason : "", needLogin });
      listed = true;
      if (options.music().ready) return await settle();
      if (choices.length && !selection && saved !== "music") await select(savedChoice() ? saved : "auto", false);
    } catch (error) {
      stopIfRestricted(error);
      listed = true;
      choices = available = [];
      if (valid()) options.checked(stopped ? "字幕请求受限" : "字幕列表获取失败");
    }
  }

  /** 字幕列表和正式歌词都有结论后再确定来源与校准。 */
  async function settle() {
    if (!listed || !valid()) return;
    fallback = undefined;
    if (!manualChoice && (choices.length || savedChoice())) {
      const value = savedChoice() ? saved : "auto", choice = value === "auto" ? automaticChoice() : undefined;
      // 正在显示的就是要用的那条，不重新渲染。
      if (value !== "auto" || !choice || choiceId(choice) !== options.shown()) await select(value, false);
    }
    if (!valid()) return;
    void verify();
    // 校准之后歌词的时间才准，再配翻译。
    void calibrate().then(() => { if (!showing) return translate(); });
    options.checked();
  }

  /** 受限后不再发任何请求，已经显示的留着。 */
  function halt() { stopped = true; }
  return { start, settle, select, halt, get restricted() { return stopped; } };
}

type Subtitles = LyricsDisplaySnapshot["subtitles"];
/** 可以切换的歌词来源。 */
function lyricsSources({ choices, musicLabel, manual, checked, reason, message }: Subtitles) {
  const unavailable = message || (!choices.length && checked ? reason : "");
  return [
    ...(musicLabel ? [{ value: "music", label: musicLabel }] : []),
    ...choices.map(c => ({ value: choiceId(c), label: `${c.ai ? "B 站 AI 字幕" : "B 站字幕"} · ${c.label}` })),
    ...(unavailable ? [{ value: "unavailable", label: unavailable, disabled: true }] : []),
    ...(manual ? [{ value: "auto", label: "恢复自动选择" }] : []),
  ];
}

export { adoptByCaptions, comparisonLines, automaticSubtitle, captionOrigin, chineseSubtitle, choiceId, createSubtitleSession, languageKey, lyricsSourceKey, lyricsSources, pairTranslations, textLanguage, translateLyrics };
export type { SongHint };
