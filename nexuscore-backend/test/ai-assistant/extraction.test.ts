// AI Chat V2 — structured extraction checks (pure functions; no model, no database).
// Run: npm run test:ai-assistant
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  EvidenceIndex,
  extractionSchema,
  fieldsFor,
  InvalidModelOutput,
  parseDateLoose,
  parseModelJson,
  parseNumberLoose,
  validateExtraction,
} from '../../src/modules/ai-assistant/extraction';

const DOC = {
  text:
    '[Page 1]\nPURCHASE ORDER\nPO No: PO-7781\nDate: 14/03/2026\nSupplier: Acme Textiles Ltd\nBuyer: Nexus Apparel\n' +
    'Currency: USD\n\n[Page 2]\nItem | Qty | Unit | Price | Amount\nCotton twill 240gsm | 1,200 | m | 3.50 | 4,200.00\n' +
    'Total: USD 4,200.00\nPayment: 60 days after delivery',
  segments: [
    { label: 'Page 1', page: 1, offset: 0 },
    { label: 'Page 2', page: 2, offset: 117 },
  ],
};
DOC.segments[1].offset = DOC.text.indexOf('[Page 2]');

const f = (value: string | null, evidence: string | null, confidence = 'high') => ({ value, evidence, confidence });
const FIELDS = fieldsFor(['documentType', 'documentNumber', 'documentDate', 'supplierName', 'totalAmount', 'taxAmount', 'paymentTerms']);

test('parseNumberLoose handles thousands/decimal separators and rejects non-numbers', () => {
  assert.equal(parseNumberLoose('4,200.00'), 4200);
  assert.equal(parseNumberLoose('USD 4,200.00'), 4200);
  assert.equal(parseNumberLoose('1.234,50'), 1234.5);
  assert.equal(parseNumberLoose('12,5'), 12.5);
  assert.equal(parseNumberLoose('1,234,567'), 1234567);
  assert.equal(parseNumberLoose('(250.00)'), -250);
  assert.equal(parseNumberLoose('PKR 12,000/-'), 12000);
  assert.equal(parseNumberLoose('N/A'), null);
  assert.equal(parseNumberLoose('3 and 4'), null);
});

test('parseDateLoose returns ISO dates and flags ambiguous day/month', () => {
  assert.deepEqual(parseDateLoose('2026-03-14'), { iso: '2026-03-14', ambiguous: false });
  assert.deepEqual(parseDateLoose('14/03/2026'), { iso: '2026-03-14', ambiguous: false });
  assert.deepEqual(parseDateLoose('03/14/2026'), { iso: '2026-03-14', ambiguous: false });
  assert.deepEqual(parseDateLoose('04/05/2026'), { iso: '2026-05-04', ambiguous: true });
  assert.deepEqual(parseDateLoose('14 March 2026'), { iso: '2026-03-14', ambiguous: false });
  assert.deepEqual(parseDateLoose('March 14, 2026'), { iso: '2026-03-14', ambiguous: false });
  assert.deepEqual(parseDateLoose('14-Mar-26'), { iso: '2026-03-14', ambiguous: false });
  assert.equal(parseDateLoose('31/02/2026'), null);
  assert.equal(parseDateLoose('next Monday'), null);
});

test('parseModelJson rejects invalid JSON and non-objects; tolerates code fences', () => {
  assert.throws(() => parseModelJson('{"fields": '), InvalidModelOutput);
  assert.throws(() => parseModelJson('[1,2]'), InvalidModelOutput);
  assert.throws(() => parseModelJson('Sure! Here is the data.'), InvalidModelOutput);
  assert.deepEqual(parseModelJson('```json\n{"a":1}\n```'), { a: 1 });
});

test('valid output: typed values, verified evidence, page numbers, missing fields computed on the backend', () => {
  const out = validateExtraction(
    {
      fields: {
        documentType: f('purchase_order', 'PURCHASE ORDER'),
        documentNumber: f('PO-7781', 'PO No: PO-7781'),
        documentDate: f('14/03/2026', 'Date: 14/03/2026'),
        supplierName: f('Acme Textiles Ltd', 'Supplier: Acme Textiles Ltd'),
        totalAmount: f('USD 4,200.00', 'Total: USD 4,200.00'),
        taxAmount: f(null, null),
        // paymentTerms omitted entirely by the model
      },
      lineItems: [{ description: 'Cotton twill 240gsm', quantity: '1,200', unit: 'm', unitPrice: '3.50', amount: '4,200.00', evidence: 'Cotton twill 240gsm | 1,200 | m | 3.50 | 4,200.00' }],
    },
    FIELDS,
    DOC,
  );
  const by = Object.fromEntries(out.fields.map((x) => [x.key, x]));
  assert.equal(out.documentType, 'purchase_order');
  assert.equal(by.documentNumber.value, 'PO-7781');
  assert.equal(by.documentNumber.verified, true);
  assert.equal(by.documentNumber.page, 1);
  assert.equal(by.documentDate.value, '2026-03-14');
  assert.equal(by.totalAmount.value, 4200);
  assert.equal(by.totalAmount.page, 2);
  assert.equal(by.totalAmount.confidence, 'high');
  assert.equal(by.documentType.verified, false, 'a category is never "verified" by quote');
  assert.equal(by.documentType.confidence, 'medium', 'category confidence is capped at medium');
  assert.deepEqual(out.missingFields.sort(), ['paymentTerms', 'taxAmount']);
  assert.equal(by.taxAmount.value, null);
  assert.equal(by.taxAmount.confidence, null);
  assert.equal(out.lineItems.length, 1);
  assert.deepEqual(
    { q: out.lineItems[0].quantity, p: out.lineItems[0].unitPrice, a: out.lineItems[0].amount, v: out.lineItems[0].verified, pg: out.lineItems[0].page },
    { q: 1200, p: 3.5, a: 4200, v: true, pg: 2 },
  );
});

