type TrackInput = Partial<CommandContract.SearchVideo & CommandContract.TrackSnapshot>;

const MATH_ALPHANUMERIC_RE = /[\u{1D400}-\u{1D7FF}]/gu;

function normalizeDisplayTitle(value: string): string {
  return value ? value.replace(MATH_ALPHANUMERIC_RE, ch => ch.normalize("NFKC")) : "";
}

// 保留视频原标题供歌词识别，仅在曲名展示处移除独立的 MV 标签。
const mvLabel = /(?<![a-z0-9_])(?:(?:官方\s*|official\s*)?mv版?|official\s+music\s+video)(?![a-z0-9_])/iu;
function displaySongTitle(value: string): string {
  const title = normalizeDisplayTitle(value);
  if (!mvLabel.test(title)) return title;
  const stripped = title.replace(mvLabel, "").replace(/【\s*】|\[\s*\]|\(\s*\)|（\s*）/gu, "").trim()
    .replace(/^[-|｜·—]\s*|\s*[-|｜·—]$/gu, "");
  return stripped || title;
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
    message.includes("failed with code -404") ||
    message.includes("failed with code -403")
  ) {
    return `${subject}已被删除或设为私密`;
  }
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
  if (
    message.includes("failed probe") ||
    message.includes("probe request failed") ||
    message.includes("probe returned") ||
    message.includes("HTTP 412") ||
    message.includes("request failed")
  ) {
    return "音频源暂时连不上";
  }
  return `${subject}无法播放`;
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

function songTitle(track: Pick<CommandContract.TrackSnapshot, "title" | "musicMetadata">) {
  return track.musicMetadata?.title || track.title;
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

function buildDisplayTrack(video: TrackInput | null | undefined, info: CommandContract.AudioResponse, page: CommandContract.VideoPage | null) {
  const base = normalizeTrack(video);
  if (!page) {
    return null;
  }
  return {
    bvid: base.bvid,
    title: page.part || info.title || base.title,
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
  return seconds > 0 ? formatDuration(seconds) : "—";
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

export { buildDisplayTrack, displaySongTitle, displayThumbnailUrl, formatDuration, formatHomeTrackDuration, formatPlayCount, formatPubdate, homeTrackThumbnail, isBvId, normalizeDisplayTitle, normalizeTrack, normalizeVideoPage, playbackFailureMessage, playbackTrackSnapshot, shouldOpenPastedBvPages, snapshotForLibrary, songArtist, songTitle, unavailableTrackLocations, unavailableTrackReason };
