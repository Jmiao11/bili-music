import type { DeepReadonly } from "../../store/state-store.ts";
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

/** 同一类中文字幕按简体、未注明、繁体排序。明确的文字标签优先于地区。 */
function chineseScript({ language, label }: Choice) {
  const parts = language.toLowerCase().split(/[-_]/);
  if (parts.includes("hans")) return 0;
  if (parts.includes("hant")) return 2;
  if (/简体|簡體|简中|簡中/.test(label)) return 0;
  if (/繁体|繁體|繁中/.test(label)) return 2;
  if (parts.includes("cn") || parts.includes("sg")) return 0;
  return parts.some(part => ["tw", "hk", "mo"].includes(part)) ? 2 : 1;
}

function preferredChinese(choices: readonly Choice[]) {
  return choices.filter(c => languageKey(c.language) === "zh").sort((a, b) => chineseScript(a) - chineseScript(b))[0];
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
function automaticSubtitle(choices: readonly Choice[], hint: SongHint): Choice | undefined {
  for (const ai of [false, true]) {
    const own = choices.filter(choice => choice.ai === ai), sung = sungLanguage(own, hint);
    const original = sung === "zh" ? undefined : own.find(choice => languageKey(choice.language) === sung);
    const choice = original ?? preferredChinese(own) ?? own[0];
    if (choice) return choice;
  }
}

/** 可以当翻译用的中文字幕。只有一条 AI 中文、没有别的 AI 语言时，多半是把外语歌硬听成了中文，不用。 */
function chineseSubtitle(choices: readonly Choice[]): Choice | undefined {
  const chinese = (ai: boolean) => preferredChinese(choices.filter(choice => choice.ai === ai));
  return chinese(false) ?? (choices.some(choice => choice.ai && languageKey(choice.language) !== "zh") ? chinese(true) : undefined);
}

type Cue = CommandContract.SubtitleCue;

function subtitleRestricted(error: unknown): boolean {
  return /受限|风控|验证码|captcha|歌词服务拒绝请求|HTTP (?:412|429)\b|code -(?:412|352|509)\b|v_voucher/i.test(String(error));
}

function lyricsExpired(error: unknown) {
  return /请求已过期|请求已被取代|请求被取代/.test(String(error));
}

function temporaryFailure(error: unknown) {
  return !subtitleRestricted(error) && !lyricsExpired(error) && !/登录|正文为空/.test(String(error)) &&
    /网络(?:请求失败|异常|错误|故障)|超时|歌词服务(?:请求失败|响应读取失败)|HTTP 5\d\d\b|network error|timed? ?out|failed to fetch/i.test(String(error));
}

/** 每首歌按匹配、字幕列表和字幕文件分别计次。准备时的普通失败不占当前歌曲的次数。 */
function createLyricsRetries(timers: Pick<Window, "setTimeout" | "clearTimeout">) {
  const used = new Set<string>(), waiting = new Set<() => void>();
  let revision = 0;
  function cancel() {
    revision++;
    for (const stop of waiting) stop();
  }
  async function get<T>(key: string, fetch: () => Promise<T>, valid: () => boolean,
    prepared?: Promise<T | undefined>, retryable?: (result: T) => boolean): Promise<T> {
    const current = revision;
    const active = () => current === revision && valid();
    if (prepared) {
      try {
        const ready = await prepared;
        if (ready !== undefined) return ready;
      } catch (error) {
        if (subtitleRestricted(error) || lyricsExpired(error)) throw error;
      }
      if (!active()) throw Error("请求已过期");
    }
    try {
      const result = await fetch();
      if (!retryable?.(result) || used.has(key) || !active()) return result;
    } catch (error) {
      if (!temporaryFailure(error) || used.has(key) || !active()) throw error;
    }
    used.add(key);
    await new Promise<void>(resolve => {
      const timer = timers.setTimeout(finish, 3000);
      function finish() {
        timers.clearTimeout(timer);
        waiting.delete(finish);
        resolve();
      }
      waiting.add(finish);
    });
    if (!active()) throw Error("请求已过期");
    const result = await fetch();
    if (current !== revision) throw Error("请求已过期");
    return result;
  }
  return { get, cancel, get pending() { return waiting.size > 0; } };
}

async function subtitleLines(invoke: CommandInvoke, scope: CommandContract.SubtitleScope, choice: Choice): Promise<Cue[]> {
  const rows = await invoke("get_subtitle_lines", { ...scope, language: choice.language, ai: choice.ai });
  if (!rows.some(row => row.text.trim())) throw Error("字幕正文为空");
  return rows;
}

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
  candidates: readonly Candidate[]; manualBinding: boolean;
  hint: SongHint; /** 某一句在视频里的时间；时间轴不可信时为 null。 */ shownAt: ((time: number) => number) | null;
}>;

type PreparedCaptions = {
  at: number;
  list: Promise<CommandMap["list_subtitles"]["result"]>;
  lines: Map<string, Promise<Cue[]>>;
};

function createSubtitleSession(options: {
  prepared?: PreparedCaptions;
  retries: ReturnType<typeof createLyricsRetries>;
  expired(): void;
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
  // checked 只表示已经选定来源，核对候选、校准和补翻译可能还没完成。
  let pending = 0;
  function track(task: Promise<void>) {
    pending++;
    return task.finally(() => { pending--; });
  }

  function stopIfRestricted(error: unknown) {
    if (subtitleRestricted(error)) stopped = true;
  }

  function cues(choice: Choice) {
    const id = choiceId(choice);
    const existing = requests.get(id);
    if (existing) return existing;
    const ready = options.prepared?.lines.get(id);
    const request = options.retries.get(id, () => subtitleLines(invoke, scope, choice), () => valid() && !stopped, ready).catch(error => {
      options.prepared?.lines.delete(id);
      requests.delete(id);
      if (!lyricsExpired(error)) available = available.filter(c => c !== choice);
      stopIfRestricted(error);
      throw error;
    });
    requests.set(id, request);
    return request;
  }

  function automaticChoice() {
    const { ready, lines, candidates, hint } = options.music();
    // 能跟唱的正式歌词直接用；纯文本没有时间轴，不如字幕。
    if (ready && lines.length && !candidates.length && (!fallback || available.includes(fallback))) return fallback;
    return automaticSubtitle(available, hint);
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
        void track(translate());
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
      } catch (error) {
        if (!valid() || current !== selection) return;
        if (lyricsExpired(error)) { manualChoice = previous; options.expired(); return; }
        const next = !manual && !stopped && automaticChoice();
        if (next) { choice = next; continue; }
        manualChoice = previous;
        display.subtitles({ failed: !stopped, message: stopped ? "字幕请求受限" : "字幕加载失败" });
        return;
      }
    }
    if (!valid() || current !== selection || stopped) return;
    if (persist) remember(value);
    display.subtitles({ selected: choiceId(choice), manual, active: choice, failed: false, message: "" });
    showing = { choice, rows: lines.map(({ time, end, text }) => ({ time: time - origin, end: end - origin, text })) };
    options.show(choice, showing.rows.map(({ time, text }) => ({ time, text })));
    void track(translate());
    if (!manual && persist) void track(verify());
  }

  /** 外语歌补中文：原文先显示，中文到了再加上，不重新渲染。只多取一条中文字幕，取不到就只有原文。 */
  async function translate() {
    const { lines, shownAt } = options.music(), own = showing, chosen = selection;
    const chinese = chineseSubtitle(available);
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
      const result = await options.retries.get("list", () => invoke("list_subtitles", scope), () => valid() && !stopped, options.prepared?.list);
      if (!valid()) return;
      choices = available = result.choices;
      const reason = choices.length ? "" : result.needLogin ? "查看字幕需要登录" : "没有可用字幕";
      const needLogin = Boolean(result.needLogin && !choices.length);
      display.subtitles({ choices, reason, message: needLogin ? reason : "", needLogin });
      // 手选字幕下载期间，正式歌词即使先返回空结果，也不能提前判定没有歌词。
      if (!options.music().ready && !selection && savedChoice()) await select(saved, false);
      listed = true;
      if (options.music().ready) return await settle();
      if (choices.length && !selection && saved !== "music") await select("auto", false);
    } catch (error) {
      if (!valid()) return;
      if (lyricsExpired(error)) return options.expired();
      stopIfRestricted(error);
      listed = true;
      choices = available = [];
      const needLogin = /需要登录/.test(String(error));
      display.subtitles({ failed: !stopped && !needLogin, needLogin });
      options.checked(stopped ? "字幕请求受限" : needLogin ? "查看字幕需要登录" : "字幕列表获取失败");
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
    void track(verify());
    // 校准之后歌词的时间才准，再配翻译。
    void track(calibrate().then(() => { if (!showing) return translate(); }));
    options.checked();
  }

  /** 受限后不再发任何请求，已经显示的留着。 */
  function halt() { stopped = true; }
  return {
    start: (again: boolean) => track(start(again)), settle: () => track(settle()),
    select: (value: string) => track(select(value)), halt,
    get manualChoice() { return manualChoice; },
    get pending() { return pending > 0; }, get restricted() { return stopped; },
  };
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

