// Bill of Materials (BOM) extraction — a separate extraction profile for product / tech-pack PDFs (PLM
// exports such as "Bill of Materials … Displaying 4 groups and 8 results"). Pure functions, unit-tested.
//
// Why a separate profile: the generic extraction has no place for a BOM's columns (group, material
// reference, composition, colour, GSM), so GSM ended up as a "quantity" and rows were dropped. Here:
//   - every BOM column has its own field; fabric weight / GSM goes to `specification`, NEVER to a
//     quantity; the document's "Common Qty" is kept exactly as written (`statedQty`) and is NOT treated
//     as per-garment consumption; `consumption` is only filled when the document states a consumption;
//   - a field the document does not state is null — shown to the user as "Not specified";
//   - every value must be found in the document text (whitespace / line-wrap tolerant), else the entry
//     is flagged unverified; nothing is invented or recalculated;
//   - completeness is checked against what the document itself declares ("Displaying N groups and M
//     results", the group legend "FABRIC (2)"); a shortfall is reported as INCOMPLETE, never hidden.
// Results are returned to the requesting user only and are never saved into ERP records.

import type { ExtractedDocument } from './document-text.extract';
import { EvidenceIndex, InvalidModelOutput } from './extraction';

export const MAX_BOM_ENTRIES = 50;
const MAX = 300;

/** Fields of one BOM entry (model output = raw strings as written, or null when not stated). */
export const BOM_FIELDS = [
  ['group', 'BOM group as the document names it (e.g. FABRIC, TREATMENT, ACCESSORIES, ARTWORK)'],
  ['placement', 'Placement / part of the garment (e.g. Main Material, Outer Shell, Zip, Necktape)'],
  ['materialRef', 'Material reference / code, copied exactly (e.g. #REFERENT/KNIT/FLEECE/REC/00007)'],
  ['description', 'Material description'],
  ['comment', 'Comment column (e.g. where it is used)'],
  ['csrAttribute', 'CSR attribute (e.g. Recycled Fibers)'],
  ['composition', 'Fibre composition with percentages, copied exactly (e.g. 70% Cotton, 30% Polyester)'],
  ['specification', 'Specification / details such as fabric weight or GSM (e.g. 260 gsm) — NOT a quantity'],
  ['statedQty', 'The "Common Qty" (or Qty) value exactly as printed in the document'],
  ['consumption', 'Per-garment consumption ONLY if the document explicitly states a consumption; otherwise null'],
  ['colors', 'Colour references for this entry, copied exactly, separated by " / " (e.g. MIXED ECRU 5 - Swatch / TOBACCO BROWN - 17-1327 TCX)'],
  ['evidence', 'A short passage (under 200 characters) copied word for word from the document row'],
] as const;
export type BomFieldKey = (typeof BOM_FIELDS)[number][0];

const nullable = (maxLength = MAX) => ({ type: ['string', 'null'], maxLength });

/** JSON schema handed to llama-server (grammar-constrained). Every field required (null when absent). */
export function bomSchema(): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['entries'],
    properties: {
      entries: {
        type: 'array',
        maxItems: MAX_BOM_ENTRIES,
        items: {
          type: 'object',
          additionalProperties: false,
          required: BOM_FIELDS.map(([k]) => k),
          properties: Object.fromEntries(BOM_FIELDS.map(([k]) => [k, nullable(k === 'evidence' ? 300 : MAX)])),
        },
      },
    },
  };
}

