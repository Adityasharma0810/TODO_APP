/** Local calendar date helpers. Dates are ISO YYYY-MM-DD strings and are always
 * constructed from local year/month/day components, never via UTC parsing, so
 * timezone offsets and DST changes cannot shift a day. */

export type ISODate = string;

function pad(value: number): string {
  return value < 10 ? `0${value}` : `${value}`;
}

export function toISODate(date: Date): ISODate {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function todayISO(): ISODate {
  return toISODate(new Date());
}

export function parseISODate(value: ISODate): Date {
  const [y, m, d] = value.split("-").map((part) => Number.parseInt(part, 10));
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1, 12, 0, 0, 0);
}

export function isValidISODate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map((p) => Number.parseInt(p, 10));
  if (y === undefined || m === undefined || d === undefined) return false;
  const date = new Date(y, m - 1, d, 12);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
}

export function addDays(value: ISODate, days: number): ISODate {
  const date = parseISODate(value);
  date.setDate(date.getDate() + days);
  return toISODate(date);
}

/** Difference in calendar days: b - a. Uses UTC midnights of the Y/M/D parts to avoid DST. */
export function diffDays(a: ISODate, b: ISODate): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  const utcA = Date.UTC(ay ?? 1970, (am ?? 1) - 1, ad ?? 1);
  const utcB = Date.UTC(by ?? 1970, (bm ?? 1) - 1, bd ?? 1);
  return Math.round((utcB - utcA) / 86_400_000);
}

/** JavaScript weekday: 0 = Sunday .. 6 = Saturday (same convention as the backend). */
export function weekdayOf(value: ISODate): number {
  return parseISODate(value).getDay();
}

export function daysInMonth(year: number, monthIndex: number): number {
  return new Date(year, monthIndex + 1, 0).getDate();
}

export function datesBetween(from: ISODate, to: ISODate): ISODate[] {
  const result: ISODate[] = [];
  let cursor = from;
  let guard = 0;
  while (cursor <= to && guard < 5000) {
    result.push(cursor);
    cursor = addDays(cursor, 1);
    guard += 1;
  }
  return result;
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function monthShort(monthIndex: number): string {
  return MONTHS_SHORT[monthIndex] ?? "";
}

export function monthLong(monthIndex: number): string {
  return MONTHS[monthIndex] ?? "";
}

/** "Today", "Tomorrow", "Yesterday", weekday name within a week, else "Mon D" (with year if different). */
export function humanDate(value: ISODate, today: ISODate): string {
  const delta = diffDays(today, value);
  if (delta === 0) return "Today";
  if (delta === 1) return "Tomorrow";
  if (delta === -1) return "Yesterday";
  const date = parseISODate(value);
  if (delta > 1 && delta < 7) return WEEKDAY_NAMES[date.getDay()] ?? value;
  const sameYear = value.slice(0, 4) === today.slice(0, 4);
  return `${MONTHS_SHORT[date.getMonth()]} ${date.getDate()}${sameYear ? "" : `, ${date.getFullYear()}`}`;
}

export function longDate(value: ISODate): string {
  const date = parseISODate(value);
  return `${WEEKDAY_NAMES[date.getDay()]}, ${MONTHS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
}

export function shortDate(value: ISODate): string {
  const date = parseISODate(value);
  return `${MONTHS_SHORT[date.getMonth()]} ${date.getDate()}`;
}

export function formatTime(time: string | null | undefined): string {
  if (!time) return "";
  const [h, m] = time.split(":").map(Number);
  if (h === undefined || m === undefined || Number.isNaN(h) || Number.isNaN(m)) return time;
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  const suffix = h < 12 ? "AM" : "PM";
  return `${hour12}:${pad(m)} ${suffix}`;
}

export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${MONTHS_SHORT[date.getMonth()]} ${date.getDate()}, ${formatTime(`${pad(date.getHours())}:${pad(date.getMinutes())}`)}`;
}

/** Converts a datetime-local input value (local time) to an ISO UTC timestamp. */
export function localInputToISO(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

/** Converts an ISO timestamp to a datetime-local input value in local time. */
export function isoToLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

export function percentText(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return `${Math.round(value)}%`;
}

/** Milliseconds until the next local midnight (plus a small buffer), for day rollover timers. */
export function msUntilNextMidnight(now: Date = new Date()): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1, 0);
  return Math.max(1000, next.getTime() - now.getTime());
}
