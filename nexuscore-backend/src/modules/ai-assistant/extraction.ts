// Structured extraction: field catalogue, the JSON schema the model must follow, and the backend
// checks applied to whatever the model returns. Pure functions (no Nest), unit-tested directly.
//
// The model's own confidence is not trusted on its own:
//   - output is re-validated against the schema here (unknown keys dropped, wrong types rejected);
//   - each value is parsed into its declared type (number/date/enum) — unparseable -> null;
//   - each value's evidence quote must occur in the document text, and must contain the value;
//     otherwise the field is marked unverified and its confidence is lowered to "low";
//   - missingFields is computed here from the requested fields, never taken from the model;
//   - nothing is ever invented: a missing value stays null.
// Results are returned to the requesting user only and are never saved into ERP records.

import type { ExtractedDocument } from './document-text.extract';

export type FieldType = 'string' | 'number' | 'date' | 'enum';
export type Confidence = 'high' | 'medium' | 'low';

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  description: string;
  options?: string[];
}

export const DOCUMENT_TYPES = [
  'purchase_order',
  'invoice',
  'quotation',
  'delivery_note',
  'packing_list',
  'tech_pack',
  'contract',
  'letter',
  'report',
  'other',
];

export const EXTRACTION_FIELDS: FieldDef[] = [
  { key: 'documentType', label: 'Document type', type: 'enum', options: DOCUMENT_TYPES, description: 'The kind of document.' },
  { key: 'documentNumber', label: 'Document number', type: 'string', description: 'The document\'s own number (PO, invoice, quotation number...).' },
  { key: 'documentDate', label: 'Document date', type: 'date', description: 'The date the document was issued.' },
  { key: 'dueDate', label: 'Delivery / due date', type: 'date', description: 'Delivery, shipment or payment due date.' },
  { key: 'supplierName', label: 'Supplier / seller', type: 'string', description: 'Company that sells or supplies.' },
  { key: 'customerName', label: 'Customer / buyer', type: 'string', description: 'Company that buys or orders.' },
  { key: 'reference', label: 'Reference', type: 'string', description: 'Order, style or other reference the document mentions.' },
  { key: 'currency', label: 'Currency', type: 'string', description: 'Currency of the amounts (e.g. USD, PKR, EUR).' },
  { key: 'totalAmount', label: 'Total amount', type: 'number', description: 'Grand total amount, usually on a line starting with "Total".' },
  { key: 'taxAmount', label: 'Tax amount', type: 'number', description: 'Tax / VAT / GST amount.' },
  { key: 'paymentTerms', label: 'Payment terms', type: 'string', description: 'Payment terms.' },
  { key: 'deliveryTerms', label: 'Delivery terms', type: 'string', description: 'Delivery or shipping terms (e.g. FOB, CIF).' },
  { key: 'deliveryAddress', label: 'Delivery address', type: 'string', description: 'Ship-to or delivery address.' },
  { key: 'contactName', label: 'Contact person', type: 'string', description: 'Named contact person.' },
  { key: 'contactEmail', label: 'Contact email', type: 'string', description: 'Contact email address.' },
  { key: 'contactPhone', label: 'Contact phone', type: 'string', description: 'Contact phone number.' },
];

export const EXTRACTION_FIELD_KEYS = EXTRACTION_FIELDS.map((f) => f.key);
export const MAX_LINE_ITEMS = 50;
const MAX_VALUE_CHARS = 300;
const MAX_EVIDENCE_CHARS = 300;
const LINE_NUMERIC = ['quantity', 'unitPrice', 'amount'] as const;

export function fieldsFor(keys?: string[] | null): FieldDef[] {
  if (!keys?.length) return EXTRACTION_FIELDS;
  const wanted = new Set(keys);
  return EXTRACTION_FIELDS.filter((f) => wanted.has(f.key));
}

// How each type is described to the model. Values are always requested *as written* (the backend
// parses them): labelling a field plainly "number" made Qwen3-4B return null for totals written
// with a currency ("USD 4,200.00") — measured against the local runtime, see live-runtime.test.ts.
const TYPE_HINT: Record<FieldType, (f: FieldDef) => string> = {
  string: () => 'text',
  number: () => 'amount or number, copied as written, e.g. "USD 1,234.00"',
  date: () => 'date, copied as written',
  enum: (f) => `one of: ${f.options!.join(', ')}`,
};

export function fieldGuide(fields: FieldDef[]): string {
  return fields.map((f) => `- ${f.key} (${TYPE_HINT[f.type](f)}): ${f.description}`).join('\n');
}

