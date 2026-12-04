// PLM Template Detail rows: Item No = the row's position (1-based; the server saves `sequence` = index), and
// Previous Order No is the Item No of the row it follows. So whenever rows are inserted, removed or dropped in
// the MIDDLE of the list, the Item Nos after that point shift — and every Previous Order No naming one of them
// must shift with it, or the dependency would silently point at a different row. These helpers do exactly
// that, and nothing else: values that aren't a whole Item No (blank, text, out of range) are left untouched,
// for the schedule's own validation to report.

/** The Item No a Previous Order No names, or null when it isn't a whole number ≥ 1. */
export function previousItemNo(value: string | null | undefined): number | null {
  const s = String(value ?? "").trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n >= 1 ? n : null;
}

/** Rewrites each Previous Order No through `newItemOf(oldItemNo)`; null from it = leave the value as it is. */
export function remapPreviousOrderNos(values: (string | null | undefined)[], newItemOf: (oldItemNo: number) => number | null): string[] {
  return values.map((v) => {
    const n = previousItemNo(v);
    if (n == null) return v == null ? "" : String(v);
    const m = newItemOf(n);
    return m == null ? String(v) : String(m);
  });
}

/** A row was inserted at 1-based position `at` (it becomes Item `at`): Items `at` and later move down by one. */
export const afterInsert = (at: number) => (n: number) => (n >= at ? n + 1 : n);

/** Item `removed` was removed: later Items move up by one (a reference to `removed` itself is left alone —
 *  callers refuse to remove a row another row follows). */
export const afterRemove = (removed: number) => (n: number) => (n > removed ? n - 1 : n === removed ? null : n);

/** The Item Nos (1-based) of the rows that name `itemNo` as their Previous Order No. */
export function followersOf(values: (string | null | undefined)[], itemNo: number): number[] {
  return values.flatMap((v, i) => (previousItemNo(v) === itemNo && i + 1 !== itemNo ? [i + 1] : []));
}

/**
 * Rows `keep[i] === false` are dropped (e.g. empty rows on save). Returns the kept rows' Previous Order Nos
 * renumbered to the kept rows' new Item Nos, or the first problem: a kept row that follows a dropped row.
 */
export function compactPreviousOrderNos(values: (string | null | undefined)[], keep: boolean[]):
  { ok: true; values: string[] } | { ok: false; item: number; follows: number } {
  const newNo = new Map<number, number>();
  let next = 0;
  keep.forEach((k, i) => { if (k) newNo.set(i + 1, ++next); });
  for (let i = 0; i < values.length; i++) {
    if (!keep[i]) continue;
    const n = previousItemNo(values[i]);
    if (n != null && n <= values.length && !newNo.has(n)) return { ok: false, item: i + 1, follows: n };
  }
  const remapped = remapPreviousOrderNos(values, (n) => newNo.get(n) ?? null);
  return { ok: true, values: remapped.filter((_, i) => keep[i]) };
}
