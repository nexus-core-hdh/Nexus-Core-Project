// Recurrence of a Scheduled Report, calculated in the schedule's OWN time zone (never the server's).
//
// A schedule runs at a wall-clock time ("08:00") in an IANA time zone ("Asia/Karachi") on the dates its rule
// selects. Each run is identified by its local date + time ("2026-12-18T08:00") — the occurrence key — so one
// date can never produce two runs, whatever the clocks do.
//
// Daylight-saving policy (documented in docs/SCHEDULED_REPORTS.md and tested):
//   • A local time that does not exist (clocks jump forward over it) runs at the same moment shifted by the
//     jump, i.e. 02:30 on a 02:00→03:00 spring-forward day runs at 03:30 local.
//   • A local time that occurs twice (clocks go back) runs once, at its FIRST occurrence.
// Monthly / yearly on a day the month does not have (31st, 29 February) runs on that month's last day.

export const FREQUENCIES = ['once', 'daily', 'weekly', 'monthly', 'yearly'] as const;
export type Frequency = (typeof FREQUENCIES)[number];

export interface RecurrenceRule {
  frequency: Frequency;
  /** Every N days / weeks / months / years (1 for once). */
  interval: number;
  /** Weekly: days of the week, 0 = Sunday … 6 = Saturday. */
  weekdays?: number[] | null;
  /** Monthly / yearly: day of the month 1–31. */
  monthDay?: number | null;
  /** Yearly: month 1–12. */
  month?: number | null;
  /** Local time "HH:mm". */
  time: string;
  /** IANA time zone. */
  timezone: string;
  /** First local date "YYYY-MM-DD" (the once date for frequency once). */
  startDate: string;
  /** Last local date "YYYY-MM-DD" (inclusive), or none. */
  endDate?: string | null;
}

export interface Occurrence {
  at: Date;
  key: string;
}

type Ymd = { y: number; m: number; d: number };

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseDate(s: string | null | undefined): Ymd | null {
  const m = DATE_RE.exec(String(s ?? ''));
  if (!m) return null;
  const v = { y: +m[1], m: +m[2], d: +m[3] };
  const t = new Date(Date.UTC(v.y, v.m - 1, v.d));
  return t.getUTCFullYear() === v.y && t.getUTCMonth() === v.m - 1 && t.getUTCDate() === v.d ? v : null;
}

export function parseTime(s: string | null | undefined): { h: number; mi: number } | null {
  const m = TIME_RE.exec(String(s ?? ''));
  return m ? { h: +m[1], mi: +m[2] } : null;
}

export function isValidTimeZone(tz: string | null | undefined): boolean {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const fmtDate = (v: Ymd) => `${pad(v.y, 4)}-${pad(v.m)}-${pad(v.d)}`;
const dayNumber = (v: Ymd) => Math.floor(Date.UTC(v.y, v.m - 1, v.d) / 86_400_000);
const fromDayNumber = (n: number): Ymd => {
  const t = new Date(n * 86_400_000);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
};
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const weekday = (v: Ymd) => new Date(Date.UTC(v.y, v.m - 1, v.d)).getUTCDay();

const formatters = new Map<string, Intl.DateTimeFormat>();
function partsIn(t: number, tz: string) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatters.set(tz, f);
  }
  const p: Record<string, number> = {};
  for (const x of f.formatToParts(new Date(t))) if (x.type !== 'literal') p[x.type] = Number(x.value);
  return { y: p.year, m: p.month, d: p.day, h: p.hour === 24 ? 0 : p.hour, mi: p.minute, s: p.second };
}