const nullableString = (maxLength: number) => ({ type: ['string', 'null'], maxLength });

/** JSON schema handed to llama-server (grammar-constrained generation). */
export function extractionSchema(fields: FieldDef[]): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  for (const f of fields) {
    props[f.key] = {
      type: 'object',
      additionalProperties: false,
      required: ['value', 'evidence', 'confidence'],
      properties: {
        value: f.type === 'enum' ? { anyOf: [{ type: 'string', enum: f.options }, { type: 'null' }] } : nullableString(MAX_VALUE_CHARS),
        evidence: nullableString(MAX_EVIDENCE_CHARS),
        confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
      },
    };
  }
  return {
    type: 'object',
    additionalProperties: false,
    required: ['fields', 'lineItems'],
    properties: {
      fields: { type: 'object', additionalProperties: false, required: fields.map((f) => f.key), properties: props },
      lineItems: {
        type: 'array',
        maxItems: MAX_LINE_ITEMS,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['description', 'quantity', 'unit', 'unitPrice', 'amount', 'evidence'],
          properties: {
            description: nullableString(MAX_VALUE_CHARS),
            quantity: nullableString(40),
            unit: nullableString(40),
            unitPrice: nullableString(40),
            amount: nullableString(40),
            evidence: nullableString(MAX_EVIDENCE_CHARS),
          },
        },
      },
    },
  };
}

// ── parsing model output ────────────────────────────────────────────────────────────────────

export class InvalidModelOutput extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'InvalidModelOutput';
  }
}

