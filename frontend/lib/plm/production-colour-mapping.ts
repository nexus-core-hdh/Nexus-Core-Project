// Explicit Material Color → Production Color mapping on a Work Order's BOM (MA_RecipeItem.Variant2).
//
// A coloured BOM line applies to a Production Color only once that mapping is SAVED on the line
// (Variant-2) — the server charges Requirements by exactly that (fabric-yarn-requirements.service.ts
// resolveApplicableQuantityScopes). Saved mappings come from the user (C/S Details cell) or from the
// automatic positional rule (positionalColourProposals), which is only ever shown as pending and saved
// by the Work Order's Save or a confirmed "Map matching colours". These pure helpers take the
// FULL line list of one BOM line type, in its saved order, and return the list to save:
//  - no existing line is ever removed or reordered (a new line is only ever appended);
//  - no line's Material Color is ever changed — a different colour gets its own line;
//  - only Variant-2 of the lines this action is about changes.
// `materialIdx` = indexes (into `lines`) of the lines of one material (one C/S Details column).

type Line = Record<string, any>;

const norm = (s: unknown) => String(s ?? "").trim().toLowerCase();

export type LatestLinesResult =
  | { ok: true; lines: Line[]; source: "own" }
  | { ok: false; reason: "unavailable" | "uninitialized" };

/** The full line list of one BOM line type as it is on the server NOW — what a C/S Details mapping
 *  change is applied to and saved from (never the copy C/S Details loaded earlier). ONLY the Work
 *  Order's own BOM (Work Order BOM independence, 2026-11-22):
 *  - its saved lines (listOwn);
 *  - none but INITIALIZED (isInitialized — its header exists): intentionally empty → [];
 *  - never initialized → "uninitialized": a mapping save is refused (the user runs Transfer from Style
 *    Card first) — a mapping action never copies the Style Card BOM into the Work Order.
 *  Whether the change is still valid is decided per CELL (rebaseCellEdit / rebaseMatchingProposals),
 *  not by comparing whole line lists: an edit to one material is not blocked by an unrelated change
 *  elsewhere in the BOM, and a real change to that very cell is still refused. */
export async function latestBomTypeLines(opts: {
  listOwn: () => Promise<Line[]>;
  isInitialized: () => Promise<boolean | null>;
}): Promise<LatestLinesResult> {
  const own = await opts.listOwn();
  if (own.length) return { ok: true, lines: own, source: "own" };
  const initialized = await opts.isInitialized();
  if (initialized === null) return { ok: false, reason: "unavailable" };
  return initialized ? { ok: true, lines: [], source: "own" } : { ok: false, reason: "uninitialized" };
}

/** Indexes of the lines of one material (C/S Details column) in `lines` — by material identity
 *  (materialKeyOf), never by position, so they are valid for whatever list they are computed on. */
export function materialIndexes(lines: readonly Line[], lineType: string, materialKey: string): number[] {
  const out: number[] = [];
  lines.forEach((l, i) => {
    if (materialKeyOf(l, lineType) === materialKey) out.push(i);
  });
  return out;
}

/** What one C/S Details cell holds: the Material Colors of this material's lines mapped to
 *  `productionColor`, as a stable signature (order-independent). "" = unmapped. */
export function cellSignature(lines: readonly Line[], materialIdx: readonly number[], productionColor: string): string {
  const key = norm(productionColor);
  if (!key) return "";
  return materialIdx
    .filter((i) => norm(lines[i]?.variant2) === key)
    .map((i) => norm(lines[i]?.colorCardId))
    .sort()
    .join("|");
}

export type CellEditResult =
  | { ok: true; lines: Line[] }
  | { ok: false; reason: "material-removed" | "cell-changed"; latestCell?: string };

/** Applies a C/S Details cell edit (Select / Clear) to the LATEST lines: the material is found again
 *  by identity, and the edit is refused only when that material is gone or this very cell no longer
 *  holds what the user saw (`seenCell`, a cellSignature) — someone mapped/cleared it meanwhile. */
