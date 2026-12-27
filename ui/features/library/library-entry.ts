import { normalizeDisplayTitle, normalizeTrack, recordingKey, songArtist } from "../../shared/track-utils.ts";
import type { DeepReadonly } from "../../store/state-store.ts";
import type { LibrarySnapshot } from "./library-state.ts";

type Entry = DeepReadonly<CommandContract.LibraryEntry>;
type CollectionEntry = Extract<Entry, { kind: "collection" }>;

function normalizeLibraryEntry(entry: Entry | DeepReadonly<CommandContract.TrackSnapshot>): Entry {
  if ("kind" in entry && entry.kind === "collection") return entry;
  const video = normalizeTrack("video" in entry ? entry.video : entry);
  return { kind: "video", entryId: "entryId" in entry ? entry.entryId : `video:${video.bvid.toLowerCase()}`, video };
}
function libraryVideos(entries: readonly Entry[]) { return entries.flatMap(entry => entry.kind === "video" ? [entry.video] : []); }
function libraryVideoBvids(entries: readonly Entry[]) { return new Set(libraryVideos(entries).map(video => video.bvid.toLowerCase())); }
function sameCollection(entry: Entry, id: number): boolean { return entry.kind === "collection" && entry.collectionId === id; }
function collectionInput(collection: DeepReadonly<CommandContract.LibraryCollection>): CommandContract.LibraryCollection {
  return { ...collection, snapshot: { ...collection.snapshot, items: collection.snapshot.items.map(item => ({ ...item })) } };
}
/** 比对移除前后，留下被移除的条目和原来的位置，供撤销时放回。 */
function removedEntries(before: readonly Entry[], after: readonly Entry[]): CommandContract.RestoredEntry[] {
  const left = new Set(after.map(entry => entry.entryId));
  return before.flatMap((entry, index) => left.has(entry.entryId) ? [] : [{ index, entry: entry.kind === "collection"
    ? { ...collectionInput(entry), kind: entry.kind, entryId: entry.entryId } : { ...entry, video: { ...entry.video } } }]);
}
function completeCollection(collection: DeepReadonly<CommandContract.LibraryCollection>, id: number): boolean {
  return collection.collectionId === id && collection.videoCount > 0 && collection.videoCount === collection.snapshot.items.length
    && collection.snapshot.items.every(item => /^BV[a-z0-9]{10}$/i.test(item.bvid))
    && new Set(collection.snapshot.items.map(item => item.bvid.toLowerCase())).size === collection.videoCount;
}

/** 「5 小时 12 分」；不足一分钟时为空。 */
function longDuration(seconds: number): string {
  const minutes = Math.round(seconds / 60), hours = Math.floor(minutes / 60);
  return !minutes ? "" : hours ? `${hours} 小时${minutes % 60 ? ` ${minutes % 60} 分` : ""}` : `${minutes} 分钟`;
}
/** 「77 首、1 个合集 · 5 小时 12 分」。时长含合集里的视频，缺时长的按 0 计。 */
function librarySummary(entries: readonly Entry[]): string {
  let videos = 0, collections = 0, seconds = 0;
  for (const entry of entries) {
    if (entry.kind === "video") { videos++; seconds += entry.video.durationSeconds || 0; }
    else { collections++; for (const item of entry.snapshot.items) seconds += item.durationSeconds || 0; }
  }
  const count = [videos || !collections ? `${videos} 首` : "", collections ? `${collections} 个合集` : ""].filter(Boolean).join("、");
  return [count, longDuration(seconds)].filter(Boolean).join(" · ");
}
function tracksSummary(tracks: readonly { durationSeconds: number }[]): string {
  return [`${tracks.length} 首`, longDuration(tracks.reduce((sum, track) => sum + (track.durationSeconds || 0), 0))].filter(Boolean).join(" · ");
}

export { librarySummary, longDuration, tracksSummary, normalizeLibraryEntry, libraryVideos, libraryVideoBvids, sameCollection, collectionInput, completeCollection, removedEntries };
export type { CollectionEntry };

type TitlePart = Readonly<{ text: string; match: boolean }>;

