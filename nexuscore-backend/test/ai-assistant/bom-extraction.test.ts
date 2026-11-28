// Bill of Materials extraction profile (extraction-bom.ts) — pure functions on a SYNTHETIC tech-pack whose
// text has the same shape as a real PLM PDF export (wrapped table cells, group legend after the table,
// "Displaying N groups and M results"); no real document content. Covers: BOM page selection, the
// document's declared counts, all entries verified across line wraps, GSM kept as a specification
// (never a quantity), "Common Qty" kept as stated, an invented consumption removed, missing entries /
// groups reported as INCOMPLETE, values not in the document flagged, nulls stay null ("Not specified").
// Run: npm run test:ai-assistant
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import type { ExtractedDocument } from '../../src/modules/ai-assistant/document-text.extract';
import { BOM_INSTRUCTION, bomPages, bomSchema, declaredBom, MAX_BOM_ENTRIES, validateBom } from '../../src/modules/ai-assistant/extraction-bom';
import { InvalidModelOutput } from '../../src/modules/ai-assistant/extraction';

const PAGE1 = '[Page 1]\nTech pack — DEMO JACKET 1001\nSeason AW27\n';
const PAGE2 = '[Page 2]\nLabeled Images\nDesign and Artwork Specifications\nArtwork1\n';
const PAGE3 = [
  '[Page 3]', 'DEMO JACKET 1001 Bill of Materials', 'Displaying 4 groups and 6 results',
  'Image Placement Material CSR', 'Description Comment Common', 'Qty', 'Composition Details Common', 'Color',
  'Main', 'Material', 'Outer', 'Shell', '#DEMO/KNIT/FLEECE/001 Recycled', 'Fibers', '0 80% Cotton, 20%', 'Polyester',
  '280 gsm NAVY 3 -', 'Swatch', 'STONE GREY -', '14- 4102 TCX',
  'Finishing ENZYME WASH 0 InitialValue',
  'Zip #DEMO/ZIP/PULL/002 MATT PULLER', '0 100% Metal NAVY 3 -', 'Swatch',
  'Zip #DEMO/ZIP/TAPE/003 TAPE TONE ON TONE', '0 100% Plastic NAVY 3 -', 'Swatch',
  'Rib 1x1 CUFF + HEM 0 NAVY 3 -', 'Swatch',
  'Artwork Artwork 0 SAND - 13-', '1008 TCX',
  'FABRIC (1)', 'TREATMENT (1)', 'ACCESSORIES (3)', 'ARTWORK (1)', '',
].join('\n');
const PAGE4 = '[Page 4]\nComposition\nCare Instructions\nDEMO JACKET 1001 Bill of Materials\nOuter Shell\n80% Cotton, 20% Polyester\nwash inside out\n';

function docOf(pages: string[]): ExtractedDocument {
  let text = '';
  const segments = pages.map((p, i) => {
    const s = { label: `Page ${i + 1}`, page: i + 1, offset: text.length };
    text += p;
    return s;
  });
  return { kind: 'pdf', text, segments, pageCount: pages.length, sourceTruncated: false, warnings: [] };
}
const DOC = docOf([PAGE1, PAGE2, PAGE3, PAGE4]);

const entry = (o: Record<string, string | null>) => ({
  group: null, placement: null, materialRef: null, description: null, comment: null, csrAttribute: null, composition: null,
  specification: null, statedQty: null, consumption: null, colors: null, evidence: null, ...o,
});
const ALL = [
  entry({ group: 'FABRIC', placement: 'Main Material Outer Shell', materialRef: '#DEMO/KNIT/FLEECE/001', csrAttribute: 'Recycled Fibers', statedQty: '0', composition: '80% Cotton, 20% Polyester', specification: '280 gsm', colors: 'NAVY 3 - Swatch / STONE GREY - 14-4102 TCX', evidence: '#DEMO/KNIT/FLEECE/001 Recycled Fibers 0 80% Cotton' }),
  entry({ group: 'TREATMENT', placement: 'Finishing', description: 'ENZYME WASH', statedQty: '0', specification: 'InitialValue', evidence: 'Finishing ENZYME WASH 0 InitialValue' }),
  entry({ group: 'ACCESSORIES', placement: 'Zip', materialRef: '#DEMO/ZIP/PULL/002', description: 'MATT PULLER', statedQty: '0', composition: '100% Metal', colors: 'NAVY 3 - Swatch', evidence: 'Zip #DEMO/ZIP/PULL/002 MATT PULLER 0 100% Metal' }),
  entry({ group: 'ACCESSORIES', placement: 'Zip', materialRef: '#DEMO/ZIP/TAPE/003', description: 'TAPE TONE ON TONE', statedQty: '0', composition: '100% Plastic', colors: 'NAVY 3 - Swatch', evidence: 'Zip #DEMO/ZIP/TAPE/003 TAPE TONE ON TONE 0 100% Plastic' }),
  entry({ group: 'ACCESSORIES', placement: 'Rib 1x1', description: 'CUFF + HEM', statedQty: '0', colors: 'NAVY 3 - Swatch', evidence: 'Rib 1x1 CUFF + HEM 0' }),
  entry({ group: 'ARTWORK', placement: 'Artwork', description: 'Artwork', statedQty: '0', colors: 'SAND - 13-1008 TCX', evidence: 'Artwork Artwork 0 SAND' }),
];