export function rebaseCellEdit(opts: {
  latest: readonly Line[];
  lineType: string;
  materialKey: string;
  productionColor: string;
  seenCell: string;
  apply: (lines: readonly Line[], materialIdx: readonly number[]) => Line[];
}): CellEditResult {
  const idx = materialIndexes(opts.latest, opts.lineType, opts.materialKey);
  if (!idx.length) return { ok: false, reason: "material-removed" };
  const latestCell = cellSignature(opts.latest, idx, opts.productionColor);
  if (latestCell !== opts.seenCell) return { ok: false, reason: "cell-changed", latestCell };
  return { ok: true, lines: opts.apply(opts.latest, idx) };
}

/** Confirmed (or pending) automatic proposals applied to the LATEST lines: each is re-derived on
 *  those lines by the same rule (positionalColourProposals) and applied only if it is still valid
 *  there — same material, same Material Color, same Production Color, still unmapped. A proposal
 *  that no longer holds is skipped (reported), never forced. */
export function rebaseMatchingProposals(
  latest: readonly Line[], lineType: string, wanted: readonly Pick<MatchingColourProposal, "materialKey" | "colorCardId" | "productionColor">[],
  productionColors: readonly string[], colourNameOf: (colorCardId: string) => string | null | undefined,
  styleColours?: StyleColourOrder,
  autoEligible?: AutoEligible,
): { lines: Line[]; applied: MatchingColourProposal[]; skipped: number } {
  const keyOf = (p: Pick<MatchingColourProposal, "materialKey" | "colorCardId" | "productionColor">) => `${p.materialKey}|${norm(p.colorCardId)}|${norm(p.productionColor)}`;
  const want = new Set(wanted.map(keyOf));
  // Every still-valid line is applied (a material with two unmapped lines of that colour maps both,
  // exactly as the original confirmed preview would have).
  const applied = positionalColourProposals(latest, lineType, productionColors, colourNameOf, styleColours, autoEligible).filter((p) => want.has(keyOf(p)));
  const found = new Set(applied.map(keyOf));
  return { lines: applyMatchingColourProposals(latest, applied), applied, skipped: [...want].filter((k) => !found.has(k)).length };
}

/** C/S Details material column key — Variant-1, or the linked card when Variant-1 is blank; null
 *  when a line has neither (it belongs to no column). Same grouping work-orders/page.tsx uses. */
export function materialKeyOf(line: Line, lineType: string): string | null {
  const v1 = norm(line.variant1);
  if (v1) return `${lineType}:variant:${v1}`;
  return line.inventoryId != null ? `${lineType}:card:${line.inventoryId}` : null;
}

/** The BOM line types "Map matching colours" works on — the ones Requirements are calculated for. */
export const MATCHING_COLOUR_LINE_TYPES: readonly string[] = ["fabric", "trim"];

/** Lines of this material already mapped to `productionColor` with a colour OTHER than
 *  `colorCardId` — what a Select keeps (never unmaps), so the user is asked to confirm first. */
export function otherMappingsInCell(lines: readonly Line[], materialIdx: readonly number[], productionColor: string, colorCardId: string): number[] {
  const key = norm(productionColor);
  if (!key) return [];
  return materialIdx.filter((i) => norm(lines[i].variant2) === key && lines[i].colorCardId !== colorCardId);
}

/** Map Material Color `colorCardId` to `productionColor` for one material (one C/S Details cell),
 *  ADDING to whatever the cell already has — an existing mapping is never removed here (only Clear
 *  does that, explicitly):
 *  - that colour already mapped to this cell → nothing changes;
 *  - an unmapped line of this material with that colour takes the mapping;
 *  - otherwise (the colour is not on this material, or all its lines are mapped elsewhere) one new
 *    line is appended, cloned from a line of this material with that colour (so the same
 *    consumption), else from the material's first line, carrying only the new colour and mapping. */
