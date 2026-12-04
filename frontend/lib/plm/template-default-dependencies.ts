// PLM Template Detail rows → DEFAULT Previous Order No (automatic process sequencing).
//
// Item No = row position (1-based); a blank Previous Order No = an independent starting task (the Sampling Flow
// starts it on the flow's Start Date). A row's Sample Type decides which flows it joins: a typed row joins flows
// that select its type; a row without one ("All") joins every flow. So a default predecessor must be a row that is
// present in EVERY flow the row itself can be part of — otherwise the flow would fail ("Follows Item N, which is
// not part of this flow"):
//
//   • typed row (type T)  → the nearest earlier row of type T or "All" (both are always there when T is selected);
//   • "All" row           → the nearest earlier "All" row; or, when the template has exactly ONE concrete Sample
//                           Type (so every flow selects it), the nearest earlier row of any type;
//   • no such row         → none: the row is the first of its branch and starts independently.
//
// An "All" row placed after rows of SEVERAL types gets no default (it can't follow any one of them safely with a
// single Previous Order No) — `defaultNote` explains it. Only rows still marked automatic (`auto`) are defaulted;
// an explicit value — including an explicitly cleared one (an intended independent start) — is never replaced.
// Rows that will not be saved or not be used (empty rows, not In Use) are never chosen as predecessors.

export interface DepRow {
  sampleTypeId: string | null | undefined;
  previousOrderNo: string;
  /** Previous Order No still automatic (not typed by the user). */
  auto?: boolean;
  /** Saved and used by flows: not empty and In Use. */
  usable: boolean;
}

const typeOf = (r: DepRow) => r.sampleTypeId || null;

/** The concrete Sample Types used by the template's usable rows. */
export function concreteTypes(rows: DepRow[]): Set<string> {
  return new Set(rows.filter((r) => r.usable && typeOf(r)).map((r) => typeOf(r)!));
}

/** The default predecessor (1-based Item No) of row `index` (0-based), or null = first of its branch. */
export function defaultPreviousItem(rows: DepRow[], index: number, types = concreteTypes(rows)): number | null {
  const own = typeOf(rows[index]);
  for (let j = index - 1; j >= 0; j--) {
    const r = rows[j];
    if (!r.usable) continue;
    const t = typeOf(r);
    if (own ? t === own || t === null : t === null || types.size === 1) return j + 1;
  }
  return null;
}

/** Why an automatic "All" row has no default although rows come before it (shown as a hint), or null. */
export function defaultNote(rows: DepRow[], index: number, types = concreteTypes(rows)): string | null {
  const r = rows[index];
  if (!r.auto || typeOf(r) || defaultPreviousItem(rows, index, types) != null) return null;
  const before = rows.slice(0, index).filter((x) => x.usable && typeOf(x));
  return before.length && types.size > 1
    ? "No automatic Prev Order No: this row is in every Sample Type's flow, and rows of several Sample Types come before it. Enter the Item No it should follow, or leave it blank to start independently."
    : null;
}

/** Recomputes every automatic row's Previous Order No. Returns the same array when nothing changes. */
export function applyAutoDependencies<T extends DepRow>(rows: T[]): T[] {
  const types = concreteTypes(rows);
  let changed = false;
  const out = rows.map((r, i) => {
    if (!r.auto) return r;
    const d = defaultPreviousItem(rows, i, types);
    const v = d == null ? "" : String(d);
    if (v === r.previousOrderNo) return r;
    changed = true;
    return { ...r, previousOrderNo: v };
  });
  return changed ? out : rows;
}

/** "Fill Prev Order No" (an explicit user action, e.g. on an existing template): every usable row with a BLANK
 *  value gets its default; the filled values become explicit. Existing values are never touched. */
export function fillBlankDependencies<T extends DepRow>(rows: T[]): { rows: T[]; filled: number[] } {
  const types = concreteTypes(rows);
  const filled: number[] = [];
  const out = rows.map((r, i) => {
    if (!r.usable || r.previousOrderNo.trim()) return r;
    const d = defaultPreviousItem(rows, i, types);
    if (d == null) return r;
    filled.push(i + 1);
    return { ...r, previousOrderNo: String(d), auto: false };
  });
  return { rows: filled.length ? out : rows, filled };
}

/**
 * Explicit dependencies that some Sample Type selection cannot satisfy (the flow would refuse them):
 * row index → message. `typeName` turns a Sample Type id into its label.
 */
export function dependencyWarnings(rows: DepRow[], typeName: (id: string) => string): Map<number, string> {
  const types = concreteTypes(rows);
  const out = new Map<number, string>();
  rows.forEach((r, i) => {
    if (!r.usable) return;
    const s = r.previousOrderNo.trim();
    if (!/^\d+$/.test(s)) return;
    const target = rows[Number(s) - 1];
    if (!target || Number(s) === i + 1 || !target.usable) return;
    const own = typeOf(r), t = typeOf(target);
    if (!t || t === own) return;
    if (!own && types.size > 1) out.set(i, `Item ${i + 1} is in every flow but follows Item ${s} (${typeName(t)}): a flow without ${typeName(t)} can't be confirmed.`);
    else if (own) out.set(i, `Item ${i + 1} (${typeName(own)}) follows Item ${s} (${typeName(t)}): ${typeName(own)} can only be run together with ${typeName(t)}.`);
  });
  return out;
}
