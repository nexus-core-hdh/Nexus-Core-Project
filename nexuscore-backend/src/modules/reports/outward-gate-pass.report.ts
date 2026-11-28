// Report Builder "document" source: the Outward Gate Pass — one OUTWARD inventory receipt (goods leaving
// the company: Purchase Return, Outside Process Sent, Outside Process Return, Manufacture Send) printed
// as its header, its dispatched lines and the signing block, under the title "OUTWARD GATE PASS".
// The counterpart of the Inward Gate Pass (inward-gate-pass.report.ts) on the same engine and the same
// receipt data: InventoryReceiptGatePassService.buildOutward (legacy-erp) documents every field's source.
// Only values the receipt stores are printed — e.g. no destination address (FI_Account has none).
import type { OutwardGatePass } from '../legacy-erp/inventory-receipt-gate-pass.service';
import type { DocumentReportSource, ReportField } from './report-sources';
import {
  OPTIONAL_COLUMN as opt, ReportSection, SectionColumnConfig, SectionColumnDef, catalogForDesigner, placeTotalLabels,
  sectionColumnDef as c, toSectionColumn, unitTotals, visibleSectionConfig,
} from './document-sections';

export const OUTWARD_GATE_PASS_SOURCE_KEY = 'outward-gate-pass';
/** The parameter field: the receipt's RecId (IM_Receipt). */
export const OUTWARD_GATE_PASS_RECEIPT_FIELD = 'receiptId';
export const OUTWARD_GATE_PASS_REPORT_NAME = 'Outward Gate Pass';
/** The printed document title. */
export const OUTWARD_GATE_PASS_TITLE = 'OUTWARD GATE PASS';

export const OUTWARD_GATE_PASS_SECTIONS = [
  ['section.header', 'Gate Pass Details'],
  ['section.lines', 'Dispatched Items'],
  ['section.signatures', 'Signatures'],
] as const;

/** Every column each section can print — each one a value the receipt's data carries. */
export const OUTWARD_GATE_PASS_SECTION_COLUMNS: Record<string, SectionColumnDef[]> = {
  'section.header': [
    // The receipt screen's own fields: Current Account (the party the goods go to), Receipt No, Receipt
    // Type, Warehouse, Driver Name, Vehicle No, Document, Receipt Date.
    c('party', 'Party Name'), c('receiptNo', 'OGP #'), c('receiptTypeLabel', 'Receipt Type'), c('warehouse', 'Ware House'),
    c('driverName', 'Driver Name'), c('vehicleNo', 'Vehicle #'), c('documentNo', 'Document'), c('receiptDate', 'Date', 'date'),
    c('partyCode', 'Party Code', 'string', opt), c('warehouseCode', 'Warehouse Code', 'string', opt),
    c('shipmentDate', 'Shipment Date', 'date', opt),
  ],
  'section.lines': [
    // Same columns (and default widths) as the Inward Gate Pass — the receipt lines carry the same values.
    c('srNo', 'Sr#.', 'number', { defaultWidth: 5 }), c('name', 'Name'), c('gross', 'GROSS', 'number', { defaultWidth: 9 }),
    c('quantity', 'Quantity', 'number', { defaultWidth: 10 }), c('unit', 'UOM', 'string', { defaultWidth: 6 }),
    c('workOrder', 'W/O', 'string', { defaultWidth: 13 }), c('shade', 'Shade', 'string', { defaultWidth: 24 }),
    c('lot', 'Lot #', 'string', { defaultWidth: 9 }), c('rollsBags', 'Rolls/Bags', 'number', { defaultWidth: 11 }),
    c('remarks', 'Remarks', 'string', { defaultWidth: 22 }),
    c('itemCode', 'Item Code', 'string', opt), c('shadeCode', 'Shade Code', 'string', opt), c('packageNo', 'Package No', 'number', opt),
    c('lotQuantity', 'Lot Quantity', 'number', opt), c('specialCode', 'Special Code', 'string', opt),
    c('customerOrderNo', 'Customer Order No', 'string', opt), c('orderReceiptNo', 'Order No', 'string', opt),
  ],
  'section.signatures': [
    // Blank signing lines for the goods leaving the gate.
    c('storeKeeper', 'Store Keeper'), c('gateClerk', 'Gate Clerk'), c('carrier', 'Carrier / Driver'), c('authorisedBy', 'Authorised By'),
  ],
};