export function setCellMapping(lines: readonly Line[], materialIdx: readonly number[], productionColor: string, colorCardId: string): Line[] {
  const color = productionColor.trim();
  if (!color) throw new Error("Production Color is required to map a Material Color.");
  if (!colorCardId) throw new Error("Material Color is required.");
  if (!materialIdx.length) throw new Error("This material has no BOM line to map.");
  const key = norm(color);
  const out = lines.map((l) => ({ ...l }));
  if (materialIdx.some((i) => norm(out[i].variant2) === key && out[i].colorCardId === colorCardId)) return out;
  const free = materialIdx.find((i) => out[i].colorCardId === colorCardId && !norm(out[i].variant2));
  if (free !== undefined) {
    out[free].variant2 = color;
    return out;
  }
  const templateIdx = materialIdx.find((i) => lines[i].colorCardId === colorCardId) ?? materialIdx[0];
  const { id: _id, ...template } = lines[templateIdx];
  out.push({ ...template, variant2: color, colorCardId });
  return out;
}

/** Clear one C/S Details cell: every line of this material mapped to `productionColor` becomes
 *  unmapped (Variant-2 cleared). Lines and their Material Colors stay. */
export function clearCellMapping(lines: readonly Line[], materialIdx: readonly number[], productionColor: string): Line[] {
  const key = norm(productionColor);
  const out = lines.map((l) => ({ ...l }));
  if (!key) return out;
  for (const i of materialIdx) if (norm(out[i].variant2) === key) out[i].variant2 = "";
  return out;
}

/** Clears ONE Material Color assignment of a cell (one C/S Details sub-row): only this material's lines
 *  that have `colorCardId` AND are mapped to `productionColor` are unmapped — the cell's other colours, the
 *  material's other cells and every other line stay exactly as they are (lines and colours are kept). */
export function clearCellColourMapping(lines: readonly Line[], materialIdx: readonly number[], productionColor: string, colorCardId: string): Line[] {
  const key = norm(productionColor);
  const out = lines.map((l) => ({ ...l }));
  if (!key) return out;
  for (const i of materialIdx) {
    if (norm(out[i].variant2) === key && String(out[i].colorCardId ?? "") === String(colorCardId)) out[i].variant2 = "";
  }
  return out;
}

export interface MatchingColourProposal {
  index: number;            // into the line list it was computed from
  materialKey: string;      // materialKeyOf the line — its identity across reloads
  colorCardId: string;
  materialColour: string;   // the Material Color's name (for the preview)
  productionColor: string;  // the Production Color, as entered on the Work Order
}

/** Optional filter on which lines a proposal may fill. The Work Order screen no longer passes one
 *  (2026-11-27: every unmapped eligible colour is mapped automatically, including one cleared earlier). */
export type AutoEligible = (line: Line) => boolean;
/** Lines whose Material Color is null / blank / whitespace get "" — no colour, never proposed as a mapping
 *  (Style Card lines in Work Order shape can carry a whitespace ColorCardId). */
export function withRealColours<T extends Line>(lines: readonly T[]): T[] {
  return lines.map((l) => ({ ...l, colorCardId: String(l?.colorCardId ?? "").trim() }));
}
/** Only a (material, Material Color) this Work Order has NEVER saved with a Production Color.
 *  `history` = WorkOrderService.listBomMappingHistory — every (material, colour) ever saved mapped, over
 *  all saved generations of the BOM. `null` (history unknown/unreadable) → nothing. No longer used by the
 *  Work Order screen (kept for the history endpoint's callers/tests). */
export function neverMappedOn(history: readonly Line[] | null, lineType: string): AutoEligible {
  if (!history) return () => false;
  const key = (l: Line) => `${materialKeyOf(l, lineType)}|${norm(l.colorCardId)}`;
  const mapped = new Set(history.map(key));
  return (l) => !mapped.has(key(l));
}

/** The linked Style Card's Choose Color order per material (materialKey → colorCardIds, in BOM
 *  sortOrder) — the SOURCE of each variant's applicable colours for automatic mapping. Build it from
 *  the Style Card lines in Work Order shape (the Transfer preview, or styleBomFallbackLines). */
export type StyleColourOrder = ReadonlyMap<string, readonly string[]>;
export function styleColourOrder(styleLines: readonly Line[], lineType: string): StyleColourOrder {
  return new Map([...materialColoursInOrder(styleLines, lineType)].map(([mk, colours]) => [mk, colours.map((c) => c.colorCardId)]));
}