/** The zone's UTC offset (ms, local − UTC) at instant t. */
function offsetAt(t: number, tz: string): number {
  const p = partsIn(t, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(t / 1000) * 1000;
}

/** The local date in `tz` at instant `t`. */
export function localDateOf(t: Date, tz: string): string {
  const p = partsIn(t.getTime(), tz);
  return fmtDate({ y: p.y, m: p.m, d: p.d });
}

/** The instant of local wall time (date, h:mi) in `tz`, by the DST policy above. */
export function zonedInstant(date: Ymd, h: number, mi: number, tz: string): Date {
  const wall = Date.UTC(date.y, date.m - 1, date.d, h, mi);
  const offsets = [...new Set([offsetAt(wall - 12 * 3_600_000, tz), offsetAt(wall + 12 * 3_600_000, tz)])];
  const valid = offsets
    .map((o) => wall - o)
    .filter((t) => {
      const p = partsIn(t, tz);
      return p.y === date.y && p.m === date.m && p.d === date.d && p.h === h && p.mi === mi;
    })
    .sort((a, b) => a - b);
  // Ambiguous (fall back): the first; nonexistent (spring forward): shifted by the jump, using the earlier offset.
  return new Date(valid.length ? valid[0] : wall - offsets[0]);
}

/** Rule problems in plain words; empty when the rule is valid. */
export function validateRule(r: Partial<RecurrenceRule>): string[] {
  const errors: string[] = [];
  if (!FREQUENCIES.includes(r.frequency as Frequency)) errors.push('Frequency must be once, daily, weekly, monthly or yearly');
  if (!isValidTimeZone(r.timezone)) errors.push('Time zone is missing or not a valid IANA time zone (e.g. Asia/Karachi)');
  if (!parseTime(r.time)) errors.push('Time must be HH:mm (24-hour)');
  const start = parseDate(r.startDate);
  if (!start) errors.push('Start date must be a real date (YYYY-MM-DD)');
  if (r.endDate != null && r.endDate !== '') {
    const end = parseDate(r.endDate);
    if (!end) errors.push('End date must be a real date (YYYY-MM-DD)');
    else if (start && dayNumber(end) < dayNumber(start)) errors.push('End date cannot be before the start date');
  }
  const interval = Number(r.interval ?? 1);
  if (r.frequency !== 'once' && (!Number.isInteger(interval) || interval < 1 || interval > 366)) errors.push('Repeat every must be a whole number from 1 to 366');
  if (r.frequency === 'weekly') {
    const w = r.weekdays ?? [];
    if (!w.length || w.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) errors.push('Weekly schedules need at least one weekday');
  }
  if (r.frequency === 'monthly' || r.frequency === 'yearly') {
    if (!Number.isInteger(r.monthDay) || (r.monthDay as number) < 1 || (r.monthDay as number) > 31) errors.push('Day of month must be 1–31');
  }
  if (r.frequency === 'yearly') {
    if (!Number.isInteger(r.month) || (r.month as number) < 1 || (r.month as number) > 12) errors.push('Month must be 1–12');
    else if (Number.isInteger(r.monthDay) && (r.monthDay as number) > daysInMonth(2024, r.month as number)) errors.push('That month never has this day');
  }
  return errors;
}

function matches(r: RecurrenceRule, start: Ymd, v: Ymd): boolean {
  const n = dayNumber(v) - dayNumber(start);
  if (n < 0) return false;
  const every = Math.max(1, r.interval || 1);
  switch (r.frequency) {
    case 'once':
      return n === 0;
    case 'daily':
      return n % every === 0;
    case 'weekly': {
      if (!(r.weekdays ?? []).includes(weekday(v))) return false;
      // Weeks counted Monday-based from the start date's week.
      const mondayOf = (x: Ymd) => dayNumber(x) - ((weekday(x) + 6) % 7);
      return ((mondayOf(v) - mondayOf(start)) / 7) % every === 0;
    }
    case 'monthly': {
      const months = (v.y - start.y) * 12 + (v.m - start.m);
      return months % every === 0 && v.d === Math.min(r.monthDay as number, daysInMonth(v.y, v.m));
    }
    case 'yearly':
      return (v.y - start.y) % every === 0 && v.m === r.month && v.d === Math.min(r.monthDay as number, daysInMonth(v.y, v.m));
  }
}

/** The first occurrence strictly after `after`, or null when the schedule has no more (once done / past its end). */
export function nextOccurrence(r: RecurrenceRule, after: Date): Occurrence | null {
  if (validateRule(r).length) return null;
  const start = parseDate(r.startDate)!;
  const end = r.endDate ? parseDate(r.endDate) : null;
  const { h, mi } = parseTime(r.time)!;
  // Begin one day before `after`'s local date (an occurrence later that day may still be ahead).
  const afterLocal = parseDate(localDateOf(after, r.timezone))!;
  let day = Math.max(dayNumber(start), dayNumber(afterLocal) - 1);
  // Long enough for every rule: a yearly schedule every N years on 29 Feb clamps, so at most interval years.
  const limit = day + 366 * Math.max(2, (r.frequency === 'yearly' ? r.interval : 1) + 1) + 400;
  for (; day <= limit; day++) {
    const v = fromDayNumber(day);
    if (end && day > dayNumber(end)) return null;
    if (!matches(r, start, v)) continue;
    const at = zonedInstant(v, h, mi, r.timezone);
    if (at.getTime() > after.getTime()) return { at, key: `${fmtDate(v)}T${pad(h)}:${pad(mi)}` };
    if (r.frequency === 'once') return null;
  }
  return null;
}
