type TrackInput = Partial<CommandContract.SearchVideo & CommandContract.TrackSnapshot>;

const MATH_ALPHANUMERIC_RE = /[\u{1D400}-\u{1D7FF}]/gu;

function normalizeDisplayTitle(value: string): string {
  return value ? value.replace(MATH_ALPHANUMERIC_RE, ch => ch.normalize("NFKC")) : "";
}

// 保留视频原标题供歌词识别，仅在曲名展示处移除独立的 MV 标签。
const mvLabel = /(?:官方\s*mv版?|(?<![a-z0-9_])(?:(?:official\s*)?mv版?|official\s+music\s+video))(?![a-z0-9_])/iu;
function stripMvLabel(value: string): string {
  const title = normalizeDisplayTitle(value);
  if (!mvLabel.test(title)) return title;
  const stripped = title.replace(mvLabel, "").replace(/【\s*】|\[\s*\]|\(\s*\)|（\s*）/gu, "").trim()
    .replace(/^[-|｜·—]\s*|\s*[-|｜·—]$/gu, "");
  return stripped || title;
}

const tagGroups = {
  "Hi-Res": ["hi-res", "hires", "hi-res无损"],
  "4K": ["4k", "4k60fps", "4k 60fps", "4k超清", "4k修复", "4k修复版", "4k超清人声立体声", "8k", "hdr"],
  "无损": ["无损", "无损音质", "高音质", "臻品母带", "flac", "杜比全景声", "立体声"],
  "歌词": ["动态歌词", "滚动歌词", "歌词版", "中日字幕", "中文字幕", "双语字幕"],
  "MV": ["官方mv", "4k官方mv", "official mv", "official video", "official music video", "mv", "完整版mv"],
  "纯享": ["纯享", "纯享版", "完整版"],
};
const tagWords = Object.entries(tagGroups).flatMap(([tag, words]) => words.map(word => ({ word, tag })))
  .sort((a, b) => b.word.length - a.word.length);

function blockTags(block: string) {
  let rest = block.slice(1, -1).normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
  const tags: string[] = [];
  while (rest) {
    const match = tagWords.find(({ word }) => rest.startsWith(word) && /^(?:$|[ /·|])/.test(rest.slice(word.length)));
    if (!match) return [];
    tags.push(match.tag);
    rest = rest.slice(match.word.length);
    if (rest && !/^ *(?:[/·|] *)?[^ /·|]/.test(rest)) return [];
    rest = rest.replace(/^ *(?:[/·|] *)?/, "");
  }
  return tags;
}

const edgeBlock = /【[^【】\[\]（）()]*】|\[[^【】\[\]（）()]*\]|（[^【】\[\]（）()]*）|\([^【】\[\]（）()]*\)/gu;

function splitTitleTags(rawTitle: string): Readonly<{ title: string; tags: readonly string[] }> {
  const displayRaw = normalizeDisplayTitle(rawTitle);
  let title = displayRaw.trim();
  const leading: string[] = [], trailing: string[] = [];
  const blocks = [...title.matchAll(edgeBlock)];
  for (const match of blocks) {
    if (!title.startsWith(match[0])) break;
    const tags = blockTags(match[0]);
    if (!tags.length) break;
    leading.push(...tags);
    title = title.slice(match[0].length).trimStart();
  }
  if (leading.length) title = title.replace(/^[|｜丨·\s]+/u, "");
  let bare = false;
  while (title) {
    const tail = title.match(/\s+(hi-res|4k(?:60fps)?)$/i);
    if (tail) {
      bare = true;
      trailing.unshift(tail[1].toLowerCase() === "hi-res" ? "Hi-Res" : "4K");
      title = title.slice(0, tail.index).trimEnd();
      continue;
    }
    const block = blocks.pop()?.[0];
    if (!block || !title.endsWith(block)) break;
    const tags = blockTags(block);
    if (!tags.length) break;
    trailing.unshift(...tags);
    title = title.slice(0, -block.length).trimEnd();
  }
  const song = stripMvLabel(title);
  if (song !== title) {
    title = song;
    trailing.push("MV");
  }
  let tags = [...new Set([...leading, ...trailing])].slice(0, 2);
  if ((bare && [...title].length < 2) || !/[\p{L}\p{N}]/u.test(title.replace(edgeBlock, ""))) {
    title = displayRaw;
    tags = [];
  }
  return { title, tags };
}