/** Each material's (C/S Details column's) Material Colors in BOM order — the order the Style Card
 *  BOM's Choose Color saved them (one line per colour, sortOrder; a Work Order's own BOM keeps that
 *  order). One entry per distinct colour, with every line of the material carrying it.
 *  With `styleColours`, a material the Style Card has takes ITS colours in ITS order: a colour only
 *  the Work Order has (a line a manual C/S Details Select appended — e.g. F2 · NAVY BLUE) is not one
 *  of the variant's BOM colours, so it is left to manual mapping and never re-proposed after a Clear.
 *  A material only the Work Order has keeps its own lines' colours. */
function materialColoursInOrder(lines: readonly Line[], lineType: string, styleColours?: StyleColourOrder): Map<string, { colorCardId: string; idx: number[] }[]> {
  const out = new Map<string, { colorCardId: string; idx: number[] }[]>();
  lines.forEach((l, i) => {
    const mk = materialKeyOf(l, lineType);
    if (!mk || !l.colorCardId) return;
    const colours = out.get(mk) ?? out.set(mk, []).get(mk)!;
    const id = String(l.colorCardId);
    const c = colours.find((x) => x.colorCardId === id);
    if (c) c.idx.push(i); else colours.push({ colorCardId: id, idx: [i] });
  });
  if (styleColours) {
    for (const [mk, colours] of out) {
      const order = styleColours.get(mk);
      if (order) out.set(mk, order.map((id) => colours.find((c) => c.colorCardId === id)).filter((c): c is { colorCardId: string; idx: number[] } => !!c));
    }
  }
  return out;
}

const distinctProductionColors = (productionColors: readonly string[]) => {
  const seen = new Set<string>();
  return productionColors.map((c) => c.trim()).filter((c) => c && !seen.has(norm(c)) && seen.add(norm(c)));
};

/** AUTOMATIC MAPPING RULE (approved: "position, no wrap"; with exactly ONE Production Color, that row
 *  takes every colour — see `single` below). For each Fabric/Trim material, its Nth
 *  Material Color (BOM order) is proposed for the Nth Production Color row (C/S Details order):
 *  - never wrapped/cycled: a material with fewer colours than rows leaves the remaining rows to the
 *    user ("Select..."); colours beyond the row count are not placed (unplacedColours reports them);
 *  - a cell that already has an explicit mapping for that material is never touched, and a colour
 *    already mapped to any Production Color is never moved — positions are never shifted around them;
 *  - only unmapped lines are proposed (Variant-2 set on the existing line — no line is added, so
 *    repeating it after a save proposes nothing); no-colour lines are never touched.
 *  F1's colours only ever go to F1's column, F2's to F2's — each material is handled on its own. */
export function positionalColourProposals(
  lines: readonly Line[], lineType: string, productionColors: readonly string[], colourNameOf: (colorCardId: string) => string | null | undefined,
  styleColours?: StyleColourOrder,
  autoEligible?: AutoEligible,
): MatchingColourProposal[] {
  const rows = distinctProductionColors(productionColors);
  // ONE Production Color (user decision 2026-11-26, W/O-000217): the garment has a single colourway, so
  // every Material Color of every material belongs to it — e.g. F1 · DARK DENIM, F2 · NAVY BLUE and
  // F2 · OXFORD TAN all → DARK DENIM (one cell may hold several colours of one material; each line keeps
  // its own colour and Quantity, so Requirements charge each line once). Nothing is ambiguous with one
  // row; with 2+ rows the position rule below is unchanged (extra colours are left for the user to map).
  const single = rows.length === 1;
  const explicitlyMapped = new Set<string>();
  lines.forEach((l) => {
    const mk = materialKeyOf(l, lineType);
    if (mk && norm(l.variant2)) explicitlyMapped.add(`${mk}|${norm(l.variant2)}`);
  });
  const proposals: MatchingColourProposal[] = [];
  for (const [mk, colours] of materialColoursInOrder(lines, lineType, styleColours)) {
    colours.forEach((c, position) => {
      const productionColor = single ? rows[0] : rows[position];
      // (One row: a cell already holding a colour of this material still takes the material's others.)
      if (!productionColor || (!single && explicitlyMapped.has(`${mk}|${norm(productionColor)}`))) return;
      if (c.idx.some((i) => norm(lines[i].variant2))) return; // this colour is already mapped somewhere
      // A line the Work Order has already saved keeps its saved mapping — blank included (it may
      // have been cleared on purpose): Style Card defaults never override a saved Work Order value.
      if (autoEligible && !c.idx.every((i) => autoEligible(lines[i]))) return;
      for (const index of c.idx) {
        proposals.push({ index, materialKey: mk, colorCardId: c.colorCardId, materialColour: String(colourNameOf(c.colorCardId) ?? "").trim(), productionColor });
      }
    });
  }
  return proposals.sort((a, b) => a.index - b.index);
}

