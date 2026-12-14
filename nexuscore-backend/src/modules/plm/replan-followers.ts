import { createHash } from 'crypto';
import { fromDayNumber, toDayNumber } from './sample-flow-schedule';
import { addWorkingDays, isWorkingDay, nextWorkingDay } from './working-days';

// "Re-plan following processes" (user decision 2026-12-14, confirm first) — shared by Production TNA (the Work Order's
// Production Plan) and Sample Production (the Sampling Flow's tasks). Pure rule, no I/O:
//   • Each process has a projected end: completed → its actual end; running → its planned end, or today once that has
//     passed; not started → its planned end, or (when its start has passed) the next working day + its duration.
//   • A follower (Previous Order No.) that has NOT started yet must start on the first working day after its
//     predecessor's projected end. When that is later than its planned start, it moves there and keeps its duration
//     (working days, same convention as the scheduler: end = start + duration working days). Followers of a moved
//     process are checked again, down the chain.
//   • Dates only move FORWARD. A process that started or completed keeps its planned dates (its actuals are history);
//     so does a late process itself — its delay stays visible, only what follows it moves.

export interface ReplanTask {
  key: string;
  itemNo: number;
  previousItemNo: number | null;
  plannedStart: string | null;
  plannedEnd: string | null;
  actualStart: string | null;
  actualEnd: string | null;
  completed: boolean;
  /** False when this process's planned dates may not be written (e.g. not in the Production Plan any more). */
  editable: boolean;
}

export interface ReplanChange {
  key: string;
  itemNo: number;
  /** The predecessor whose projected end pushes this process. */
  after: number;
  from: { start: string; end: string };
  to: { start: string; end: string };
  /** Calendar days the start moves forward. */
  shiftDays: number;
}

/** Working days d with start < d ≤ end (the scheduler's duration of a start → end span). */
function spanWorkingDays(start: number, end: number, workingDays: readonly number[]) {
  let n = 0;
  for (let d = start + 1; d <= end; d++) if (isWorkingDay(d, workingDays)) n++;
  return n;
}

export function replanFollowers(tasks: ReplanTask[], today: string, workingDays: readonly number[]): { changes: ReplanChange[]; projectedFinish: string | null } {
  const t0 = toDayNumber(today);
  if (t0 == null) throw new Error('today must be a YYYY-MM-DD date');
  const byItem = new Map(tasks.map((t) => [t.itemNo, t]));
  // Members of a circular chain (never saved, but never trusted either) are treated as roots: nothing pushes them.
  const cyclic = new Set<number>();
  for (const t of tasks) {
    const seen = new Set<number>([t.itemNo]);
    let p = t.previousItemNo != null ? byItem.get(t.previousItemNo) : undefined;
    while (p) {
      if (p.itemNo === t.itemNo) { cyclic.add(t.itemNo); break; }
      if (seen.has(p.itemNo)) break;
      seen.add(p.itemNo);
      p = p.previousItemNo != null ? byItem.get(p.previousItemNo) : undefined;
    }
  }
  const ends = new Map<number, number | null>();
  const visiting = new Set<number>();
  const changes: ReplanChange[] = [];

  const projectedEnd = (t: ReplanTask): number | null => {
    if (ends.has(t.itemNo)) return ends.get(t.itemNo)!;
    if (visiting.has(t.itemNo)) return null; // a circular link (never saved, but never loop)
    visiting.add(t.itemNo);
    const ps = toDayNumber(t.plannedStart);
    const pe = toDayNumber(t.plannedEnd);
    let end: number | null;
    if (t.completed) {
      end = toDayNumber(t.actualEnd) ?? pe;
    } else if (t.actualStart) {
      end = pe == null ? t0 : Math.max(pe, t0);
    } else if (ps == null || pe == null) {
      end = null;
    } else {
      const dur = spanWorkingDays(ps, pe, workingDays);
      let start = ps;
      let finish = pe;
      const pred = t.previousItemNo != null && !cyclic.has(t.itemNo) ? byItem.get(t.previousItemNo) : undefined;
      const predEnd = pred && pred !== t ? projectedEnd(pred) : null;
      if (predEnd != null) {
        const earliest = nextWorkingDay(predEnd + 1, workingDays);
        if (earliest > start && t.editable) {
          start = earliest;
          finish = addWorkingDays(start, dur, workingDays);
          changes.push({
            key: t.key, itemNo: t.itemNo, after: pred!.itemNo,
            from: { start: t.plannedStart!, end: t.plannedEnd! }, to: { start: fromDayNumber(start), end: fromDayNumber(finish) }, shiftDays: start - ps,
          });
        } else if (earliest > start) {
          // Can't be re-dated: it still can't start before its predecessor ends.
          finish = addWorkingDays(earliest, dur, workingDays);
        }
      }
      // Not started although its start has passed: it can't finish before the next working day + its duration.
      if (start < t0) finish = Math.max(finish, addWorkingDays(nextWorkingDay(t0, workingDays), dur, workingDays));
      end = finish;
    }
    visiting.delete(t.itemNo);
    ends.set(t.itemNo, end);
    return end;
  };

  for (const t of [...tasks].sort((a, b) => a.itemNo - b.itemNo)) projectedEnd(t);
  const all = [...ends.values()].filter((v): v is number => v != null);
  return { changes: changes.sort((a, b) => a.itemNo - b.itemNo), projectedFinish: all.length ? fromDayNumber(Math.max(...all)) : null };
}

/** A token of the dates a preview was computed from: applying refuses (409) when they changed in between. */
export function replanVersion(tasks: { key: string; plannedStart: string | null; plannedEnd: string | null; actualStart: string | null; actualEnd: string | null; completed: boolean }[]) {
  const text = [...tasks].sort((a, b) => a.key.localeCompare(b.key))
    .map((t) => `${t.key}:${t.plannedStart ?? ''}:${t.plannedEnd ?? ''}:${t.actualStart ?? ''}:${t.actualEnd ?? ''}:${t.completed ? 1 : 0}`).join('|');
  return createHash('sha1').update(text).digest('hex').slice(0, 16);
}