export const BOM_INSTRUCTION =
  'The document above contains a Bill of Materials (BOM) table. Its text was extracted from a PDF, so table cells may be wrapped over ' +
  'several lines, and the group names may be listed separately (e.g. "FABRIC (2)", "TREATMENT (1)") — assign the rows to the groups ' +
  'in table order using those counts. Answer with JSON only, matching the required schema.\n' +
  'List EVERY row of the BOM table, in table order — do not skip, merge or summarise rows, and include short rows (e.g. a finishing or ' +
  'treatment row) and artwork rows. For each row fill these fields, copying values exactly as written (numbers, percentages, units, ' +
  'codes and colour references unchanged); use null for anything the row does not state — never guess:\n' +
  BOM_FIELDS.map(([k, d]) => `- ${k}: ${d}`).join('\n') +
  '\nImportant: GSM / fabric weight (e.g. "260 gsm") is a specification, never a quantity or a consumption. Copy the Common Qty exactly as ' +
  'printed, even if it is 0, and do not convert it into a consumption.';

// ── Document scope: the BOM pages ────────────────────────────────────────────────────────────

const BOM_PAGE = /bill\s+of\s+materials?|\bB\.?O\.?M\b/i;

/**
 * The pages of the document that are its Bill of Materials (page text mentions "Bill of Materials"),
 * as their own ExtractedDocument (segments re-based). Whole document when no page is labelled so.
 * The pages used are always reported to the user.
 */
export function bomPages(doc: ExtractedDocument): { doc: ExtractedDocument; pages: string[]; wholeDocument: boolean } {
  const segs = doc.segments ?? [];
  const parts = segs.map((s, i) => ({ seg: s, text: doc.text.slice(s.offset, segs[i + 1]?.offset ?? doc.text.length) }));
  const picked = parts.filter((p) => BOM_PAGE.test(p.text));
  if (!segs.length || !picked.length) return { doc, pages: [], wholeDocument: true };
  let text = '';
  const segments = picked.map((p) => {
    const seg = { ...p.seg, offset: text.length };
    text += p.text;
    return seg;
  });
  return { doc: { ...doc, text, segments }, pages: picked.map((p) => p.seg.label), wholeDocument: false };
}

/** What the document itself declares: "Displaying 4 groups and 8 results", "FABRIC (2)" … */
export function declaredBom(text: string): { groups: number | null; entries: number | null; byGroup: Array<{ name: string; count: number }> } {
  const m = /displaying\s+(\d+)\s+groups?\s+and\s+(\d+)\s+results?/i.exec(text);
  const byGroup: Array<{ name: string; count: number }> = [];
  for (const g of text.matchAll(/^\s*([A-Z][A-Z &/+-]{1,40}?)\s*\((\d{1,3})\)\s*$/gm)) byGroup.push({ name: g[1].trim(), count: Number(g[2]) });
  return { groups: m ? Number(m[1]) : null, entries: m ? Number(m[2]) : null, byGroup };
}

// ── Validation ───────────────────────────────────────────────────────────────────────────────

export interface BomEntry {
  group: string | null;
  placement: string | null;
  materialRef: string | null;
  description: string | null;
  comment: string | null;
  csrAttribute: string | null;
  composition: string | null;
  specification: string | null;
  statedQty: string | null;
  consumption: string | null;
  colors: string | null;
  evidence: string | null;
  page: number | null;
  /** Every stated value was found in the document text. */
  verified: boolean;
  /** Values the document text does not contain (shown to the user as "check"). */
  unverifiedFields: BomFieldKey[];
}

export interface BomResult {
  entries: BomEntry[];
  /** Groups and counts as found vs as declared by the document (when it declares them). */
  groups: Array<{ name: string; found: number; declared: number | null }>;
  declared: { groups: number | null; entries: number | null };
  /** False when the document declares more entries/groups than were extracted. */
  complete: boolean;
  warnings: string[];
}

const clean = (v: unknown): string | null | undefined => {
  if (v === null) return null;
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/\s+/g, ' ').trim();
  if (!s || /^(null|n\/?a|none|not specified|-|—)$/i.test(s)) return null;
  return s.slice(0, MAX);
};

const normGroup = (s: string | null) => (s ?? '').trim().toUpperCase().replace(/\s+/g, ' ');