test('hallucinated evidence or a value not in its evidence is downgraded to low and flagged', () => {
  const out = validateExtraction(
    {
      fields: {
        documentNumber: f('PO-9999', 'PO No: PO-9999'), // invented: quote not in document
        supplierName: f('Globex Corp', 'Supplier: Acme Textiles Ltd'), // real quote, wrong value
        totalAmount: f('5,000.00', null, 'high'), // no evidence at all
      },
      lineItems: [{ description: 'Silk', quantity: '10', unit: 'm', unitPrice: '9', amount: '90', evidence: 'Silk | 10 | m | 9 | 90' }],
    },
    FIELDS,
    DOC,
  );
  const by = Object.fromEntries(out.fields.map((x) => [x.key, x]));
  for (const key of ['documentNumber', 'supplierName', 'totalAmount']) {
    assert.equal(by[key].verified, false, key);
    assert.equal(by[key].confidence, 'low', key);
  }
  // The value is still shown (as low-confidence, unverified) — not silently replaced or invented.
  assert.equal(by.documentNumber.value, 'PO-9999');
  assert.ok(out.warnings.some((w) => /Document number: the quoted evidence was not found/.test(w)));
  assert.ok(out.warnings.some((w) => /Supplier \/ seller: the quoted evidence does not contain this value/.test(w)));
  assert.ok(out.warnings.some((w) => /Total amount: no supporting quote/.test(w)));
  assert.equal(out.lineItems[0].verified, false);
  assert.ok(out.warnings.some((w) => /1 line item\(s\) could not be matched/.test(w)));
});

test('wrong types and unparseable values become null (never guessed); unknown keys are ignored', () => {
  const out = validateExtraction(
    {
      fields: {
        documentNumber: { value: 7781, evidence: 'PO No: PO-7781', confidence: 'high' }, // number, not string
        documentDate: f('sometime in spring', 'Date: 14/03/2026'),
        totalAmount: f('N/A', 'Total: USD 4,200.00'),
        documentType: f('memo', 'PURCHASE ORDER'),
        supplierName: 'Acme', // not an object
        injected: f('DROP TABLE', 'x'),
      },
      lineItems: 'none',
      extra: { anything: true },
    },
    FIELDS,
    DOC,
  );
  const by = Object.fromEntries(out.fields.map((x) => [x.key, x]));
  for (const key of ['documentNumber', 'documentDate', 'totalAmount', 'documentType', 'supplierName']) assert.equal(by[key].value, null, key);
  assert.equal(by.documentDate.rawValue, 'sometime in spring');
  assert.ok(!out.fields.some((x) => x.key === 'injected'));
  assert.deepEqual(out.lineItems, []);
  assert.ok(out.missingFields.includes('documentNumber') && out.missingFields.includes('totalAmount'));
  assert.ok(out.warnings.some((w) => /Line items: the AI output was invalid/.test(w)));
});

test('output without a fields object is rejected as invalid model output', () => {
  assert.throws(() => validateExtraction({ lineItems: [] }, FIELDS, DOC), InvalidModelOutput);
  assert.throws(() => validateExtraction({ fields: [] }, FIELDS, DOC), InvalidModelOutput);
});

test('evidence matching tolerates whitespace/quote/dash differences from PDF text', () => {
  const idx = new EvidenceIndex(DOC);
  assert.deepEqual(idx.locate('Supplier:   Acme  Textiles Ltd'), { found: true, page: 1 });
  assert.deepEqual(idx.locate('PO No: PO‑7781'), { found: true, page: 1 });
  assert.equal(idx.locate('Supplier: Initech').found, false);
  assert.equal(idx.locate(' ').found, false);
});

test('schema handed to the runtime requires every requested field and forbids extra keys', () => {
  const schema: any = extractionSchema(fieldsFor(['documentNumber', 'totalAmount']));
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.properties.fields.required, ['documentNumber', 'totalAmount']);
  assert.equal(schema.properties.fields.additionalProperties, false);
  assert.deepEqual(schema.properties.fields.properties.totalAmount.required, ['value', 'evidence', 'confidence']);
  assert.equal(schema.properties.lineItems.maxItems, 50);
});