export const OUTWARD_GATE_PASS_SOURCE: DocumentReportSource = {
  kind: 'document',
  key: OUTWARD_GATE_PASS_SOURCE_KEY,
  module: 'legacy-erp',
  label: 'Inventory Receipt — Outward Gate Pass',
  description: 'One outward inventory receipt (Purchase Return, Outside Process Sent, Outside Process Return, Manufacture Send) printed as the Outward Gate Pass: party, OGP #, receipt type, warehouse, driver, vehicle, document and date, the dispatched items with totals per unit, and the signing block. Columns are the sections (each with its own columns); the Receipt filter chooses the receipt.',
  builder: 'outward-gate-pass',
  defaultSort: { field: OUTWARD_GATE_PASS_RECEIPT_FIELD, direction: 'asc' },
  menuSection: { title: 'Inventory Reports', icon: 'Boxes' },
  fields: [
    { key: OUTWARD_GATE_PASS_RECEIPT_FIELD, label: 'Receipt', group: 'Print For', type: 'number', operators: ['eq'] },
    ...OUTWARD_GATE_PASS_SECTIONS.map(([key, label]): ReportField => ({
      key, label, group: 'Sections', type: 'string', section: true, sectionColumns: catalogForDesigner(OUTWARD_GATE_PASS_SECTION_COLUMNS[key]),
    })),
  ],
};

/** The gate pass's sections, in the order and with the titles of the report's columns. */
export function outwardGatePassSections(d: OutwardGatePass, columns: { field: string; label?: string; sectionColumns?: SectionColumnConfig[] }[]): ReportSection[] {
  const titles = new Map<string, string>(OUTWARD_GATE_PASS_SECTIONS);
  return columns.filter((col) => titles.has(col.field)).map((col): ReportSection => {
    const defs = OUTWARD_GATE_PASS_SECTION_COLUMNS[col.field];
    const cfg = visibleSectionConfig(defs, col.sectionColumns);
    const title = col.label || titles.get(col.field)!;
    if (col.field === 'section.header') {
      const values = d.header as Record<string, unknown>;
      const rows = cfg.map((x) => {
        const sc = toSectionColumn(defs, x);
        return { key: x.key, label: sc.label, value: values[x.key] ?? null, type: sc.type, align: sc.align, decimals: sc.decimals };
      });
      const widest = Math.max(0, ...cfg.map((x) => x.width ?? 0));
      return {
        key: col.field, title, layout: 'fields',
        columns: [{ key: 'label', label: 'Field', type: 'string', total: false }, { key: 'value', label: 'Value', type: 'string', total: false, width: widest || null }],
        rows, footerRows: [], note: null, emptyText: '',
      };
    }
    if (col.field === 'section.signatures') {
      return {
        key: col.field, title, layout: 'signatures',
        columns: [{ key: 'label', label: 'Signature', type: 'string', total: false }],
        rows: cfg.map((x) => ({ key: x.key, label: toSectionColumn(defs, x).label })), footerRows: [], note: null, emptyText: '',
      };
    }
    const columnsOut = cfg.map((x) => toSectionColumn(defs, x));
    // GROSS, Quantity and Rolls/Bags totalled per unit, never across units (as on the Inward Gate Pass).
    const footerRows = d.lines.length ? placeTotalLabels(columnsOut, unitTotals(d.lines, ['gross', 'quantity', 'rollsBags'])) : [];
    return {
      key: col.field, title, layout: 'table', columns: columnsOut, rows: d.lines, footerRows, note: null,
      emptyText: 'This receipt has no lines.',
    };
  });
}