/** Production Color (garment colour) rows to ADD so every Fabric variant's colours have a row to map
 *  to (approved: Fabric variants only — a Trim's colour never becomes a garment colour; Main Fabric
 *  variants name the rows first, then BOM order). Row N is needed when some Fabric material has an
 *  UNMAPPED Nth colour and the Work Order has fewer than N rows; it is named by that colour's label
 *  (labelOf — the colour code, as the Style Card BOM fallback names rows). Returns only the names to
 *  append, in order — never a name already present (case-insensitive) — so once they are added
 *  nothing more is returned (idempotent). Pass the Fabric lines only. */
export function productionRowsToAdd(
  fabricLines: readonly Line[], productionColors: readonly string[], labelOf: (colorCardId: string) => string | null | undefined,
  styleColours?: StyleColourOrder,
  autoEligible?: AutoEligible,
): string[] {
  const existing = distinctProductionColors(productionColors);
  // No row yet: the Work Order's own first-row population (Style colorways / Main Fabric) applies.
  // ONE row: it takes every material's colours (positionalColourProposals) — a material's extra
  // Material Colors are shades of that one garment colour, never new garment colourways (2026-11-26).
  if (existing.length <= 1) return [];
  const taken = new Set(existing.map(norm));
  const isMain = (mk: string) => fabricLines.some((l) => materialKeyOf(l, "fabric") === mk && (l.isMaster || l.mainFabric));
  const materials = [...materialColoursInOrder(fabricLines, "fabric", styleColours)]
    .map(([mk, colours], order) => ({ mk, colours, main: isMain(mk), order }))
    .sort((a, b) => (Number(b.main) - Number(a.main)) || a.order - b.order);
  // "Still to place": unmapped AND not a line the Work Order already saved (see AutoEligible).
  const unmapped = (c: { idx: number[] }) => !c.idx.some((i) => norm(fabricLines[i].variant2)) && (!autoEligible || c.idx.every((i) => autoEligible(fabricLines[i])));
  const needed = Math.max(0, ...materials.map((m) => {
    let last = -1;
    m.colours.forEach((c, i) => { if (i >= existing.length && unmapped(c)) last = i; });
    return last + 1;
  }));
  const add: string[] = [];
  for (let position = existing.length; position < needed; position++) {
    // Prefer a material whose colour at this position is still unmapped, then any colour there.
    const candidates = [
      ...materials.filter((m) => m.colours[position] && unmapped(m.colours[position])),
      ...materials.filter((m) => m.colours[position]),
    ].map((m) => String(labelOf(m.colours[position].colorCardId) ?? "").trim()).filter(Boolean);
    const name = candidates.find((n) => !taken.has(norm(n)));
    if (!name) break; // no usable distinct name — stop rather than shift later rows' positions
    taken.add(norm(name));
    add.push(name);
  }
  return add;
}

/** Material Colors that stay mapped to NO Production Color even after the automatic proposals —
 *  the material has more colours than Production Color rows, or the colour's row was already mapped
 *  by hand to another colour. Shown to the user (they produce no requirement), never dropped silently. */
export function unplacedColours(lines: readonly Line[], lineType: string, productionColors: readonly string[], styleColours?: StyleColourOrder, autoEligible?: AutoEligible): { materialKey: string; colorCardId: string }[] {
  if (!distinctProductionColors(productionColors).length) return [];
  const proposed = new Set(positionalColourProposals(lines, lineType, productionColors, () => null, styleColours, autoEligible).map((p) => `${p.materialKey}|${p.colorCardId}`));
  const out: { materialKey: string; colorCardId: string }[] = [];
  for (const [mk, colours] of materialColoursInOrder(lines, lineType, styleColours)) {
    for (const c of colours) {
      if (!c.idx.some((i) => norm(lines[i].variant2)) && !proposed.has(`${mk}|${c.colorCardId}`)) out.push({ materialKey: mk, colorCardId: c.colorCardId });
    }
  }
  return out;
}

