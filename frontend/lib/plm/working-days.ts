// Company working days (weekly calendar) — pure, dependency-free. The SAME file is kept at
// frontend/lib/plm/working-days.ts; test/sample-flow/schedule.test.ts proves the two copies are identical.
//
// A company's calendar = the set of weekdays it works: 0 = Sunday … 6 = Saturday (JavaScript's getUTCDay).
// Stored per company (CompanyCalendarService, SystemSetting "company.workingDays"). Default — for a new company
// and for one without a saved (or with an unreadable) setting — is DEFAULT_WORKING_DAYS: Sunday off,
// Monday–Saturday working. Only weekly off-days: public / company holidays are a separate, later feature.
//
// Dates are "YYYY-MM-DD" calendar days handled as epoch-day numbers in UTC: no time of day, so no time zone or
// daylight-saving change can move a day.

export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
/** Sunday off, Monday–Saturday working. */
export const DEFAULT_WORKING_DAYS: readonly number[] = [1, 2, 3, 4, 5, 6];
/** Every day working: the calendar-day behaviour the scheduler had before company calendars. */
export const ALL_DAYS: readonly number[] = [0, 1, 2, 3, 4, 5, 6];

/** A valid calendar (sorted, unique weekdays 0–6, at least one), or null when `value` isn't one. */
export function parseWorkingDays(value: unknown): number[] | null {
  if (!Array.isArray(value) || !value.length) return null;
  if (!value.every((d) => typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6)) return null;
  return [...new Set(value as number[])].sort((a, b) => a - b);
}

/** The saved calendar, or the default when there is none / it is unreadable (never "every day"). */
export function workingDaysOrDefault(value: unknown): number[] {
  return parseWorkingDays(value) ?? [...DEFAULT_WORKING_DAYS];
}

/** Weekday (0 = Sunday) of an epoch-day number. 1970-01-01 (day 0) was a Thursday (4). */
export const weekdayOf = (dayNumber: number) => (((dayNumber + 4) % 7) + 7) % 7;

export function isWorkingDay(dayNumber: number, workingDays: readonly number[]): boolean {
  return workingDays.includes(weekdayOf(dayNumber));
}

/** `dayNumber` itself when it is a working day, else the next working day. */
export function nextWorkingDay(dayNumber: number, workingDays: readonly number[]): number {
  if (!workingDays.length) throw new Error('A calendar needs at least one working day.');
  let d = dayNumber;
  while (!isWorkingDay(d, workingDays)) d++;
  return d;
}

/** Moves `count` working days forward from `dayNumber` (each step lands on the next working day). 0 = itself. */
export function addWorkingDays(dayNumber: number, count: number, workingDays: readonly number[]): number {
  let d = dayNumber;
  for (let i = 0; i < count; i++) d = nextWorkingDay(d + 1, workingDays);
  return d;
}

/** "Mon–Sat", "Mon, Wed, Fri", "Every day" — for display next to schedules. */
export function describeWorkingDays(workingDays: readonly number[]): string {
  const days = parseWorkingDays(workingDays as number[]) ?? [];
  if (days.length === 7) return 'Every day';
  const short = (d: number) => WEEKDAY_NAMES[d].slice(0, 3);
  // A run of consecutive weekdays (in Mon…Sun order) reads as a range.
  const order = [1, 2, 3, 4, 5, 6, 0].filter((d) => days.includes(d));
  const pos = (d: number) => [1, 2, 3, 4, 5, 6, 0].indexOf(d);
  const contiguous = order.length > 2 && order.every((d, i) => i === 0 || pos(d) === pos(order[i - 1]) + 1);
  return contiguous ? `${short(order[0])}–${short(order[order.length - 1])}` : order.map(short).join(', ');
}
