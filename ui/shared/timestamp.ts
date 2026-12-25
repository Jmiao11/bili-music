const MIN_VALID_TS_MS = 1_420_070_400_000;
const MAX_VALID_TS_MS = 4_102_444_800_000;
const UTC8_OFFSET_MS = 8 * 3_600_000;

function validateTimestampMs(value: number): number | null {
  return Number.isFinite(value) && value >= MIN_VALID_TS_MS && value < MAX_VALID_TS_MS ? Math.trunc(value) : null;
}

function parseTimestampMs(raw: string | number | null | undefined): number | null {
  if (typeof raw === "number") return validateTimestampMs(raw);
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  if (trimmed.length === 13) return validateTimestampMs(Number(trimmed));
  if (trimmed.length === 14) {
    const year = Number(trimmed.slice(0, 4));
    const month = Number(trimmed.slice(4, 6));
    const day = Number(trimmed.slice(6, 8));
    const hour = Number(trimmed.slice(8, 10));
    const minute = Number(trimmed.slice(10, 12));
    const second = Number(trimmed.slice(12, 14));
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
    const probe = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    if (
      probe.getUTCFullYear() !== year
      || probe.getUTCMonth() !== month - 1
      || probe.getUTCDate() !== day
    ) {
      return null;
    }
    return validateTimestampMs(probe.getTime() - UTC8_OFFSET_MS);
  }
  return null;
}

function compareTimestampsDesc(a: string | number | null | undefined, b: string | number | null | undefined): number {
  const ta = parseTimestampMs(a);
  const tb = parseTimestampMs(b);
  if (ta === null && tb === null) return 0;
  if (ta === null) return 1;
  if (tb === null) return -1;
  return tb - ta;
}

function formatLocalDateTime(raw: string | number | null | undefined): string {
  const ms = parseTimestampMs(raw);
  return ms === null ? "—" : new Date(ms).toLocaleString("zh-CN");
}

function formatLocalDate(raw: string | number | null | undefined): string {
  const ms = parseTimestampMs(raw);
  return ms === null ? "—" : new Date(ms).toLocaleDateString("zh-CN");
}

/** 列表里的日期：今天、昨天、本年只写月日，往年带年份。 */
function formatRelativeDate(raw: string | number | null | undefined, now = Date.now()): string {
  const ms = parseTimestampMs(raw);
  if (ms === null) return "—";
  const date = new Date(ms), today = new Date(now);
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0 || days === 1) return days ? "昨天" : "今天";
  return date.getFullYear() === today.getFullYear() ? `${date.getMonth() + 1} 月 ${date.getDate()} 日` : formatLocalDate(ms);
}

const localTime = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function formatLocalTime(raw: string | number | null | undefined): string {
  const ms = parseTimestampMs(raw);
  return ms === null ? "—" : localTime.format(ms);
}

/** 关联歌单一行里的时间：没有完整读过来源时写关联的时间，不写「尚未更新」。 */
function linkedTime({ lastRefreshedAt, linkedAt }: Readonly<{ lastRefreshedAt?: number; linkedAt: number }>): string {
  const at = lastRefreshedAt || linkedAt;
  return `${formatRelativeDate(at)} ${formatLocalTime(at)} ${lastRefreshedAt ? "更新" : "关联"}`;
}

export {
  linkedTime,
  MAX_VALID_TS_MS,
  MIN_VALID_TS_MS,
  compareTimestampsDesc,
  formatLocalDate,
  formatLocalDateTime,
  formatLocalTime,
  formatRelativeDate,
  parseTimestampMs,
};