/** A BOM line's identity for Refresh Style Card: (material card, Variant-1, Material Color). Fabric Code alone
 *  is not unique (FABRIC-00003 is both F1 and F2) and a multi-colour row is one line per colour. */
export const styleLineIdentity = (lineType: string, l: Line) =>
  [lineType, l?.inventoryId ?? "", norm(l?.variant1), String(l?.colorCardId ?? "").trim()].join("|");

/** Refresh Style Card: the Style Card's lines (Work Order shape — the Transfer preview) that the Work Order's
 *  own lines of that type do not have, counted (two identical Style lines need two Work Order lines), in
 *  Style Card order. Work Order lines are never matched away by anything but their identity. */
export function missingStyleLines(lineType: string, own: readonly Line[], styleLines: readonly Line[]): Line[] {
  const pool = new Map<string, number>();
  for (const l of own) pool.set(styleLineIdentity(lineType, l), (pool.get(styleLineIdentity(lineType, l)) ?? 0) + 1);
  return styleLines.filter((l) => {
    const k = styleLineIdentity(lineType, l);
    const n = pool.get(k) ?? 0;
    if (n > 0) { pool.set(k, n - 1); return false; }
    return true;
  });
}

/** Saved Style Card Colorways (Production Colors, by name) that the Work Order's C/S Details has no row
 *  for yet — compared case-insensitively, in Colorway order, each once. Existing rows are never touched;
 *  the caller appends these (zero quantities). Never invents a colour: only names from `colorwayNames`. */
export function missingColorwayRows(colorwayNames: readonly string[], productionColors: readonly string[]): string[] {
  const taken = new Set(productionColors.map(norm).filter(Boolean));
  const out: string[] = [];
  for (const raw of colorwayNames) {
    const name = String(raw ?? "").trim();
    if (!name || taken.has(norm(name))) continue;
    taken.add(norm(name));
    out.push(name);
  }
  return out;
}

/** ONE → 2+ Production Colors (user decision 2026-11-27, W/O-000217): while the Work Order had a single
 *  Production Color `from`, the one-row rule mapped every Material Color to it. When rows are added, the
 *  lines mapped to `from` are re-assigned by the position rule: a line whose position now points at
 *  another row gets its Variant-2 CLEARED here (the caller's proposals then place it — pending until
 *  Save); a line whose position is still `from`, or that has no row (more colours than rows), keeps
 *  `from`. Lines mapped to any other row, and no-colour lines, are never changed. No-op unless `from` is
 *  one of 2+ rows. */
export function remapFromSingleRow(lines: readonly Line[], lineType: string, productionColors: readonly string[], from: string | null | undefined): Line[] {
  const rows = distinctProductionColors(productionColors);
  if (!from || rows.length < 2 || !rows.some((r) => norm(r) === norm(from))) return lines as Line[];
  const onFrom = (l: Line) => !!l?.colorCardId && norm(l.variant2) === norm(from);
  if (!lines.some(onFrom)) return lines as Line[];
  const base = lines.map((l) => (onFrom(l) ? { ...l, variant2: "" } : l));
  const moving = new Set(positionalColourProposals(base, lineType, rows, () => null)
    .filter((p) => norm(p.productionColor) !== norm(from) && onFrom(lines[p.index]))
    .map((p) => p.index));
  return lines.map((l, i) => (moving.has(i) ? { ...l, variant2: "" } : l));
}

/** The confirmed proposals applied: Variant-2 set on exactly those lines; nothing else changes. */
export function applyMatchingColourProposals(lines: readonly Line[], proposals: readonly MatchingColourProposal[]): Line[] {
  const out = lines.map((l) => ({ ...l }));
  for (const p of proposals) {
    const l = out[p.index];
    if (!l || l.colorCardId !== p.colorCardId || norm(l.variant2)) throw new Error("The BOM changed since the preview — reload and try again.");
    l.variant2 = p.productionColor;
  }
  return out;
}