export function validateBom(output: Record<string, any>, doc: Pick<ExtractedDocument, 'text' | 'segments'>): BomResult {
  if (!Array.isArray(output?.entries)) throw new InvalidModelOutput('entries missing');
  const index = new EvidenceIndex(doc);
  const warnings: string[] = [];
  if (output.entries.length > MAX_BOM_ENTRIES) warnings.push(`Only the first ${MAX_BOM_ENTRIES} BOM entries are shown.`);
  const entries: BomEntry[] = [];
  for (const raw of output.entries.slice(0, MAX_BOM_ENTRIES)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const e: any = {};
    for (const [k] of BOM_FIELDS) {
      const v = clean(raw[k]);
      e[k] = v === undefined ? null : v;
    }
    if (!e.materialRef && !e.description && !e.placement) continue; // not a row
    // Every stated value must be in the document (colours one by one). A very short value (e.g. a
    // Common Qty of "0") would match almost anywhere, so it must be in its own row's evidence passage,
    // and that passage must itself be in the document.
    const evidenceFound = !!e.evidence && index.locate(e.evidence).found;
    const compactOf = (s: string) => s.replace(/\s+/g, '').toLowerCase();
    const unverified: BomFieldKey[] = [];
    for (const [k] of BOM_FIELDS) {
      if (k === 'evidence' || k === 'group' || e[k] == null) continue;
      const values = k === 'colors' ? String(e[k]).split(/\s+\/\s+(?=[A-Z])/) : [String(e[k])];
      const standalone = (v: string) => new RegExp(`(^|[^\\w.,%])${v.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[^\\w.,%]|$)`).test(String(e.evidence).replace(/\s+/g, ' '));
      const ok = values.every((v) => (compactOf(v).length < 2 ? evidenceFound && standalone(v) : index.locate(v).found));
      if (!ok) unverified.push(k);
    }
    // A "consumption" the document does not literally state is never kept.
    if (e.consumption && unverified.includes('consumption')) {
      warnings.push(`${e.materialRef ?? e.description}: a consumption value not found in the document was removed.`);
      e.consumption = null;
      unverified.splice(unverified.indexOf('consumption'), 1);
    }
    const loc = e.evidence ? index.locate(e.evidence) : { found: false, page: null };
    const anchor = e.materialRef ?? e.description;
    const page = loc.page ?? (anchor ? index.locate(anchor).page : null);
    entries.push({ ...e, page, verified: unverified.length === 0, unverifiedFields: unverified });
  }

  // Completeness against the document's own declaration.
  const decl = declaredBom(doc.text);
  const foundBy = new Map<string, number>();
  for (const e of entries) foundBy.set(normGroup(e.group), (foundBy.get(normGroup(e.group)) ?? 0) + 1);
  const groups = decl.byGroup.length
    ? decl.byGroup.map((g) => ({ name: g.name, found: foundBy.get(normGroup(g.name)) ?? 0, declared: g.count }))
    : [...foundBy].map(([name, found]) => ({ name: name || 'Ungrouped', found, declared: null }));
  let complete = true;
  if (decl.entries != null && entries.length < decl.entries) {
    complete = false;
    warnings.unshift(`Incomplete: the document lists ${decl.entries} BOM entries, but only ${entries.length} were extracted.`);
  }
  for (const g of groups) {
    if (g.declared != null && g.found !== g.declared) {
      complete = false;
      warnings.push(`${g.name}: the document lists ${g.declared}, ${g.found} extracted.`);
    }
  }
  const unv = entries.filter((e) => !e.verified).length;
  if (unv) warnings.push(`${unv} entr${unv === 1 ? 'y has' : 'ies have'} values that were not found in the document text — check them.`);
  if (entries.some((e) => e.statedQty != null)) {
    warnings.push('"Stated qty" is the Common Qty exactly as printed in the document; it is not a confirmed per-garment consumption.');
  }
  return { entries, groups, declared: { groups: decl.groups, entries: decl.entries }, complete, warnings };
}