/** JSON.parse with code-fence tolerance; throws InvalidModelOutput when it is not a JSON object. */
export function parseModelJson(content: string): Record<string, any> {
  const trimmed = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new InvalidModelOutput('not JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new InvalidModelOutput('not an object');
  return parsed as Record<string, any>;
}

const asNullableString = (v: unknown, max: number): string | null | undefined => {
  if (v === null) return null;
  if (typeof v !== 'string') return undefined; // invalid
  const s = v.replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};

// ── value parsing ───────────────────────────────────────────────────────────────────────────

/** "1,234.50", "1.234,50", "(250.00)", "PKR 12,000/-" -> number; null when not exactly one number. */
export function parseNumberLoose(raw: string): number | null {
  const negative = /^\s*\(.*\)\s*$/.test(raw) || /^\s*-/.test(raw.replace(/^[^\d-]*/, ''));
  const nums = raw.match(/\d[\d.,\s']*\d|\d/g);
  if (!nums || nums.length !== 1) return null;
  let s = nums[0].replace(/[\s']/g, '');
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    const dec = lastComma > lastDot ? ',' : '.';
    const thou = dec === ',' ? '.' : ',';
    s = s.split(thou).join('').replace(dec, '.');
  } else if (lastComma >= 0) {
    // "12,000" / "1,234,567" are thousands; "12,5" is a decimal comma.
    s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  } else if (lastDot >= 0 && /^\d{1,3}(\.\d{3}){2,}$/.test(s)) {
    s = s.replace(/\./g, ''); // "1.234.567"
  }
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? (negative ? -n : n) : null;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const iso = (y: number, m: number, d: number): string | null => {
  if (y < 100) y += 2000;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

/**
 * Parses common written dates to ISO yyyy-mm-dd. Numeric d/m/y vs m/d/y: decided by a part > 12,
 * otherwise day-first (the convention of the ERP's users) and flagged `ambiguous`.
 */
export function parseDateLoose(raw: string): { iso: string; ambiguous: boolean } | null {
  const s = raw.trim().toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, '$1');
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ t].*)?$/);
  if (m) {
    const v = iso(+m[1], +m[2], +m[3]);
    return v ? { iso: v, ambiguous: false } : null;
  }
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (m) {
    const a = +m[1];
    const b = +m[2];
    const y = +m[3];
    if (a > 12 && b <= 12) return wrap(iso(y, b, a), false);
    if (b > 12 && a <= 12) return wrap(iso(y, a, b), false);
    return wrap(iso(y, b, a), a !== b);
  }
  m = s.match(/^(\d{1,2})[\s-]+([a-z]+)\.?,?[\s-]+(\d{2}|\d{4})$/);
  if (m && monthOf(m[2])) return wrap(iso(+m[3], monthOf(m[2])!, +m[1]), false);
  m = s.match(/^([a-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m && monthOf(m[1])) return wrap(iso(+m[3], monthOf(m[1])!, +m[2]), false);
  return null;
}

/** "mar", "march", "sept", "september" -> month number; anything else -> undefined. */
function monthOf(name: string): number | undefined {
  const n = MONTHS[name.slice(0, 4)] ?? MONTHS[name.slice(0, 3)];
  if (!n) return undefined;
  const full = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'][n - 1];
  return full.startsWith(name) || name === 'sept' ? n : undefined;
}

const wrap = (v: string | null, ambiguous: boolean) => (v ? { iso: v, ambiguous } : null);

// ── evidence verification ───────────────────────────────────────────────────────────────────

const normalise = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
const compact = (s: string) => normalise(s).replace(/\s+/g, '');
const digits = (s: string) => s.replace(/\D/g, '');

/** Pre-normalised document text (whole and per page/sheet) for repeated evidence look-ups. */
export class EvidenceIndex {
  private readonly whole: string;
  private readonly wholeCompact: string;
  private readonly parts: Array<{ page?: number; norm: string; compact: string }>;

  constructor(doc: Pick<ExtractedDocument, 'text' | 'segments'>) {
    this.whole = normalise(doc.text);
    this.wholeCompact = compact(doc.text);
    const segs = doc.segments ?? [];
    this.parts = segs.map((s, i) => {
      const slice = doc.text.slice(s.offset, i + 1 < segs.length ? segs[i + 1].offset : undefined);
      return { page: s.page, norm: normalise(slice), compact: compact(slice) };
    });
  }

  /** Whether the evidence occurs in the document (whitespace-insensitive), and on which page. */
  locate(evidence: string): { found: boolean; page: number | null } {
    const n = normalise(evidence);
    const c = compact(evidence);
    if (c.length < 2) return { found: false, page: null };
    const found = this.whole.includes(n) || this.wholeCompact.includes(c);
    if (!found) return { found: false, page: null };
    const part = this.parts.find((p) => p.norm.includes(n) || p.compact.includes(c));
    return { found: true, page: part?.page ?? null };
  }
}

/** Whether the evidence actually contains the (as-written) value. */
export function evidenceSupports(type: FieldType, rawValue: string, evidence: string): boolean {
  if (type === 'number') {
    const d = digits(rawValue);
    return d.length > 0 && digits(evidence).includes(d);
  }
  if (type === 'enum') return true; // a category, not a quote; the evidence check alone applies
  const v = compact(rawValue);
  return v.length > 0 && compact(evidence).includes(v);
}

// ── result assembly ─────────────────────────────────────────────────────────────────────────

export interface ExtractedField {
  key: string;
  label: string;
  type: FieldType;
  /** Parsed value: string, number, ISO date (yyyy-mm-dd) or enum option; null when missing/invalid. */
  value: string | number | null;
  /** The value as written in the document (as returned by the model). */
  rawValue: string | null;
  confidence: Confidence | null;
  evidence: string | null;
  page: number | null;
  verified: boolean;
}

export interface ExtractedLineItem {
  description: string | null;
  quantity: number | null;
  unit: string | null;
  unitPrice: number | null;
  amount: number | null;
  evidence: string | null;
  page: number | null;
  verified: boolean;
}

export interface ExtractionCore {
  documentType: string | null;
  fields: ExtractedField[];
  lineItems: ExtractedLineItem[];
  missingFields: string[];
  warnings: string[];
}

const CONF_RANK: Record<Confidence, number> = { low: 0, medium: 1, high: 2 };
const minConfidence = (a: Confidence, b: Confidence): Confidence => (CONF_RANK[a] <= CONF_RANK[b] ? a : b);

export function validateExtraction(output: Record<string, any>, fields: FieldDef[], doc: Pick<ExtractedDocument, 'text' | 'segments'>): ExtractionCore {
  const warnings: string[] = [];
  const index = new EvidenceIndex(doc);
  const rawFields = output.fields && typeof output.fields === 'object' && !Array.isArray(output.fields) ? output.fields : null;
  if (!rawFields) throw new InvalidModelOutput('fields missing');

  const result: ExtractedField[] = fields.map((f) => {
    const empty: ExtractedField = { key: f.key, label: f.label, type: f.type, value: null, rawValue: null, confidence: null, evidence: null, page: null, verified: false };
    const entry = rawFields[f.key];
    if (entry === undefined || entry === null) return empty;
    if (typeof entry !== 'object' || Array.isArray(entry)) {
      warnings.push(`${f.label}: the AI output for this field was invalid and was ignored.`);
      return empty;
    }
    const raw = asNullableString(entry.value, MAX_VALUE_CHARS);
    const evidence = asNullableString(entry.evidence, MAX_EVIDENCE_CHARS);
    const modelConf: Confidence = ['high', 'medium', 'low'].includes(entry.confidence) ? entry.confidence : 'low';
    if (raw === undefined || evidence === undefined) {
      warnings.push(`${f.label}: the AI output for this field was invalid and was ignored.`);
      return empty;
    }
    if (raw === null) return empty;

    let value: string | number | null = null;
    if (f.type === 'number') {
      value = parseNumberLoose(raw);
      if (value === null) warnings.push(`${f.label}: "${raw}" is not a valid number, so it was left empty.`);
    } else if (f.type === 'date') {
      const d = parseDateLoose(raw);
      if (!d) warnings.push(`${f.label}: "${raw}" is not a recognisable date, so it was left empty.`);
      else {
        value = d.iso;
        if (d.ambiguous) warnings.push(`${f.label}: "${raw}" could be day/month or month/day; it was read as day/month (${d.iso}). Please check.`);
      }
    } else if (f.type === 'enum') {
      const opt = raw.toLowerCase().replace(/[\s-]+/g, '_');
      value = f.options!.includes(opt) ? opt : null;
      if (value === null) warnings.push(`${f.label}: "${raw}" is not one of the allowed values, so it was left empty.`);
    } else {
      value = raw;
    }
    if (value === null) return { ...empty, rawValue: raw };

    const loc = evidence ? index.locate(evidence) : { found: false, page: null };
    const supports = !!evidence && evidenceSupports(f.type, raw, evidence);
    let verified = loc.found && supports;
    // A category (document type) has no exact quote; it is never "verified" from evidence alone.
    if (f.type === 'enum') verified = false;
    let confidence: Confidence = modelConf;
    if (f.type === 'enum') confidence = minConfidence(modelConf, 'medium');
    else if (!verified) {
      confidence = 'low';
      warnings.push(
        !evidence
          ? `${f.label}: no supporting quote was given — check this value against the document.`
          : !loc.found
            ? `${f.label}: the quoted evidence was not found in the document — check this value.`
            : `${f.label}: the quoted evidence does not contain this value — check it.`,
      );
    }
    return { ...empty, value, rawValue: raw, confidence, evidence, page: loc.page, verified };
  });

  const lineItems: ExtractedLineItem[] = [];
  const rawItems = Array.isArray(output.lineItems) ? output.lineItems : [];
  if (output.lineItems !== undefined && !Array.isArray(output.lineItems)) warnings.push('Line items: the AI output was invalid and was ignored.');
  if (rawItems.length > MAX_LINE_ITEMS) warnings.push(`Only the first ${MAX_LINE_ITEMS} line items are shown.`);
  let unverifiedItems = 0;
  for (const it of rawItems.slice(0, MAX_LINE_ITEMS)) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) continue;
    const description = asNullableString(it.description, MAX_VALUE_CHARS) ?? null;
    const unit = asNullableString(it.unit, 40) ?? null;
    const evidence = asNullableString(it.evidence, MAX_EVIDENCE_CHARS) ?? null;
    const nums: Record<string, number | null> = {};
    let numbersSupported = true;
    for (const k of LINE_NUMERIC) {
      const raw = asNullableString(it[k], 40) ?? null;
      nums[k] = raw === null ? null : parseNumberLoose(raw);
      if (raw !== null && evidence && !evidenceSupports('number', raw, evidence)) numbersSupported = false;
    }
    if (!description && nums.quantity === null && nums.amount === null && nums.unitPrice === null) continue;
    const loc = evidence ? index.locate(evidence) : { found: false, page: null };
    const verified = loc.found && numbersSupported;
    if (!verified) unverifiedItems++;
    lineItems.push({
      description,
      quantity: nums.quantity,
      unit,
      unitPrice: nums.unitPrice,
      amount: nums.amount,
      evidence,
      page: loc.page,
      verified,
    });
  }
  if (unverifiedItems) warnings.push(`${unverifiedItems} line item(s) could not be matched to the document text — check them.`);

  const docType = result.find((f) => f.key === 'documentType');
  return {
    documentType: (docType?.value as string | null) ?? null,
    fields: result,
    lineItems,
    missingFields: result.filter((f) => f.value === null).map((f) => f.key),
    warnings,
  };
}