// 列表、队列、搜索、首页和弹窗统一显示的完整标题：只去首尾音画标签与 MV 标签，不拆歌手。
function displaySongTitle(value: string): string {
  return splitTitleTags(value).title;
}

// 播放中的歌名只有把握时才拆成歌名与歌手，拆不准就用完整标题，避免把歌手当成歌名。
type LocalTrackIdentityInput = {
  title: string;
  uploader?: string;
  musicMetadata?: { readonly title?: string; readonly artist?: string } | null;
  isMultiPage?: boolean;
};
type LocalTrackIdentity = { title: string; artist: string; source: "metadata" | "parsed" | "raw" };

const EDGE_MARKERS_RE = /^[\s\-—–|｜丨/／:：·•~～]+|[\s\-—–|｜丨/／:：·•~～]+$/gu;
const LEADING_SEQ_RE = /^\d{1,3}\s*[.、．]\s*/u;
const BRACKET_BLOCK_RE = /【[^【】]*】|\[[^\[\]]*\]|『[^『』]*』|「[^「」]*」|（[^（）]*）|\([^()]*\)/gu;
const NOISE_ATOM_RE = /^(?:4k|8k|1080p|60fps|120fps|hdr|hi-?res|flac|mp3|320k|dts|dolby|atmos|5\.1(?:声道)?|声道|环绕|全景声|杜比|无损(?:音质)?|高音质|音质|画质|臻品(?:母带)?|母带|立体声|人声|超清|高清|蓝光|修复版?|官方|official|mv版?|video|audio|music|lyrics?|动态歌词|滚动歌词|歌词版?|歌词|中字|中文字幕|中英(?:字幕)?|中日(?:字幕)?|双语(?:字幕)?|字幕|纯享版?|完整版?|试听|试音|音频|音频可视化|可视化|纯音乐|bgm|单曲|精选|动态鼓谱|空耳教学|20\d{2}|19\d{2})$/iu;
const STRONG_NOISE_RE = /(?:dts|dolby|atmos|hi-?res|无损|高音质|动态歌词|滚动歌词|官方\s*mv|official\s*(?:mv|video|audio|music\s*video|lyrics?)|中文字幕|中英字幕|中日字幕|双语字幕|4k\s*60fps|5\.1声道|杜比环绕|全景声|音频可视化|纯享版|空耳教学|动态鼓谱)/iu;
const TRAILING_NOISE_RE = /(?:\s*(?:官方\s*mv版?|official\s*(?:music\s*video|mv|video|audio)|4k(?:60fps|超清|纯享|修复版?)?|hi-?res(?:无损)?|无损音质|高音质版?|320k高音质版?|完整版|纯享版|动态歌词|滚动歌词|歌词版|中英字幕|中文字幕|双语字幕|动态鼓谱|空耳教学))+\s*$/iu;
const BAD_ARTIST_TAIL_RE = /(?:的|了|吧|吗|啊|演唱会|音乐会|巡演|现场|合集|歌单|混剪|纯享|教学|剪辑|盘点|主题曲|印象曲|推广曲|宣传曲|插曲|片头曲|片尾曲|原声|ep\d*(?:\.\d+)?)$/iu;
const GENERIC_ARTIST_RE = /^(?:音乐|歌曲|歌单|合集|现场|歌词|推荐|每日推荐|宝藏歌曲|循环|单曲|纯音乐|伴奏|原唱|翻唱|未知\s*up\s*主|作者|mv|bgm)$/iu;
const EDITION_RE = /[(（]\s*(?:feat\.|ft\.|live|cover|acoustic|remix)|伴奏/iu;
const VERSION_RE = /(?<![a-z])(?:live|cover|remix|acoustic|slowed|sped\s*up|nightcore|instrumental|dj)(?![a-z])|现场|演唱会|翻唱|伴奏|混音|不插电|钢琴|吉他|[变加慢降倍]速|[粤国日韩英]语/iu;
const WORK_SUFFIX_RE = /^\s*(?:中文|国语|官方|电影|动画|动漫|游戏|电视剧|剧场版|tv|同名)*\s*(?:主题曲|片头曲|片尾曲|印象曲|推广曲|宣传曲|插曲|原声|ost|op|ed)/iu;
const WORK_PREFIX_RE = /(?:电影|动画|动漫|游戏|电视剧|剧场版)\s*$/u;

const PART_LABEL_RE = /字幕|歌词|内嵌|内封|外挂|参考|官方|原版|原画|正片|本体|完整|高清|超清|蓝光|无损|音质|画质|横屏|竖屏|双语|中日|中英|中文|日文|英文|中字|1080p|60fps|60帧|4k|hi-?res|official|version|ver|mv|pv|版|无|有|带|高/giu;
/** 分 P 名只说明是哪种画面或字幕（「参考字幕内嵌版」「无字幕原版」），没有写歌名。和 Rust 的 generic_part 一致。 */
function isGenericPart(part: string): boolean {
  const text = part.normalize("NFKC").trim();
  return Boolean(text) && !VERSION_RE.test(text) && !/(?:[中日韩英]文|国语|粤语)版/u.test(text) && !/[\p{L}\p{N}]/u.test(text.replace(PART_LABEL_RE, ""));
}

function trimEdgeMarkers(value: string): string {
  return value.replace(EDGE_MARKERS_RE, "").trim();
}

function isNoiseSegment(value: string): boolean {
  const normalized = normalizeDisplayTitle(value).normalize("NFKC").trim();
  if (!normalized) return true;
  if (STRONG_NOISE_RE.test(normalized)) return true;
  const atoms = normalized.split(/[\s/|｜丨·•+&、,，+]+/u).filter(Boolean);
  return atoms.length > 0 && atoms.every(atom => NOISE_ATOM_RE.test(atom));
}

function stripNoiseBrackets(value: string): string {
  return value.replace(BRACKET_BLOCK_RE, block => {
    const inner = block.slice(1, -1).trim();
    return isNoiseSegment(inner) ? " " : block;
  }).replace(/\s+/gu, " ").trim();
}

function stripTrailingNoise(value: string): string {
  return value.replace(TRAILING_NOISE_RE, "").trim();
}

function isPlausibleArtist(value: string): boolean {
  const clean = trimEdgeMarkers(value);
  if (!clean || clean.length > 26) return false;
  if (isNoiseSegment(clean) || GENERIC_ARTIST_RE.test(clean)) return false;
  if (/[！!？?。；;《》【】\[\]‘’“”「」『』]/u.test(clean)) return false;
  // 一长句，或者空格隔开的几句，是歌词不是人名。
  if (/\p{Script=Han}{10}/u.test(clean) || /\s/u.test(clean) && /\p{Script=Han}{5}/u.test(clean)) return false;
  if (BAD_ARTIST_TAIL_RE.test(clean)) return false;
  return true;
}

function cleanArtistCredit(value: string): string {
  const stripped = stripTrailingNoise(stripNoiseBrackets(value));
  const lastPipe = stripped.split(/[|｜丨:：]/u).map(part => trimEdgeMarkers(part)).filter(part => part && !isNoiseSegment(part)).at(-1) ?? "";
  return isPlausibleArtist(lastPipe) ? lastPipe : "";
}

function normalizeMatchKey(value: string): string {
  return normalizeDisplayTitle(value).normalize("NFKC").toLowerCase().replace(/[\s·•\-—–_/／]+/gu, "");
}

function parseBookQuotedIdentity(normalized: string): { title: string; artist: string } | null {
  const songs = [...normalized.matchAll(/《([^《》]+)》/gu)].filter(match =>
    !WORK_SUFFIX_RE.test(normalized.slice(match.index + match[0].length)) && !WORK_PREFIX_RE.test(normalized.slice(0, match.index)));
  if (songs.length !== 1) return null;
  const [quoted, inside] = songs[0];
  const before = normalized.slice(0, songs[0].index).trim();
  const after = normalized.slice(songs[0].index + quoted.length).split("《")[0].trim();
  const title = trimEdgeMarkers(displaySongTitle(inside));
  // 书名号外写明现场、翻唱等版本时，只取歌名会丢掉版本。
  if (!title || VERSION_RE.test(before + " " + after)) return null;
  let artist = before.includes("》") ? "" : cleanArtistCredit(before);
  const credit = after && !artist
    ? stripTrailingNoise(stripNoiseBrackets(after)).match(/^(?:[-—–/／]|by\s+)\s*([^|｜丨‘’“”「」『』]+?)(?:\s+[-—–].*|\s*[-—–]?\s*[‘“「『].*)?$/iu)
    : null;
  if (credit && isPlausibleArtist(credit[1])) artist = trimEdgeMarkers(credit[1]);
  return { title, artist };
}

function parseLocalTrackIdentity(input: LocalTrackIdentityInput): LocalTrackIdentity {
  if (!input.isMultiPage && input.musicMetadata?.title?.trim()) {
    const title = trimEdgeMarkers(displaySongTitle(input.musicMetadata.title)) || displaySongTitle(input.musicMetadata.title).trim();
    const artist = trimEdgeMarkers(normalizeDisplayTitle(input.musicMetadata.artist ?? ""));
    return { title, artist, source: "metadata" };
  }
  const normalized = normalizeDisplayTitle(input.title ?? "").trim();
  const book = parseBookQuotedIdentity(normalized);
  if (book) return { ...book, source: "parsed" };

  const full = displaySongTitle(normalized);
  const unsplit: LocalTrackIdentity = { title: full, artist: "", source: full === normalized ? "raw" : "parsed" };
  const withoutSequence = normalized.replace(LEADING_SEQ_RE, "");
  const parts = stripTrailingNoise(stripNoiseBrackets(withoutSequence)).split(/\s+[-—–]\s+|\s*[|｜丨]\s*/u)
    .map(trimEdgeMarkers).filter(part => part && !isNoiseSegment(part));
  if (parts.length !== 2) return unsplit;

  // “A - B”两种写法都常见，需要 UP 主同名、版本标注或带序号的多人署名来判断哪边是歌手。
  const [left, right] = parts;
  const uploader = normalizeMatchKey(input.uploader ?? "");
  const matchesUploader = (part: string) => { const key = normalizeMatchKey(part); return key === uploader || key.length > 1 && uploader.includes(key); };
  const leftArtist = matchesUploader(left), rightArtist = matchesUploader(right);
  let artistFirst: boolean;
  if (leftArtist !== rightArtist) artistFirst = leftArtist;
  else if (EDITION_RE.test(left) !== EDITION_RE.test(right)) artistFirst = EDITION_RE.test(right);
  else if (withoutSequence !== normalized && right.includes("、") && !left.includes("、")) artistFirst = false;
  else return unsplit;
  const [title, artist] = artistFirst ? [right, left] : [left, right];
  return isPlausibleArtist(artist) ? { title: displaySongTitle(title), artist, source: "parsed" } : unsplit;
}

/** 歌手已经单独显示时，去掉标题里重复的歌手和序号。只认「歌手-歌名」「歌名-歌手」两段，其余保留原标题。 */
function withoutArtist(title: string, artist: string): string {
  const names = (value: string) => value.split(/[、,，/／&＆]/u).map(normalizeMatchKey).filter(Boolean);
  const known = new Set(names(artist));
  const parts = title.replace(LEADING_SEQ_RE, "").split(/\s*[-—–_|｜丨]\s*/u).map(trimEdgeMarkers).filter(Boolean);
  if (!known.size || parts.length !== 2) return title;
  const [left, right] = parts.map(part => names(part).length > 0 && names(part).every(name => name.length > 1 && known.has(name)));
  const song = parts[left ? 1 : 0];
  return left !== right && /[\p{L}\p{N}]/u.test(song) ? song : title;
}

/**
 * 播放页、播放栏、迷你窗和系统媒体共用，保证同一首歌显示同一个歌名和歌手。
 * matched 是歌词匹配的结果，只有确认是同一录音才用：翻唱、现场套用原曲歌词时，认出的是原唱，不是这一版的歌手。
 */
function playingIdentity(track: { title: string; uploader: string; actionTrack?: Pick<CommandContract.TrackSnapshotInput, "title" | "musicMetadata"> | null }, multi: boolean, matched?: { readonly singer: string; readonly confirmed: boolean; readonly recording: CommandContract.LyricMatchInfo["recording"] } | null): { title: string; artist: string } {
  const { musicMetadata } = track.actionTrack ?? {}, isMultiPage = multi && track.title !== track.actionTrack?.title;
  const { title, artist } = parseLocalTrackIdentity({ title: track.title, uploader: track.uploader, musicMetadata, isMultiPage });
  const singer = matched?.confirmed && matched.recording === "sameRecording" ? matched.singer : "";
  for (const known of [artist, singer, musicMetadata?.artist, track.uploader]) {
    const song = known ? withoutArtist(title, known) : title;
    if (known && song !== title) return { title: song, artist: known };
  }
  return { title, artist: artist || (!isMultiPage && musicMetadata?.artist) || singer || track.uploader };
}

function playbackFailureMessage(error: unknown, isPage: boolean = false): string {
  const subject = isPage ? "该分P" : "该视频";
  let message = "";
  try {
    message = String(error);
  } catch {
    // An unusual error object must not hide the playback failure notice.
  }

  if (message.includes("all pages disabled by user")) {
    return "该视频的分P都已设为不想听";
  }
  if (
    message.includes("failed with code 62002") ||
    message.includes("failed with code 62012") ||
    message.includes("failed with code -404") ||
    message.includes("failed with code -403")
  ) {
    return `${subject}已被删除或设为私密`;
  }
  if (message.includes("failed with code 87007") || message.includes("failed with code 87008")) return `${subject}是充电专属内容`;
  if (message.includes("failed with code -10403")) return `${subject}仅限大会员或部分地区观看`;
  if (
    message.includes("no data.dash.audio") ||
    message.includes("dash.audio is empty") ||
    message.includes("no browser-playable AAC") ||
    message.includes("durl fallback unavailable") ||
    message.includes("durl stream is not MP4")
  ) {
    return `${subject}没有可播放的音频`;
  }
  if (
    message.includes("Bilibili rejected the cookie") ||
    message.includes("Bilibili cookie file not found") ||
    message.includes("Bilibili cookie is invalid") ||
    message.includes("Bilibili cookie has expired") ||
    message.includes("failed to read Bilibili cookie file")
  ) {
    return "yt-dlp 的登录凭证已失效";
  }
  if (message.includes("yt-dlp was not found")) return "未找到 yt-dlp";
  if (message.includes("guest for v_voucher")) return "B 站暂时限制了游客取流，请稍后重试，或放置 yt-dlp 启用兜底";
  if (
    message.includes("audio CDN host is not allowed") ||
    message.includes("failed probe") ||
    message.includes("probe request failed") ||
    message.includes("probe returned") ||
    message.includes("HTTP 412") ||
    message.includes("request failed") ||
    message.includes("failed to request Bilibili homepage") ||
    message.includes("failed to fetch WBI keys")
  ) {
    return "音频源暂时连不上";
  }
  return `${subject}无法播放`;
}

/** 是不是视频自己放不了。断网、超时、受限和音频源的问题都不算，换个时间就能放。 */
function isVideoFault(error: unknown): boolean {
  return !/probe|CDN|HTTP 412|code -(?:412|352)\b|v_voucher|timed out|request failed/i.test(String(error))
    && /已被删除|没有可播放的音频|充电专属|仅限/.test(playbackFailureMessage(error));
}

function unavailableTrackReason(error: unknown): string {
  const message = playbackFailureMessage(error);
  return message.includes("已被删除") || message.includes("没有可播放的音频")
    ? message
    : "";
}

function unavailableTrackLocations(unavailable: readonly CommandContract.UnavailableTrack[], favorites: readonly CommandContract.TrackSnapshot[], playlists: readonly { id: string; name: string; items: readonly CommandContract.TrackSnapshot[] }[]): Map<string, string> {
  const result = new Map();
  for (const item of unavailable) {
    const key = item.bvid.toLowerCase();
    const locations = [];
    if (favorites.some((track) => track.bvid.toLowerCase() === key)) {
      locations.push("收藏");
    }
    for (const playlist of playlists) {
      if ((playlist.items ?? []).some((track) => track.bvid.toLowerCase() === key)) {
        locations.push(`歌单《${playlist.name}》`);
      }
    }
    result.set(key, locations.length ? locations.join("、") : "不在收藏或歌单中");
  }
  return result;
}

function isBvId(value: string): boolean {
  return /^BV[0-9A-Za-z]{10}$/i.test(value.trim());
}

function shouldOpenPastedBvPages(pending: { bvid: string; requestVersion: number } | null, eventBvid: unknown, currentBvid: unknown, requestVersion: number, pageCount: number): boolean {
  const bvid = String(pending?.bvid ?? "").toLowerCase();
  return Boolean(
    bvid && bvid === String(eventBvid ?? "").toLowerCase() &&
    bvid === String(currentBvid ?? "").toLowerCase() &&
    pending?.requestVersion === requestVersion && pageCount > 1
  );
}

function displayThumbnailUrl(url: string): string {
  const trimmed = typeof url === "string" ? url.trim() : "";
  if (!trimmed) {
    return "";
  }
  return trimmed
    .replace(/^\/\//, "https://")
    .replace(/^http:\/\/([^/?#]*\.(?:hdslb|biliimg)\.com)(?=\/|$)/i, "https://$1")
    .replace(/^([^?#]*?)@[^/?#]*(?=[?#]|$)/, "$1");
}

function homeTrackThumbnail(url: string): string {
  return displayThumbnailUrl(url).replace(/^(https?:\/\/i\d+\.hdslb\.com\/[^?#]+)(?=[?#]|$)/i, "$1@64w_64h_1c.webp");
}

// 版本以视频标题为准，平台署名可能仍指向原唱。没有明确署名时，跨 UP 不合并。
function recordingKey(track: Pick<CommandContract.TrackSnapshot, "title" | "uploader" | "musicMetadata">) {
  const title = displaySongTitle(track.title);
  const meta = track.musicMetadata;
  let parts = [title, track.uploader];
  if (!VERSION_RE.test(track.title) && !/重制|remaster/iu.test(track.title)) {
    const credits = title.split(/[-—–《》丨｜|]/u).map(s => s.trim()).filter(Boolean);
    if (meta?.artist && meta.title) parts = [meta.artist, meta.title];
    else if (credits.length === 2) parts = credits;
  }
  if (!parts[1] || parts[1] === "未知 UP 主" || parts[1] === "Unknown UP") return "";
  return parts.map(normalizeMatchKey).sort().join("\n");
}

function songTitle(track: Pick<CommandContract.TrackSnapshot, "title" | "musicMetadata"> & { uploader?: string }) {
  const full = track.musicMetadata?.title || track.title;
  const shown = displaySongTitle(full), song = withoutArtist(shown, track.musicMetadata?.artist || track.uploader || "");
  // 首尾的音画标签留着，首页还要拿它显示角标。
  return song === shown ? full : full.includes(shown) ? full.replace(shown, () => song) : song;
}

// 只筛精选和推荐。遇到对战、反问或 AI 标题时，单有 MV 不足以判为歌曲。
function isSongPick(track: Pick<CommandContract.TrackSnapshot, "title" | "musicMetadata">) {
  if (track.musicMetadata?.title) return true;
  const title = track.title.normalize("NFKC");
  if (/鬼畜|整活|玩梗|恶搞/u.test(title)) return false;
  const ambiguous = /\b(?:vs|ai(?:mv)?)\b|(?:在哪|哪里|哪儿|怎么|就你)[^?]*[的啊呢吧]\?/iu;
  if (!ambiguous.test(title)) return true;
  return /\S\s+[-—–]\s+\S|[\p{L}\d]\s*《[^《》]+》|翻唱|演唱|演奏|现场|原创曲|主题曲|原声|歌词|\b(?:ost|live|cover|remix|lyrics?)\b/iu.test(title);
}

function songArtist(track: Pick<CommandContract.TrackSnapshot, "uploader" | "musicMetadata">) {
  return track.musicMetadata?.artist || track.uploader;
}

function normalizeTrack(video: TrackInput | null | undefined): CommandContract.SearchVideo & CommandContract.TrackSnapshot {
  const playCount = Number(video?.playCount);
  const pubdate = Number(video?.pubdate);
  return {
    bvid: String(video?.bvid ?? "").trim(),
    ...(video?.musicMetadata ? { musicMetadata: { ...video.musicMetadata } } : {}),
    title: String(video?.title ?? video?.bvid ?? "未命名视频"),
    uploader: String(video?.uploader ?? "未知 UP 主"),
    thumbnailUrl: displayThumbnailUrl(video?.thumbnailUrl ?? ""),
    durationSeconds: Math.max(0, Math.round(Number(video?.durationSeconds) || 0)),
    playCount:
      video?.playCount === null || video?.playCount === undefined || !Number.isFinite(playCount) || playCount < 0
        ? null
        : Math.round(playCount),
    pubdate:
      video?.pubdate === null || video?.pubdate === undefined || !Number.isFinite(pubdate) || pubdate < 0
        ? null
        : Math.round(pubdate),
    addedAt: video?.addedAt ?? "",
  };
}

function snapshotForLibrary(video: TrackInput | null | undefined): CommandContract.TrackSnapshotInput {
  const track = normalizeTrack(video);
  return {
    bvid: track.bvid,
    ...(track.musicMetadata ? { musicMetadata: track.musicMetadata } : {}),
    title: track.title,
    uploader: track.uploader,
    thumbnailUrl: track.thumbnailUrl,
    durationSeconds: track.durationSeconds,
  };
}

function normalizeVideoPage(page: Partial<CommandContract.VideoPage & CommandContract.PageMeta> | null | undefined, index: number): CommandContract.VideoPage {
  return {
    page: Math.max(1, Math.round(Number(page?.page) || index + 1)),
    cid: Number(page?.cid) || 0,
    part: String(page?.part ?? "").trim(),
    durationSeconds: Math.max(
      0,
      Math.round(Number(page?.durationSeconds ?? page?.duration) || 0),
    ),
  };
}

function buildDisplayTrack(video: TrackInput | null | undefined, info: Pick<CommandContract.AudioResponse, "title" | "uploader" | "thumbnailUrl" | "durationSeconds">, page: CommandContract.VideoPage | null) {
  const base = normalizeTrack(video);
  if (!page) {
    return null;
  }
  return {
    bvid: base.bvid,
    title: isGenericPart(page.part) ? base.title : page.part || info.title || base.title,
    uploader: info.uploader || base.uploader,
    thumbnailUrl: displayThumbnailUrl(info.thumbnailUrl || base.thumbnailUrl),
    durationSeconds: page.durationSeconds || Math.round(Number(info.durationSeconds) || 0),
    hasCurrent: true,
  };
}

function playbackTrackSnapshot(video: TrackInput | null | undefined): CommandContract.TrackSnapshot {
  return {
    ...snapshotForLibrary(video),
    addedAt: String(video?.addedAt ?? ""),
  };
}

function formatDuration(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remaining = Math.floor(seconds % 60);
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remaining).padStart(2, "0")}`
    : `${minutes}:${String(remaining).padStart(2, "0")}`;
}

function formatHomeTrackDuration(seconds: number): string {
  return seconds > 0 ? formatDuration(seconds) : "";
}

function formatPlayCount(value: unknown): string {
  if (value === null || value === undefined) {
    return "—";
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) {
    return "—";
  }
  if (number >= 100_000_000) {
    return `${(number / 100_000_000).toFixed(1)}亿`;
  }
  if (number >= 10_000) {
    return `${(number / 10_000).toFixed(1)}万`;
  }
  return String(Math.round(number));
}

function formatPubdate(value: unknown): string {
  if (value === null || value === undefined) {
    return "—";
  }
  const timestamp = Number(value);
  if (!Number.isFinite(timestamp)) {
    return "—";
  }
  const date = new Date(timestamp * 1000);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

export { isGenericPart, isSongPick, recordingKey, buildDisplayTrack, displaySongTitle, normalizeMatchKey, parseLocalTrackIdentity, playingIdentity, splitTitleTags, stripMvLabel, trimEdgeMarkers, displayThumbnailUrl, formatDuration, formatHomeTrackDuration, formatPlayCount, formatPubdate, homeTrackThumbnail, isBvId, isVideoFault, normalizeDisplayTitle, normalizeTrack, normalizeVideoPage, playbackFailureMessage, playbackTrackSnapshot, shouldOpenPastedBvPages, snapshotForLibrary, songArtist, songTitle, unavailableTrackLocations, unavailableTrackReason };
