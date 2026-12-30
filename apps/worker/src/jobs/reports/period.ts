// Report periods in the organization's time zone (OQ-029, OQ-180). Pure: dates are `YYYY-MM-DD` local calendar
// dates, instants are `Date`. A report is due once local time reaches 08:00 of the day after its period: the daily
// one covers the previous local day, the weekly one the previous Monday-to-Sunday week. What is due is the latest
// period that has ended, so a pass after downtime catches up on it.

/** Local hour the reports of a period are made (OQ-029). */
export const REPORT_HOUR = 8;
export const DEFAULT_TIME_ZONE = "UTC";

/** `tz` when it is a time zone the runtime knows (IANA name), else UTC (OQ-180). */
export function reportTimeZone(tz: string | null | undefined): string {
  if (!tz || typeof tz !== "string") return DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function localParts(instant: Date, tz: string): LocalParts {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(instant).map((x) => [x.type, x.value]));
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour),
    minute: Number(p.minute),
    second: Number(p.second),
  };
}

/** Milliseconds `tz` is ahead of UTC at `instant`. */
function offsetMs(instant: number, tz: string): number {
  const p = localParts(new Date(instant), tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instant / 1000) * 1000;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** The local calendar date of `instant` in `tz`. */
export function localDate(instant: Date, tz: string): string {
  const p = localParts(instant, tz);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

/** `YYYY-MM-DD HH:mm` of `instant` in `tz`. */
export function localDateTime(instant: Date, tz: string): string {
  const p = localParts(instant, tz);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}

function parseDate(date: string): [number, number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new RangeError(`not a YYYY-MM-DD date: ${date}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = parseDate(date);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Monday of the ISO week `date` falls in. */
export function mondayOf(date: string): string {
  const [y, m, d] = parseDate(date);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
  return addDays(date, -((weekday + 6) % 7));
}

/** Whole days from `from` to `to`. */
export function daysBetween(from: string, to: string): number {
  const [y1, m1, d1] = parseDate(from);
  const [y2, m2, d2] = parseDate(to);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

/** The instant local midnight starts `date` in `tz` (the first local instant of the day, across a DST change). */
export function startOfLocalDay(date: string, tz: string): Date {
  const [y, m, d] = parseDate(date);
  const guess = Date.UTC(y, m - 1, d);
  let t = guess - offsetMs(guess, tz);
  t = guess - offsetMs(t, tz);
  // A DST gap at midnight: the day starts at the first instant whose local date is `date`.
  if (localDate(new Date(t), tz) !== date) t += 3_600_000;
  return new Date(t);
}

export interface ReportPeriod {
  /** First local date of the period. */
  start: string;
  /** Last local date of the period, inclusive. */
  end: string;
  from: Date;
  to: Date;
}

export interface DuePeriods {
  timeZone: string;
  /** Local date the due reports are made on: today from 08:00, yesterday before. Open work is taken as of it. */
  asOf: string;
  daily: ReportPeriod;
  weekly: ReportPeriod;
}

function period(start: string, days: number, tz: string): ReportPeriod {
  const next = addDays(start, days);
  return {
    start,
    end: addDays(next, -1),
    from: startOfLocalDay(start, tz),
    to: startOfLocalDay(next, tz),
  };
}

/** The latest daily and weekly periods whose reports are due at `now` in `tz` (OQ-029, OQ-180). */
export function duePeriods(now: Date, timeZone: string): DuePeriods {
  const tz = reportTimeZone(timeZone);
  const today = localDate(now, tz);
  const asOf = localParts(now, tz).hour >= REPORT_HOUR ? today : addDays(today, -1);
  return {
    timeZone: tz,
    asOf,
    daily: period(addDays(asOf, -1), 1, tz),
    weekly: period(addDays(mondayOf(asOf), -7), 7, tz),
  };
}