test('BOM pages: only the pages labelled "Bill of Materials" are read (and reported); whole document when none is', () => {
  const scope = bomPages(DOC);
  assert.deepEqual(scope.pages, ['Page 3', 'Page 4']);
  assert.equal(scope.wholeDocument, false);
  assert.ok(scope.doc.text.includes('ENZYME WASH') && scope.doc.text.includes('80% Cotton, 20% Polyester'));
  assert.ok(!scope.doc.text.includes('Season AW27'), 'unrelated pages left out');
  assert.deepEqual(scope.doc.segments.map((s) => [s.label, s.offset]), [['Page 3', 0], ['Page 4', PAGE3.length]]);
  const plain = docOf(['[Page 1]\nItem list\n']);
  assert.equal(bomPages(plain).wholeDocument, true);
});

test('the document\'s own declaration is read: "Displaying 4 groups and 6 results" and the group legend', () => {
  assert.deepEqual(declaredBom(PAGE3), {
    groups: 4, entries: 6,
    byGroup: [{ name: 'FABRIC', count: 1 }, { name: 'TREATMENT', count: 1 }, { name: 'ACCESSORIES', count: 3 }, { name: 'ARTWORK', count: 1 }],
  });
});

test('all entries complete and verified across PDF line wraps; GSM stays a specification; Common Qty kept as stated (not consumption)', () => {
  const r = validateBom({ entries: ALL }, bomPages(DOC).doc);
  assert.equal(r.complete, true);
  assert.equal(r.entries.length, 6);
  assert.ok(r.entries.every((e) => e.verified), JSON.stringify(r.entries.filter((e) => !e.verified).map((e) => [e.materialRef ?? e.description, e.unverifiedFields])));
  const fabric = r.entries[0];
  assert.equal(fabric.specification, '280 gsm', 'GSM in specification');
  assert.equal(fabric.statedQty, '0', 'Common Qty exactly as printed');
  assert.equal(fabric.consumption, null, 'no consumption stated -> Not specified');
  assert.equal(fabric.composition, '80% Cotton, 20% Polyester');
  assert.equal(fabric.page, 3);
  assert.deepEqual(r.groups, [
    { name: 'FABRIC', found: 1, declared: 1 }, { name: 'TREATMENT', found: 1, declared: 1 },
    { name: 'ACCESSORIES', found: 3, declared: 3 }, { name: 'ARTWORK', found: 1, declared: 1 },
  ]);
  assert.ok(r.warnings.some((w) => /not a confirmed per-garment consumption/.test(w)));
  assert.equal(r.entries[1].description, 'ENZYME WASH', 'the short treatment row is kept');
});

test('a missing row (e.g. the treatment) makes the result INCOMPLETE, per entry count and per group', () => {
  const r = validateBom({ entries: ALL.filter((e) => e.group !== 'TREATMENT') }, bomPages(DOC).doc);
  assert.equal(r.complete, false);
  assert.match(r.warnings[0], /Incomplete: the document lists 6 BOM entries, but only 5 were extracted/);
  assert.ok(r.warnings.some((w) => /TREATMENT: the document lists 1, 0 extracted/.test(w)));
});

test('values not in the document are flagged; an invented consumption is removed; GSM given as a quantity is flagged', () => {
  const bad = [
    { ...ALL[0], consumption: '1.25 m', specification: '300 gsm' }, // consumption invented, GSM changed
    { ...ALL[1] },
    { ...ALL[2], composition: '100% Metallic' }, // the document says "Metal"
    ...ALL.slice(3),
  ];
  const r = validateBom({ entries: bad }, bomPages(DOC).doc);
  assert.equal(r.entries[0].consumption, null, 'invented consumption removed');
  assert.ok(r.warnings.some((w) => /consumption value not found in the document was removed/.test(w)));
  assert.deepEqual(r.entries[0].unverifiedFields, ['specification']);
  assert.equal(r.entries[0].verified, false);
  assert.deepEqual(r.entries[2].unverifiedFields, ['composition']);
  assert.ok(r.warnings.some((w) => /2 entries have values that were not found/.test(w)));
});

test('a one-character quantity is verified only as a standalone value of its own row (a "0" inside a code does not count)', () => {
  const r = validateBom({ entries: [{ ...ALL[0], evidence: '#DEMO/KNIT/FLEECE/001 Recycled' }, ...ALL.slice(1)] }, bomPages(DOC).doc);
  assert.deepEqual(r.entries[0].unverifiedFields, ['statedQty']);
  assert.equal(r.entries[1].verified, true, '"Finishing ENZYME WASH 0 InitialValue" has the 0 as its own value');
});

test('nulls / "Not specified" placeholders stay null (never invented); malformed output is rejected', () => {
  const r = validateBom({ entries: [{ ...ALL[5], composition: 'Not specified', specification: 'N/A', comment: '' }] }, bomPages(DOC).doc);
  assert.deepEqual([r.entries[0].composition, r.entries[0].specification, r.entries[0].comment], [null, null, null]);
  assert.throws(() => validateBom({ rows: [] }, DOC), InvalidModelOutput);
});

test('schema and instructions: every field required (null when absent), up to 50 entries, GSM never a quantity', () => {
  const s: any = bomSchema();
  assert.equal(s.properties.entries.maxItems, MAX_BOM_ENTRIES);
  assert.equal(MAX_BOM_ENTRIES, 50);
  assert.ok(['group', 'materialRef', 'composition', 'specification', 'statedQty', 'consumption', 'colors', 'evidence'].every((k) => s.properties.entries.items.required.includes(k)));
  assert.match(BOM_INSTRUCTION, /List EVERY row of the BOM table, in table order/);
  assert.match(BOM_INSTRUCTION, /GSM \/ fabric weight .* is a specification, never a quantity or a consumption/);
  assert.match(BOM_INSTRUCTION, /Copy the Common Qty exactly as printed, even if it is 0/);
});