function converter() {
  const pairs = new Map<string, string>();
  for (const pair of phrases.split("|")) {
    const [from, to] = pair.split(" ");
    pairs.set(from, to);
  }
  const longestFirst = [...pairs.keys()].sort((a, b) => b.length - a.length);
  const chars = [...characters];
  for (let i = 0; i < chars.length; i += 2) pairs.set(chars[i], chars[i + 1]);
  const pattern = new RegExp(longestFirst.join("|") + "|\\p{Script=Han}", "gu");
  return (text: string) => text.replace(pattern, match => pairs.get(match) ?? match);
}

let convert: ReturnType<typeof converter> | undefined;
function simplify(text: string) {
  convert ??= converter();
  return convert(text);
}

const foreign = (text: string) => ["ja", "ko"].includes(textLanguage([text]));

/** 正式歌词没有语言标记，先看整首再逐句转。中文句子要明显多于日文、韩文句子：日文歌里也有只写汉字的句子，
    原文和中文翻译交替排的又差不多各占一半，都不能转。 */
function chinese(texts: readonly string[]) {
  return texts.filter(text => textLanguage([text]) === "zh").length > 2 * texts.filter(foreign).length;
}

/** 中文歌里夹的日文、韩文句子保持原样。 */
function simplifyLine(text: string) {
  return foreign(text) ? text : simplify(text);
}

function displayPlain(texts: readonly string[]) {
  return chinese(texts) ? texts.map(simplifyLine) : texts;
}

// 逐字文本可能与逐行文本不同。词组可以跨时间点，按 Unicode 码点切回原来的各段。
function displayWords(words: readonly CommandContract.LyricWord[]) {
  const converted = [...simplify(words.map(word => word.text).join(""))];
  let start = 0;
  return words.map(word => {
    const end = start + [...word.text].length;
    const text = converted.slice(start, end).join("");
    start = end;
    return { ...word, text };
  });
}

function displayLyrics(lines: DeepReadonly<Line[]>, choice?: Choice | null, manual = false) {
  const original = choice ? languageKey(choice.language) === "zh" && !(manual && chineseScript(choice) === 2)
    : chinese(lines.map(line => line.text));
  const translation = lines.some(line => line.translation) && chinese(lines.map(line => line.translation ?? ""));
  if (!original && !translation) return lines;
  return lines.map(line => ({
    ...line,
    ...(original && { text: simplifyLine(line.text) }),
    ...(original && line.words && !foreign(line.text) && { words: displayWords(line.words) }),
    ...(translation && line.translation && { translation: simplifyLine(line.translation) }),
  }));
}

