import type { DeepReadonly } from "../../store/state-store.ts";

/** 过滤、合并之后可以显示的一条。 */
type DanmakuComment = DeepReadonly<CommandContract.Danmaku> & Readonly<{ /** 合并了几条相同的。 */ count: number }>;
type Line = Readonly<{ text: string; translation?: string | null }>;

/** 这么久以内相同的内容合成一条。 */
const MERGE_SECONDS = 12;

/** 只剩文字本身，用来比较内容是否相同；全是符号时保留符号。 */
function plainText(text: string): string {
  const folded = text.normalize("NFKC").toLowerCase();
  return folded.replace(/[\p{P}\p{S}\s]+/gu, "") || folded.replace(/\s+/g, "");
}

/** 判断一条弹幕是不是在抄歌词：整句相同、是歌词里的一段，或者大半都是某一句。 */
function lyricMatcher(lines: readonly Line[]): (plain: string) => boolean {
  const known = new Set<string>(), originals: string[] = [];
  for (const { text, translation } of lines) {
    const original = plainText(text);
    originals.push(original);
    known.add(original);
    if (translation) known.add(plainText(translation));
  }
  known.delete("");
  const all = originals.join(""), long = [...known].filter(line => line.length >= 4);
  return plain => known.has(plain) || plain.length >= 4 && (all.includes(plain) || long.some(line => line.length >= plain.length * .6 && plain.includes(line)));
}

/** items 要按时间排好。 */
function readableDanmaku(items: readonly DeepReadonly<CommandContract.Danmaku>[], lines: readonly Line[], hideLyrics: boolean): DanmakuComment[] {
  const copied = hideLyrics && lines.length ? lyricMatcher(lines) : () => false;
  const verdicts = new Map<string, boolean>(), recent = new Map<string, number>(), result: DanmakuComment[] = [];
  for (const item of items) {
    // 「哈哈哈哈哈」和「哈哈哈」算一样。
    const key = plainText(item.text).replace(/(.)\1{2,}/gu, "$1$1$1");
    let hidden = verdicts.get(key);
    if (hidden === undefined) verdicts.set(key, hidden = copied(plainText(item.text)));
    if (hidden) continue;
    const at = recent.get(key), before = at === undefined ? undefined : result[at];
    if (at !== undefined && before && item.time - before.time <= MERGE_SECONDS) {
      result[at] = { ...before, count: before.count + 1, weight: Math.max(before.weight, item.weight) };
      continue;
    }
    recent.set(key, result.length);
    result.push({ ...item, count: 1 });
  }
  return result;
}

export { plainText, readableDanmaku };
export type { DanmakuComment };