const normalize = (value: string) => normalizeDisplayTitle(value).normalize("NFKC").toLowerCase();
const localLibraryArtwork = (url: string) => url.startsWith("data:") ? url : "";
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function libraryFilterTerms(value: string): readonly string[] {
  return [...new Set(normalize(value).trim().split(/\s+/u).filter(Boolean))];
}

function matchesLibraryTerms(terms: readonly string[], ...fields: string[]): boolean {
  const text = fields.map(normalize);
  return terms.every(term => text.some(field => field.includes(term)));
}

function libraryEntryMatch(entry: Readonly<{
  kind: "video";
  video: Readonly<Pick<CommandContract.TrackSnapshot, "title" | "uploader" | "musicMetadata">>;
}> | Readonly<{
  kind: "collection";
  title: string;
  snapshot: Readonly<{items: readonly Readonly<Pick<CommandContract.TrackSnapshot, "title">>[]}>;
}>, terms: readonly string[], playlistName?: string): number {
  if (entry.kind === "video") {
    return matchesLibraryTerms(terms, entry.video.title, entry.video.uploader, entry.video.musicMetadata?.title ?? "", entry.video.musicMetadata?.artist ?? "", playlistName ?? "") ? 0 : -1;
  }
  if (matchesLibraryTerms(terms, entry.title)) return 0;
  if (playlistName === undefined) return -1;
  const count = entry.snapshot.items.filter(item => matchesLibraryTerms(terms, item.title)).length;
  return count || -1;
}

function libraryTitleParts(title: string, terms: readonly string[]): readonly TitlePart[] | undefined {
  const display = normalizeDisplayTitle(title);
  const normalized = normalize(display);
  const ranges: [number, number][] = [];
  for (const term of terms) {
    for (let index = normalized.indexOf(term); index >= 0; index = normalized.indexOf(term, index + 1)) {
      ranges.push([index, index + term.length]);
    }
  }
  if (!ranges.length) return undefined;
  if (display.normalize("NFKC") !== display || normalized.length !== display.length) {
    const starts: number[] = [], ends: number[] = [];
    for (const { segment, index } of segmenter.segment(display)) {
      for (let unit = 0; unit < normalize(segment).length; unit++) {
        starts.push(index);
        ends.push(index + segment.length);
      }
    }
    for (const range of ranges) {
      range[0] = starts[range[0]] ?? display.length;
      range[1] = ends[range[1] - 1] ?? display.length;
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push(range);
  }
  const parts: TitlePart[] = [];
  let end = 0;
  for (const [start, next] of merged) {
    if (start > end) parts.push({ text: display.slice(end, start), match: false });
    parts.push({ text: display.slice(start, next), match: true });
    end = next;
  }
  if (end < display.length) parts.push({ text: display.slice(end), match: false });
  return parts;
}

export { libraryEntryMatch, libraryFilterTerms, libraryTitleParts, localLibraryArtwork, matchesLibraryTerms };
export type { TitlePart };

type Song = Pick<CommandContract.TrackSnapshot, "bvid" | "title" | "uploader" | "musicMetadata">;

export type KnownSongs = { videos: ReadonlySet<string>; recordings: ReadonlySet<string>; artists: ReadonlySet<string> };

function knownSongs(library: LibrarySnapshot, played: readonly Song[]) {
  const videos = new Set<string>(), recordings = new Set<string>(), artists = new Set<string>();
  function add(track: Song) {
    const id = track.bvid.toLowerCase();
    if (videos.has(id)) return;
    videos.add(id);
    const key = recordingKey(track);
    if (key) recordings.add(key);
    artists.add(songArtist(track).trim().toLowerCase());
  }
  for (const items of [library.favorites, ...library.playlists.map(p => p.items)]) {
    for (const item of items) {
      if (item.kind === "video") add(item.video);
      else item.snapshot.items.forEach(add);
    }
  }
  played.forEach(add);
  return { videos, recordings, artists };
}

function owns({ videos, recordings }: KnownSongs, track: Song) {
  return videos.has(track.bvid.toLowerCase()) || recordings.size > 0 && recordings.has(recordingKey(track));
}

export { knownSongs, owns };