// OpenCC 繁简字词表，来源、筛选规则和 Apache-2.0 许可见 src-tauri/src/lyrics/OPENCC-LICENSE。
const characters = "㑯㑔㑳㑇㑶㐹㓨刾㗲𠵾㘚㘎㜄㚯㜏㛣㜢𡞱㠏㟆㠣𫵷㥮㤘㩜㨫㩳㧐㩵擜㺏𤠋䁪𥇢䁻䀥䃮鿎䊷䌶䋙䌺䋚䌻䋹䌿䋻䌾䍦䍠䎱䎬䓣𬜯䙡䙌䜀䜧䝼䞍䡵𫟦䥇䦂䥑鿏䥕𬭯䥱䥾䦛䦶䦟䦷䧢𨸟䮄𫠊䯀䯅䰾鲃䱷䲣䱽䲝䲁鳚䲘鳤䴉鹮丟丢並并乾干亂乱亙亘亞亚佇伫佈布佔占併并來来侖仑侶侣侷局俁俣係系俔伣俠侠俥伡俬私倀伥倆俩倈俫倉仓個个們们倖幸倫伦倲㑈偉伟偑㐽側侧偵侦偽伪傌㐷傑杰傖伧傘伞備备傢家傭佣傯偬傳传傴伛債债傷伤傾倾僂偻僅仅僉佥僑侨僕仆僞伪僤𫢸僥侥僨偾僱雇價价儀仪儁俊儂侬億亿儈侩儉俭儎傤儐傧儔俦儕侪儘尽償偿優优儲储儷俪儸㑩儺傩儻傥儼俨兇凶兌兑兒儿兗兖內内兩两冊册冑胄冪幂凈净凍冻凜凛凱凯別别刪删剄刭則则剋克剎刹剗刬剛刚剝剥剮剐剴剀創创剷铲劃划劄札劇剧劉刘劊刽劌刿劍剑劏㓥劑剂劚㔉勁劲動动務务勛勋勝胜勞劳勢势勣𪟝勩勚勱劢勳勋勵励勸劝勻匀匭匦匯汇匱匮區区協协卹恤卻却卽即厙厍厠厕厤历厭厌厲厉厴厣參参叄叁叢丛吒咤吳吴吶呐呂吕咼呙員员唄呗唸念問问啓启啞哑啟启啢唡喎㖞喚唤喪丧喫吃喬乔單单喲哟嗆呛嗇啬嗊唝嗎吗嗚呜嗩唢嗰𠮶嗶哔嘆叹嘍喽嘓啯嘔呕嘖啧嘗尝嘜唛嘩哗嘮唠嘯啸嘰叽嘵哓嘸呒嘽啴噁恶噓嘘噚㖊噝咝噠哒噥哝噦哕噯嗳噲哙噴喷噸吨噹当嚀咛嚇吓嚌哜嚐尝嚕噜嚙啮嚥咽嚦呖嚧𠰷嚨咙嚮向嚲亸嚳喾嚴严嚶嘤囀啭囁嗫囂嚣囅冁囈呓囉啰囌苏囑嘱囪囱圇囵國国圍围園园圓圆圖图團团垻坝埡垭埨𫭢埰采執执堅坚堊垩堖垴堝埚堯尧報报場场塊块塋茔塏垲塒埘塗涂塚冢塢坞塤埙塵尘塸𫭟塹堑塿𪣻墊垫墜坠墠𫮃墮堕墰坛墳坟墶垯墻墙墾垦壇坛壋垱壎埙壓压壗𡋤壘垒壙圹壚垆壜坛壞坏壟垄壠垅壢坜壩坝壪塆壯壮壺壶壼壸壽寿夠够夢梦夥伙夾夹奐奂奧奥奩奁奪夺奬奖奮奋奼姹妝妆姍姗姦奸娙𫰛娛娱婁娄婦妇婭娅媧娲媯妫媰㛀媼媪媽妈嫋袅嫗妪嫵妩嫺娴嫻娴嫿婳嬀妫嬃媭嬈娆嬋婵嬌娇嬙嫱嬡嫒嬤嬷嬪嫔嬰婴嬸婶孃娘孋㛤孌娈孫孙學学孻𡥧孿孪宮宫寀采寢寝實实寧宁審审寫写寬宽寵宠寶宝將将專专尋寻對对導导尷尴屆届屍尸屓屃屜屉屢屡層层屨屦屬属岡冈峯峰峴岘島岛峽峡崍崃崑昆崗岗崙仑崢峥崬岽嵐岚嵗岁嵽𫶇嵾㟥嶁嵝嶄崭嶇岖嶔嵚嶗崂嶠峤嶢峣嶧峄嶨峃嶮崄嶸嵘嶺岭嶼屿嶽岳巋岿巒峦巔巅巖岩巘𪩘巰巯巹卺帥帅師师帳帐帶带幀帧幃帏幓㡎幗帼幘帻幟帜幣币幫帮幬帱幷并幹干幾几庫库廁厕廂厢廄厩廈厦廎庼廕荫廚厨廝厮廞𫷷廟庙廠厂廡庑廢废廣广廩廪廬庐廳厅弒弑弔吊弳弪張张強强彄𫸩彆别彈弹彌弥彎弯彔录彙汇彠彟彥彦彫雕彲彨彿佛後后徑径從从徠徕復复徵征徹彻恆恒恥耻悅悦悞悮悵怅悶闷悽凄惡恶惱恼惲恽惻恻愛爱愜惬愨悫愴怆愷恺愾忾慄栗態态慍愠慘惨慚惭慟恸慣惯慤悫慪怄慫怂慮虑慳悭慶庆慺㥪慼戚慾欲憂忧憊惫憐怜憑凭憒愦憖慭憚惮憤愤憫悯憮怃憲宪憶忆懇恳應应懌怿懍懔懞蒙懟怼懣懑懤㤽懨恹懲惩懶懒懷怀懸悬懺忏懼惧懾慑戀恋戇戆戔戋戧戗戩戬戰战戱戯戲戏戶户扞捍拋抛拚拼挩捝挱挲挾挟捨舍捫扪捱挨捲卷掃扫掄抡掆㧏掗挜掙挣掛挂採采揀拣揚扬換换揮挥揯搄損损搖摇搗捣搧扇搵揾搶抢摑掴摜掼摟搂摯挚摳抠摶抟摺折摻掺撈捞撏挦撐撑撓挠撝㧑撟挢撣掸撥拨撫抚撲扑撳揿撻挞撾挝撿捡擁拥擄掳擇择擊击擋挡擓㧟擔担據据擠挤擡抬擣捣擬拟擯摈擰拧擱搁擲掷擴扩擷撷擺摆擻擞擼撸擽㧰擾扰攄摅攆撵攏拢攔拦攖撄攙搀攛撺攜携攝摄攢攒攣挛攤摊攪搅攬揽敎教敓敚敗败敘叙敵敌數数斂敛斃毙斆敩斕斓斬斩斷断於于旂旗旣既昇升時时晉晋晛𬀪晝昼暈晕暉晖暐𬀩暘旸暢畅暫暂曄晔曆历曇昙曉晓曏向曖暧曠旷曥𣆐曨昽曬晒書书會会朥𦛨朧胧朮术東东枴拐柵栅柺拐査查桱𣐕桿杆梔栀梘枧梜𬂩條条梟枭梲棁棄弃棊棋棖枨棗枣棟栋棡㭎棧栈棲栖棶梾椏桠椲㭏楊杨楓枫楨桢業业極极榘矩榦干榪杩榮荣榲榅榿桤構构槍枪槓杠槤梿槧椠槨椁槮椮槳桨槶椢槼椝樁桩樂乐樅枞樑梁樓楼標标樞枢樢㭤樣样樧榝樫㭴樳桪樸朴樹树樺桦樿椫橈桡橋桥機机橢椭橫横橯𣓿檁檩檉柽檔档檜桧檟槚檢检檣樯檮梼檯台檳槟檸柠檻槛櫃柜櫍𬃊櫓橹櫚榈櫛栉櫝椟櫞橼櫟栎櫥橱櫧槠櫨栌櫪枥櫫橥櫬榇櫱蘖櫳栊櫸榉櫻樱欄栏欅榉權权欏椤欒栾欓𣗋欖榄欞棂欽钦歎叹歐欧歟欤歡欢歲岁歷历歸归歿殁殘残殞殒殤殇殨㱮殫殚殭僵殮殓殯殡殰㱩殲歼殺杀殻壳殼壳毀毁毆殴毿毵氂牦氈毡氌氇氣气氫氢氬氩氳氲氾泛汎泛汙污決决沒没沖冲況况泝溯洩泄洶汹浹浃浿𬇙涇泾涗涚涼凉淒凄淚泪淥渌淨净淩凌淪沦淵渊淶涞淺浅渙涣減减渢沨渦涡測测渾浑湊凑湋𣲗湞浈湧涌湯汤溈沩準准溝沟溫温溮浉溳涢溼湿滄沧滅灭滌涤滎荥滙汇滬沪滯滞滲渗滷卤滸浒滻浐滾滚滿满漁渔漊溇漍𬇹漚沤漢汉漣涟漬渍漲涨漵溆漸渐漿浆潁颍潑泼潔洁潕𣲘潙沩潚㴋潛潜潤润潯浔潰溃潷滗潿涠澀涩澆浇澇涝澐沄澗涧澠渑澤泽澦滪澩泶澫𬇕澮浍澱淀澾㳠濁浊濃浓濄㳡濆𣸣濕湿濘泞濚溁濛蒙濜浕濟济濤涛濧㳔濫滥濰潍濱滨濺溅濼泺濾滤瀂澛瀅滢瀆渎瀇㲿瀉泻瀋沈瀏浏瀕濒瀘泸瀝沥瀟潇瀠潆瀦潴瀧泷瀨濑瀰弥瀲潋瀾澜灃沣灄滠灑洒灒𪷽灕漓灘滩灙𣺼灝灏灡㳕灣湾灤滦灧滟灩滟災灾為为烏乌烴烃無无煉炼煒炜煙烟煢茕煥焕煩烦煬炀煱㶽熅煴熒荧熗炝熰𬉼熱热熲颎熾炽燀𬊤燁烨燈灯燉炖燒烧燖𬊈燙烫燜焖營营燦灿燬毁燭烛燴烩燶㶶燻熏燼烬燾焘爍烁爐炉爛烂爭争爲为爺爷爾尔牀床牆墙牘牍牴抵牽牵犖荦犛牦犢犊犧牺狀状狹狭狽狈猙狰猶犹猻狲獁犸獃呆獄狱獅狮獎奖獨独獪狯獫猃獮狝獰狞獱㺍獲获獵猎獷犷獸兽獺獭獻献獼猕玀猡現现琱雕琺珐琿珲瑋玮瑒玚瑣琐瑤瑶瑩莹瑪玛瑲玱璉琏璊𫞩璕𬍤璗𬍡璡琎璣玑璦瑷璫珰璯㻅環环璵玙璸瑸璽玺璿璇瓅𬍛瓊琼瓏珑瓔璎瓚瓒瓛𤩽甌瓯甕瓮產产産产畝亩畢毕畫画異异畵画當当疇畴疊叠痙痉痠酸痾疴瘂痖瘋疯瘍疡瘓痪瘞瘗瘡疮瘧疟瘮瘆瘲疭瘺瘘瘻瘘療疗癆痨癇痫癉瘅癒愈癘疠癟瘪癡痴癢痒癤疖癥症癧疬癩癞癬癣癭瘿癮瘾癰痈癱瘫癲癫發发皁皂皚皑皰疱皸皲皺皱盃杯盜盗盞盏盡尽監监盤盘盧卢盪荡眞真眥眦眾众睍𪾢睏困睜睁睞睐瞘眍瞜䁖瞞瞒瞶瞆瞼睑矇蒙矓眬矚瞩矯矫硃朱硜硁硤硖硨砗硯砚碕埼碩硕碭砀碸砜確确碼码碽䂵磑硙磚砖磠硵磣碜磧碛磯矶磽硗磾䃅礄硚礎础礐𬒈礙碍礦矿礪砺礫砾礬矾礱砻祕秘祿禄禍祸禎祯禕祎禡祃禦御禪禅禮礼禰祢禱祷禿秃秈籼稅税稈秆稏䅉稜棱稟禀種种稱称穀谷穇䅟穌稣積积穎颖穠秾穡穑穢秽穩稳穫获穭穞窩窝窪洼窮穷窯窑窵窎窶窭窺窥竄窜竅窍竇窦竈灶竊窃竪竖競竞筆笔筍笋筧笕筴䇲箇个箋笺箏筝箚札節节範范築筑篋箧篔筼篠筿篢𬕂篤笃篩筛篳筚篸𥮾簀箦簍篓簑蓑簞箪簡简簣篑簫箫簹筜簽签簾帘籃篮籅𥫣籌筹籔䉤籙箓籛篯籜箨籟籁籠笼籤签籩笾籪簖籬篱籮箩籲吁粵粤糉粽糝糁糞粪糧粮糰团糲粝糴籴糶粜糹纟糾纠紀纪紂纣紃𬘓約约紅红紆纡紇纥紈纨紉纫紋纹納纳紐纽紓纾純纯紕纰紖纼紗纱紘纮紙纸級级紛纷紜纭紝纴紞𬘘紡纺紬䌷紮扎細细紱绂紲绁紳绅紵纻紹绍紺绀紼绋紿绐絀绌終终絃弦組组絅䌹絆绊絎绗結结絕绝絛绦絝绔絞绞絡络絢绚給给絨绒絪𬘡絰绖統统絲丝絳绛絶绝絹绢絺𫄨綁绑綃绡綄𬘫綆绠綈绨綉绣綌绤綎𬘩綏绥綐䌼綑捆經经綖𫄧綜综綝𬘭綞缍綠绿綡𫟅綢绸綣绻綧𬘯綪𬘬綫线綬绶維维綯绹綰绾綱纲網网綳绷綴缀綵彩綸纶綹绺綺绮綻绽綽绰綾绫綿绵緄绲緇缁緊紧緋绯緑绿緒绪緓绬緔绱緗缃緘缄緙缂線线緝缉緞缎締缔緡缗緣缘緦缌編编緩缓緬缅緯纬緱缑緲缈練练緶缏緹缇緻致緼缊縈萦縉缙縊缢縋缒縐绉縑缣縕缊縗缞縛缚縝缜縞缟縟缛縣县縧绦縫缝縭缡縮缩縯𬙂縱纵縲缧縳䌸縴纤縵缦縶絷縷缕縹缥總总績绩繃绷繅缫繆缪繒缯織织繕缮繚缭繞绕繡绣繢缋繩绳繪绘繫系繭茧繮缰繯缳繰缲繳缴繶𫄷繸䍁繹绎繻𦈡繼继繽缤繾缱繿䍀纁𫄸纆𬙊纇颣纈缬纊纩續续纍累纏缠纓缨纔才纕𬙋纖纤纘缵纜缆缽钵罃䓨罈坛罌罂罎坛罰罚罵骂罷罢羅罗羆罴羈羁羋芈羣群羥羟羨羡義义羶膻習习翫玩翬翚翹翘翽翙耬耧耮耢聖圣聞闻聯联聰聪聲声聳耸聵聩聶聂職职聹聍聽听聾聋肅肃脅胁脈脉脛胫脣唇脩修脫脱脹胀腎肾腖胨腡脶腦脑腫肿腳脚腸肠膃腽膕腘膚肤膞䏝膠胶膢𦝼膩腻膽胆膾脍膿脓臉脸臍脐臏膑臘腊臚胪臟脏臠脔臢臜臥卧臨临臺台與与興兴舉举舊旧舖铺舘馆艙舱艤舣艦舰艫舻艱艰艷艳芻刍苧苎茲兹荊荆莊庄莖茎莢荚莧苋華华菴庵菸烟萇苌萊莱萬万萴荝萵莴葉叶葒荭葤荮葦苇葯药葷荤蒍𫇭蒐搜蒓莼蒔莳蒕蒀蒞莅蒼苍蓀荪蓆席蓋盖蓮莲蓯苁蓴莼蓽荜蔄𬜬蔔卜蔘参蔞蒌蔣蒋蔥葱蔦茑蔭荫蔯𫈟蔿𫇭蕁荨蕆蒇蕎荞蕒荬蕓芸蕕莸蕘荛蕢蒉蕩荡蕪芜蕭萧蕷蓣薀蕰薈荟薊蓟薌芗薑姜薔蔷薘荙薟莶薦荐薩萨薳䓕薴苧薵䓓薹苔薺荠藍蓝藎荩藝艺藥药藪薮藭䓖藴蕴藶苈藹蔼藺蔺蘀萚蘄蕲蘆芦蘇苏蘊蕴蘋苹蘚藓蘞蔹蘟𦻕蘢茏蘭兰蘺蓠蘿萝虆蔂虉𬟁處处虛虚虜虏號号虧亏虯虬蛺蛱蛻蜕蜆蚬蝀𬟽蝕蚀蝟猬蝦虾蝨虱蝸蜗螄蛳螞蚂螢萤螮䗖螻蝼螿螀蟄蛰蟈蝈蟎螨蟣虮蟬蝉蟯蛲蟲虫蟳𫊻蟶蛏蟻蚁蠁蚃蠅蝇蠆虿蠍蝎蠐蛴蠑蝾蠔蚝蠟蜡蠣蛎蠨蟏蠱蛊蠶蚕蠻蛮衆众衊蔑術术衕同衚胡衛卫衝冲袞衮袷夹裊袅裏里補补裝装裡里製制複复褌裈褘袆褲裤褳裢褸褛褻亵襀𫌀襇裥襉裥襏袯襖袄襝裣襠裆襤褴襪袜襬摆襯衬襲袭襴襕覈核見见覎觃規规覓觅視视覘觇覡觋覥觍覦觎親亲覬觊覯觏覲觐覷觑覺觉覽览覿觌觀观觴觞觶觯觸触訁讠訂订訃讣計计訊讯訌讧討讨訏𬣙訐讦訒讱訓训訕讪訖讫託托記记訛讹訝讶訟讼訢䜣訣诀訥讷訩讻訪访設设許许訴诉訶诃診诊註注証证詀𧮪詁诂詆诋詎讵詐诈詒诒詔诏評评詖诐詗诇詘诎詛诅詝𬣞詞词詠咏詡诩詢询詣诣試试詩诗詪𬣳詫诧詬诟詭诡詮诠詰诘話话該该詳详詵诜詷𫍣詼诙詿诖誄诔誅诛誆诓誇夸誌志認认誑诳誒诶誕诞誘诱誚诮語语誠诚誡诫誣诬誤误誥诰誦诵誨诲說说説说誰谁課课誶谇誹诽誼谊誾訚調调諂谄諄谆談谈諉诿請请諍诤諏诹諑诼諒谅諓𬣡論论諗谂諛谀諜谍諝谞諞谝諟𬤊諡谥諢诨諤谔諦谛諧谐諫谏諭谕諮咨諱讳諲𬤇諳谙諴𫍯諶谌諷讽諸诸諺谚諼谖諾诺謀谋謁谒謂谓謄誊謅诌謊谎謎谜謏𫍲謐谧謔谑謖谡謗谤謙谦謚谥講讲謝谢謠谣謡谣謨谟謫谪謬谬謭谫謳讴謹谨謾谩譁哗證证譎谲譏讥譓𬤝譖谮識识譙谯譚谭譜谱譞𫍽譟噪譫谵譭毁譯译議议譴谴護护譸诪譽誉譾谫讀读讅谉變变讋詟讌䜩讎雠讒谗讓让讕谰讖谶讚赞讜谠讞谳谿溪豈岂豎竖豐丰豔艳豬猪豶豮貍狸貓猫貙䝙貝贝貞贞貟贠負负財财貢贡貧贫貨货販贩貪贪貫贯責责貯贮貰贳貲赀貳贰貴贵貶贬買买貸贷貺贶費费貼贴貽贻貿贸賀贺賁贲賂赂賃赁賄贿賅赅資资賈贾賊贼賑赈賒赊賓宾賕赇賙赒賚赉賜赐賞赏賠赔賡赓賢贤賣卖賤贱賦赋賧赕質质賫赍賬账賭赌賰䞐賴赖賵赗賺赚賻赙購购賽赛賾赜贄贽贅赘贇赟贈赠贊赞贋赝贍赡贏赢贐赆贓赃贔赑贖赎贗赝贛赣贜赃赬赪趕赶趙赵趨趋趲趱跡迹踐践踰逾踴踊蹌跄蹕跸蹟迹蹠跖蹣蹒蹤踪蹺跷躂跶躉趸躊踌躋跻躍跃躎䟢躑踯躒跞躓踬躕蹰躚跹躡蹑躥蹿躦躜躪躏軀躯車车軋轧軌轨軍军軏𫐄軑轪軒轩軔轫軛轭軝𬨂軟软軤轷軫轸軲轱軸轴軹轵軺轺軻轲軼轶軾轼較较輄𨐈輅辂輇辁輈辀載载輊轾輋𪨶輒辄輓挽輔辅輕轻輗𫐐輛辆輜辎輝辉輞辋輟辍輥辊輦辇輩辈輪轮輬辌輮𫐓輯辑輳辏輶𬨎輸输輻辐輼辒輾辗輿舆轀辒轂毂轄辖轅辕轆辘轉转轍辙轎轿轔辚轟轰轡辔轢轹轤轳辦办辭辞辮辫辯辩農农迴回逕径這这連连週周進进遊游運运過过達达違违遙遥遜逊遞递遠远遡溯適适遲迟遶绕遷迁選选遺遗遼辽邁迈還还邇迩邊边邏逻邐逦郟郏郵邮鄆郓鄉乡鄒邹鄔邬鄖郧鄧邓鄩𬩽鄭郑鄰邻鄲郸鄳𫑡鄴邺鄶郐鄺邝酇酂酈郦醃腌醖酝醜丑醞酝醟蒏醣糖醫医醬酱醱酦醲𬪩釀酿釁衅釃酾釅酽釋释釐厘釒钅釓钆釔钇釕钌釗钊釘钉釙钋針针釣钓釤钐釦扣釧钏釩钒釴𬬩釵钗釷钍釹钕釺钎釾䥺釿𬬱鈀钯鈁钫鈃钘鈄钭鈅钥鈇𫓧鈈钚鈉钠鈍钝鈎钩鈐钤鈑钣鈒钑鈔钞鈕钮鈞钧鈡钟鈣钙鈥钬鈦钛鈧钪鈮铌鈰铈鈳钶鈴铃鈷钴鈸钹鈹铍鈺钰鈽钸鈾铀鈿钿鉀钾鉅巨鉆钻鉈铊鉉铉鉊𬬿鉋铇鉍铋鉑铂鉕钷鉗钳鉚铆鉛铅鉝𫟷鉞钺鉢钵鉤钩鉥𬬸鉦钲鉧𬭁鉬钼鉭钽鉮𬬹鉳锫鉶铏鉷𫟹鉸铰鉺铒鉻铬鉿铪銀银銃铳銅铜銈𫓯銍铚銑铣銓铨銖铢銘铭銚铫銛铦銜衔銠铑銣铷銥铱銦铟銨铵銩铥銪铕銫铯銬铐銱铞銳锐銶𨱇銷销銹锈銻锑銼锉鋁铝鋃锒鋅锌鋇钡鋌铤鋏铗鋐𬭎鋒锋鋗𫓶鋙铻鋝锊鋟锓鋣铘鋤锄鋥锃鋦锔鋨锇鋩铓鋪铺鋭锐鋮铖鋯锆鋰锂鋱铽鋶锍鋸锯鋹𬬮鋼钢錀𬬭錁锞錄录錆锖錇锫錈锩錏铔錐锥錒锕錕锟錘锤錙锱錚铮錛锛錞𬭚錟锬錠锭錡锜錢钱錤𫓹錦锦錨锚錩锠錫锡錮锢錯错録录錳锰錶表錸铼錼镎鍀锝鍁锨鍃锪鍅钫鍆钔鍇锴鍈锳鍊炼鍋锅鍍镀鍔锷鍘铡鍚钖鍛锻鍠锽鍤锸鍥锲鍩锘鍬锹鍭𬭤鍰锾鍵键鍶锶鍺锗鍼针鍾钟鎂镁鎄锿鎇镅鎊镑鎌镰鎓𬭩鎔镕鎖锁鎘镉鎚锤鎛镈鎝𨱏鎡镃鎢钨鎣蓥鎦镏鎧铠鎩铩鎪锼鎬镐鎭镇鎮镇鎰镒鎲镋鎳镍鎵镓鎶鿔鎸镌鎿镎鏃镞鏇旋鏈链鏌镆鏍镙鏏𬭬鏐镠鏑镝鏗铿鏘锵鏜镗鏝镘鏞镛鏟铲鏡镜鏢镖鏤镂鏨錾鏰镚鏵铧鏷镤鏹镪鏺䥽鏻𬭸鏽锈鐃铙鐄𨱑鐇𫔍鐋铴鐍𫔎鐏𨱔鐐镣鐒铹鐓镦鐔镡鐘钟鐙镫鐝镢鐠镨鐥䦅鐦锎鐧锏鐨镄鐩𬭼鐫镌鐮镰鐯䦃鐲镯鐳镭鐵铁鐶镮鐸铎鐺铛鐽𫟼鐿镱鑄铸鑊镬鑌镔鑑鉴鑒鉴鑔镲鑕锧鑞镴鑠铄鑣镳鑥镥鑪𬬻鑭镧鑰钥鑱镵鑲镶鑷镊鑹镩鑼锣鑽钻鑾銮鑿凿钁镢钂镋長长門门閂闩閃闪閆闫閈闬閉闭開开閌闶閎闳閏闰閑闲閒闲間间閔闵閘闸閡阂閣阁閤合閥阀閨闺閩闽閫阃閬阆閭闾閱阅閲阅閶阊閹阉閻阎閼阏閽阍閾阈閿阌闃阒闆板闇暗闈闱闉𬮱闊阔闋阕闌阑闍阇闐阗闑𫔶闒阘闓闿闔阖闕阙闖闯關关闞阚闠阓闡阐闢辟闤阛闥闼陘陉陝陕陞升陣阵陰阴陳陈陸陆陽阳隉陧隊队階阶隑𬮿隕陨際际隤𬯎隨随險险隮𬯀隯陦隱隐隴陇隸隶隻只雋隽雖虽雙双雛雏雜杂雞鸡離离難难雲云電电霑沾霢霡霧雾霽霁靂雳靄霭靆叇靈灵靉叆靚靓靜静靝靔靦腼靨靥鞏巩鞝绱鞦秋鞽鞒韁缰韃鞑韆千韉鞯韋韦韌韧韍韨韓韩韙韪韜韬韝鞲韞韫韻韵響响頁页頂顶頃顷項项順顺頇顸須须頊顼頌颂頍𫠆頎颀頏颃預预頑顽頒颁頓顿頔𬱖頗颇領领頜颌頠𬱟頡颉頤颐頦颏頫𫖯頭头頮颒頰颊頲颋頴颕頵𫖳頷颔頸颈頹颓頻频頽颓顆颗題题額额顎颚顏颜顒颙顓颛顔颜顗𫖮願愿顙颡顛颠類类顢颟顥颢顧顾顫颤顬颥顯显顰颦顱颅顳颞顴颧風风颭飐颮飑颯飒颱台颳刮颶飓颸飔颺飏颻飖颼飕飀飗飄飘飆飙飈飚飛飞飠饣飢饥飣饤飥饦飩饨飪饪飫饫飭饬飯饭飱飧飲饮飴饴飼饲飽饱飾饰飿饳餃饺餄饸餅饼餈糍餉饷養养餌饵餎饹餏饻餑饽餒馁餓饿餕馂餖饾餗𫗧餘余餚肴餛馄餜馃餞饯餡馅館馆餬糊餱糇餳饧餵喂餶馉餷馇餸𩠌餺馎餼饩餾馏餿馊饁馌饃馍饅馒饈馐饉馑饊馓饋馈饌馔饑饥饒饶饗飨饘𫗴饜餍饞馋饢馕馬马馭驭馮冯馱驮馳驰馴驯馹驲馼𫘜駁驳駃𫘝駉𬳶駐驻駑驽駒驹駓𬳵駔驵駕驾駘骀駙驸駛驶駝驼駟驷駡骂駢骈駪𬳽駭骇駰骃駱骆駸骎駼𬳿駿骏騁骋騂骍騄𫘧騅骓騊𫘦騌骔騍骒騎骑騏骐騑𬴂騖骛騙骗騞𬴃騠𫘨騤骙騧䯄騫骞騭骘騮骝騰腾騱𫘬騵𫘪騶驺騷骚騸骟騾骡驀蓦驁骜驂骖驃骠驄骢驅驱驊骅驌骕驍骁驎𬴊驏骣驕骄驗验驚惊驛驿驟骤驢驴驤骧驥骥驦骦驪骊驫骉骯肮髏髅髒脏體体髕髌髖髋髮发鬆松鬍胡鬚须鬢鬓鬥斗鬧闹鬨哄鬩阋鬮阄鬱郁鬹鬶魎魉魘魇魚鱼魛鱽魟𫚉魢鱾魨鲀魯鲁魴鲂魷鱿魺鲄鮀𬶍鮁鲅鮃鲆鮆𫚖鮈𬶋鮊鲌鮋鲉鮍鲏鮎鲇鮐鲐鮑鲍鮒鲋鮓鲊鮚鲒鮜鲘鮝鲞鮞鲕鮟𩽾鮠𬶏鮡𬶐鮣䲟鮦鲖鮪鲔鮫鲛鮭鲑鮮鲜鮳鲓鮶鲪鮸𩾃鮺鲝鯀鲧鯁鲠鯇鲩鯉鲤鯊鲨鯒鲬鯔鲻鯕鲯鯖鲭鯗鲞鯛鲷鯝鲴鯡鲱鯢鲵鯤鲲鯧鲳鯨鲸鯪鲮鯫鲰鯰鲶鯴鲺鯷鳀鯻𬶟鯽鲫鯿鳊鰁鳈鰂鲗鰃鳂鰆䲠鰈鲽鰉鳇鰊𬶠鰌䲡鰍鳅鰏鲾鰐鳄鰒鳆鰓鳃鰛鳁鰜鳒鰟鳑鰠鳋鰣鲥鰤𫚕鰥鳏鰧䲢鰨鳎鰩鳐鰭鳍鰮鳁鰱鲢鰲鳌鰳鳓鰵鳘鰶𬶭鰷鲦鰹鲣鰺鲹鰻鳗鰼鳛鰾鳔鱀𬶨鱂鳉鱅鳙鱇𩾌鱈鳕鱉鳖鱒鳟鱔鳝鱖鳜鱗鳞鱘鲟鱚𬶮鱝鲼鱟鲎鱠鲙鱣鳣鱤鳡鱧鳢鱨鲿鱭鲚鱯鳠鱲𫚭鱷鳄鱸鲈鱺鲡鳥鸟鳧凫鳩鸠鳬凫鳲鸤鳳凤鳴鸣鳶鸢鳾䴓鴆鸩鴇鸨鴉鸦鴒鸰鴕鸵鴛鸳鴝鸲鴞鸮鴟鸱鴣鸪鴦鸯鴨鸭鴯鸸鴰鸹鴴鸻鴷䴕鴻鸿鴿鸽鵁䴔鵂鸺鵃鸼鵏𬷕鵐鹀鵑鹃鵒鹆鵓鹁鵜鹈鵝鹅鵟𫛭鵠鹄鵡鹉鵪鹌鵬鹏鵮鹐鵯鹎鵰雕鵲鹊鵷鹓鵾鹍鶄䴖鶇鸫鶉鹑鶊鹒鶓鹋鶖鹙鶘鹕鶚鹗鶠𬸘鶡鹖鶥鹛鶩鹜鶪䴗鶬鸧鶯莺鶱𬸣鶲鹟鶴鹤鶹鹠鶺鹡鶻鹘鶼鹣鶿鹚鷀鹚鷁鹢鷂鹞鷄鸡鷉䴘鷊鹝鷓鹧鷖鹥鷗鸥鷙鸷鷚鹨鷟𬸦鷥鸶鷦鹪鷫鹔鷭𬸪鷯鹩鷲鹫鷳鹇鷴鹇鷸鹬鷹鹰鷺鹭鷽鸴鸂㶉鸇鹯鸊䴙鸌鹱鸏鹲鸑𬸚鸕鸬鸘鹴鸚鹦鸛鹳鸝鹂鸞鸾鹵卤鹹咸鹺鹾鹼碱鹽盐麗丽麥麦麩麸麪面麫面麬𤿲麯曲麳𪎌麴曲麵面麼么麽么黃黄黌黉點点黨党黲黪黴霉黶黡黷黩黽黾黿鼋鼂鼌鼉鼍鼕冬鼴鼹齊齐齋斋齎赍齏齑齒齿齔龀齕龁齗龂齘𬹼齙龅齜龇齟龃齠龆齡龄齣出齦龈齧啮齪龊齬龉齮𬺈齯𫠜齲龋齶腭齷龌齼𬺓龍龙龎厐龐庞龑䶮龔龚龕龛龜龟鿁䜤鿓鿒𠁞𠀾𠗣㓆𡃕𠴛𡅏𠲥𡑍𫭼𡑭𡋗𡓾𡋀𡔖𡍣𡞵㛟𡠹㛿𡢃㛠𡮉𡭜𡮣𡭬𡳳𡳃𡻕岁𡾱㟜𢣚𢘝𢶫𢫞𢹿𢬦𣈶暅𣙎㭣𣞻𣘓𣠩𣞎𣠲𣑶𣯶毶𣾷㳢𤁣𣺽𤅶𣷷𤓩𤊰𤪺㻘𤫩㻏𤳸𤳄𥊝𥅿𥌃𥅘𥕥𥐰𥖅𥐯𥗽𬒗𥢢䅪𥸠𥮋𥼽𥹥𦘧𡳒𦣎𦟗𦪙䑽𧜗䘞𧜵䙊𧝞䘛𧟀𧝧𧩙䜥𧵳䞌𧶧䞎𨊰䢀𨊸䢁𨋢䢂𨤻𨤰𨦫䦀𨧀𬭊𨧜䦁𨨏𬭛𨭆𬭶𨭎𬭳𨯅䥿𩞯䭪𩠴𩠠𩣑䯃𩶘䲞𰻞𰻝著着";
const phrases = "一坏 一坯|一目瞭然 一目了然|七逕 七迳|上逕 上迳|上鍊 上链|不可貲計 不可赀計|不瞭解 不了解|么麼 幺麽|么麽 幺麽|九逕山 九迳山|乾乾淨淨 干干净净|乾乾脆脆 干干脆脆|乾佑縣 乾佑县|乾元 乾元|乾卦 乾卦|乾嘉 乾嘉|乾圖 乾图|乾坤 乾坤|乾坤一擲 乾坤一掷|乾坤再造 乾坤再造|乾坤大挪移 乾坤大挪移|乾宅 乾宅|乾安縣 乾安县|乾安鎮 乾安镇|乾州 乾州|乾斷 乾断|乾斷食 干断食|乾旦 乾旦|乾曜 乾曜|乾清宮 乾清宫|乾盛世 乾盛世|乾紅 干红|乾綱 乾纲|乾縣 乾县|乾象 乾象|乾造 乾造|乾道 乾道|乾闥婆 乾闼婆|乾陵 乾陵|乾隆 乾隆|乾隆年間 乾隆年间|乾隆皇帝 乾隆皇帝|二噁英 二𫫇英|仇讎 仇雠|以免藉口 以免借口|以功覆過 以功覆过|任筆沈詩 任笔沈诗|侔德覆載 侔德覆载|傢俱 家具|傷亡枕藉 伤亡枕藉|允祕 允祕|八濛山 八濛山|其陰多蒐 其阴多蒐|凌藉 凌借|出醜狼藉 出丑狼藉|函覆 函复|剋架 剋架|剋毒 剋毒|千鍾粟 千锺粟|南氾 南氾|南逕 南迳|反反覆覆 反反复复|反覆 反复|反覆思維 反复思维|反覆思量 反复思量|反覆性 反复性|名覆金甌 名复金瓯|吳祕 吴祕|吳育昇 吴育昇|哪吒 哪吒|回覆 回复|土坏 土坯|坏土 坯土|坏子 坯子|坏布 坯布|坏戶 坯户|墨沈沈 墨沉沉|壺裏乾坤 壶里乾坤|大目乾連冥間救母變文 大目乾连冥间救母变文|宫商角徵羽 宫商角徵羽|射覆 射覆|尼乾子 尼乾子|尼乾陀 尼乾陀|年釐 年釐|幺麼 幺麽|幺麼小丑 幺麽小丑|幺麼小醜 幺麽小丑|康乾 康乾|張昇 张昇|張法乾 张法乾|彷彿 仿佛|彷徨 彷徨|徐胤昇 徐胤昇|復甦 复苏|徵弦 徵弦|徵絃 徵弦|徵羽摩柯 徵羽摩柯|徵聲 徵声|徵調 徵调|徵音 徵音|情有獨鍾 情有独钟|想像 想像|意志消沈 意志消沉|慰藉 慰藉|慰藉着 慰藉着|憑藉 凭借|憑藉着 凭借着|懷釐 怀釐|成甦 成甦|所費不貲 所费不赀|手鍊 手链|打坏 打坯|扞格 扞格|扭轉乾坤 扭转乾坤|批覆 批复|找藉口 找借口|折戟沈沙 折戟沉沙|折戟沈河 折戟沉河|拉坏 拉坯|拉鍊 拉链|拉鍊工程 拉链工程|拜覆 拜复|挨剋 挨剋|捏坏 捏坯|擊沈 击沉|據瞭解 据了解|文錦覆阱 文锦覆阱|於世成 於世成|於乎 於乎|於仲完 於仲完|於倫 於伦|於其一 於其一|於則 於则|於勇明 於勇明|於呼哀哉 於呼哀哉|於單 於单|於坦 於坦|於崇文 於崇文|於忠祥 於忠祥|於惟一 於惟一|於戲 於戏|於敖 於敖|於梨華 於梨华|於清言 於清言|於潛 於潜|於琳 於琳|於穆 於穆|於竹屋 於竹屋|於菟 於菟|於邑 於邑|於陵子 於陵子|旋乾轉坤 旋乾转坤|旋轉乾坤 旋转乾坤|旋轉乾坤之力 旋转乾坤之力|明瞭 明了|明覆 明复|昏沈 昏沉|春蒐 春蒐|春釐 春釐|暗沈沈 暗沉沉|書中自有千鍾粟 书中自有千锺粟|有序 有序|朝乾夕惕 朝乾夕惕|木吒 木吒|李乾德 李乾德|李昇 李昇|李昇勳 李昇勋|李澤鉅 李泽钜|李祕 李祕|李鍊福 李链福|李鍾郁 李锺郁|束脩 束脩|東氾 东氾|林甦 林甦|校讎 校雠|梁昇卿 梁昇卿|梁章鉅 梁章钜|楊甦棣 杨甦棣|楊聯陞 杨联陞|樊於期 樊於期|橡椀 橡椀|死氣沈沈 死气沉沉|段脩 段脩|毛坏 毛坯|水逕 水迳|氾勝之 氾胜之|氾南 氾南|氾國 氾国|氾水 氾水|沈下 沉下|沈不住氣 沉不住气|沈住氣 沉住气|沈冤 沉冤|沈厚 沉厚|沈吟 沉吟|沈寂 沉寂|沈得住氣 沉得住气|沈思 沉思|沈思往事 沉思往事|沈悶 沉闷|沈沒 沉没|沈沒成本 沉没成本|沈浮 沉浮|沈浸 沉浸|沈浸於 沉浸于|沈淪 沉沦|沈湎 沉湎|沈湎酒色 沉湎酒色|沈溺 沉溺|沈滯 沉滞|沈滯性 沉滞性|沈澱 沉淀|沈澱出來 沉淀出来|沈澱劑 沉淀剂|沈澱法 沉淀法|沈澱物 沉淀物|沈濁 沉浊|沈甸甸 沉甸甸|沈痛 沉痛|沈痼 沉痼|沈痾 沉疴|沈睡 沉睡|沈睡不醒 沉睡不醒|沈砂池 沉砂池|沈積 沉积|沈積岩 沉积岩|沈積石 沉积石|沈筒 沉筒|沈船 沉船|沈落 沉落|沈詩任筆 沈诗任笔|沈迷 沉迷|沈迷不醒 沉迷不醒|沈醉 沉醉|沈重 沉重|沈降 沉降|沈陷 沉陷|沈靜 沉静|沈靜下來 沉静下来|沈香 沉香|沈鬱 沉郁|沈魚落雁 沉鱼落雁|沈默 沉默|沈默不語 沉默不语|沈默寡言 沉默寡言|沙逕 沙迳|河逕 河迳|流徵 流徵|浪蕩乾坤 浪荡乾坤|浮沈 浮沉|海哩 海里|深沈 深沉|深沈不露 深沉不露|溫昇豪 温昇豪|滑藉 滑借|烏昇 乌昇|烏沈沈 乌沉沉|烏逕 乌迳|無序 无序|狐藉虎威 狐借虎威|王彥昇 王彦昇|珍珠項鍊 珍珠项链|甚鉅 甚钜|甦生 苏生|甦醒 苏醒|申昇勳 申昇勋|申覆 申复|畢昇 毕昇|發覆 发覆|盧象昇 卢象昇|目劄 目劄|瞭哨 瞭哨|瞭如 了如|瞭如指掌 了如指掌|瞭望 瞭望|瞭然 了然|瞭然於心 了然于心|瞭若指掌 了若指掌|瞭解 了解|瞭解到 了解到|破釜沈舟 破釜沉舟|磚坏 砖坯|示覆 示复|社逕 社迳|祕丕笈 祕丕笈|祕彭祖 祕彭祖|祕瓊 祕琼|祝釐 祝釐|神祇 神祇|稟覆 禀复|竺乾 竺乾|答覆 答复|篤麼 笃麽|簡單明瞭 简单明了|籌畫 筹划|素藉 素借|老態龍鍾 老态龙钟|耳沈 耳沉|肉脩 肉脩|肘手鍊足 肘手链足|胤祕 胤祕|脩敬 脩敬|脩炳 脩炳|脩脡 脩脡|脩脯 脩脯|脩金 脩金|脫坏 脱坯|腶脩 腶脩|英哩 英里|茅蒐 茅蒐|茵藉 茵借|萬鍾 万锺|落雁沈魚 落雁沉鱼|蒐于紅 蒐于红|蒐於紅 蒐于红|蒐狩 蒐狩|蒐獮 蒐狝|蒐獵 蒐猎|蒐田 蒐田|蒐畋 蒐畋|蒐苗 蒐苗|蒜薹 蒜薹|蔣昇 蒋昇|蕓薹 芸薹|蕩覆 荡覆|蕭乾 萧乾|藉代 借代|藉以 借以|藉助 借助|藉助於 借助于|藉卉 借卉|藉口 借口|藉喻 借喻|藉寇兵 借寇兵|藉寇兵齎盜糧 借寇兵赍盗粮|藉手 借手|藉據 借据|藉故 借故|藉故推辭 借故推辞|藉方 借方|藉條 借条|藉槁 借槁|藉機 借机|藉此 借此|藉此機會 借此机会|藉甚 借甚|藉由 借由|藉着 借着|藉端 借端|藉端生事 借端生事|藉箸代籌 借箸代筹|藉草枕塊 借草枕块|藉藉 藉藉|藉藉无名 藉藉无名|藉詞 借词|藉讀 借读|藉資 借资|衹得 只得|衹見樹木 只见树木|衹見樹木不見森林 只见树木不见森林|袁祕 袁祕|袖裏乾坤 袖里乾坤|袷袢 袷袢|製坏 制坯|覆上 覆上|覆住 覆住|覆信 复信|覆冒 覆冒|覆呈 复呈|覆命 复命|覆墓 复墓|覆宗 覆宗|覆帳 复帐|覆幬 覆帱|覆成 覆成|覆按 复按|覆文 复文|覆杯 覆杯|覆校 复校|覆瓿 覆瓿|覆盂 覆盂|覆盆 覆盆|覆盆子 覆盆子|覆盤 覆盘|覆育 覆育|覆蕉尋鹿 覆蕉寻鹿|覆逆 覆逆|覆醢 覆醢|覆醬瓿 覆酱瓿|覆電 复电|覆露 覆露|覆鹿尋蕉 覆鹿寻蕉|覆鹿遺蕉 覆鹿遗蕉|覆鼎 覆鼎|見覆 见复|角徵 角徵|角徵羽 角徵羽|計畫 计划|許甦魂 许甦魂|變徵 变徵|變徵之聲 变徵之声|變徵之音 变徵之音|讎定 雠定|谿工 谿工|貂覆額 貂覆额|買臣覆水 买臣覆水|赤石逕 赤石迳|踅門瞭戶 踅门了户|躪藉 躏借|載沈載浮 载沉载浮|載浮載沈 载浮载沉|辛祕 辛祕|逆釐 逆釐|逕口 迳口|逕聯 迳联|逕頭 迳头|郭子乾 郭子乾|酒逢知己千鍾少 酒逢知己千锺少|醞藉 酝借|重覆 重复|金吒 金吒|金昇玟 金昇玟|金鍊 金链|鈞覆 钧复|鉅子 钜子|鉅萬 钜万|鉅防 钜防|鉸鍊 铰链|銀鍊 银链|鋼坏 钢坯|錢鍾書 钱锺书|鍊墜 链坠|鍊子 链子|鍊形 链形|鍊條 链条|鍊錘 链锤|鍊鎖 链锁|鍛鍾 锻锺|鍾繇 锺繇|鍾萬梅 锺万梅|鍾重發 锺重发|鍾鍛 锺锻|鍾馗 锺馗|鎖鍊 锁链|鐵鍊 铁链|鑽石項鍊 钻石项链|鑿坏 凿坯|閻鶴昇 阎鹤昇|陰沈 阴沉|陰沈沈 阴沉沉|陰陰沈沈 阴阴沉沉|陳志昇 陈志昇|陳昇 陈昇|陳甦 陈甦|陶坏 陶坯|雁杳魚沈 雁杳鱼沉|雖覆能復 虽覆能复|電覆 电复|露覆 露覆|韓昇延 韩昇延|韓甦 韩甦|項鍊 项链|頗覆 颇覆|頸鍊 颈链|顛乾倒坤 颠乾倒坤|顛倒乾坤 颠倒乾坤|顧藉 顾借|馮甦 冯甦|魏徵 魏徵|魚沈雁杳 鱼沉雁杳|麪坏兒 面坯儿|麼些族 麽些族|黃甦 黄甦|黃鍾公 黄锺公|黑沈沈 黑沉沉|龍鍾 龙钟|龔昇 龚昇|合著 合著|合著者 合著者|名著 名著|巨著 巨著|待著 待着|惡名昭著 恶名昭著|恶名昭著 恶名昭著|昭著 昭著|著作 著作|著名 著名|著式 著式|著志 著志|著於 著于|著于 著于|著書 著书|著书 著书|著白 著白|著稱 著称|著称 著称|著稱於世 著称于世|著称于世 著称于世|著者 著者|著述 著述|著錄 著录|著录 著录|鉅著 巨著|顯著 显著|显著 显著|顯著標志 显著标志|显著标志 显著标志|鴻篇鉅著 鸿篇巨著|鸿篇巨著 鸿篇巨著|原著 原著|專著 专著|专著 专著|譯著 译著|译著 译著|土著 土著|編著 编著|编著 编著|論著 论著|论著 论著|著文 著文|著有 著有|卓著 卓著";

export { createLyricsRetries, lyricsExpired, characters, phrases, displayLyrics, displayPlain, adoptByCaptions, comparisonLines, automaticSubtitle, captionOrigin, chineseSubtitle, choiceId, createSubtitleSession, languageKey, lyricsSourceKey, lyricsSources, pairTranslations, subtitleLines, subtitleRestricted, textLanguage, translateLyrics };
export type { PreparedCaptions, SongHint };
