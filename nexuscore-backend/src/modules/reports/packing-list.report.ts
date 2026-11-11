// Report Builder "document" source: the Packing List printout (legacy "Packing List" form) — one
// packing list printed as its header, the Order and Packaged quantities per size, and the box lines
// with their size quantities, Qty Per Box, Total Qty and Net / Gross Weight, plus totals. Same engine
// as the Inward Gate Pass (inward-gate-pass.report.ts): the report's columns are the sections (each
// with its own configurable columns), its one filter is the packing list. Run from Legacy ERP →
// Manage Reports, or from the Packing List screen's Print Packing List button (same report). The data
// comes from PackingListReportService (legacy-erp), which documents every field's source.
import type { PackingListReportData } from '../legacy-erp/packing-list-report.service';
import type { DocumentReportSource, ReportField } from './report-sources';
import {
  OPTIONAL_COLUMN as opt, ReportSection, SectionColumnConfig, SectionColumnDef, catalogForDesigner, placeTotalLabels,
  sectionColumnDef as c, toSectionColumn, visibleSectionConfig,
} from './document-sections';

export const PACKING_LIST_SOURCE_KEY = 'packing-list';
/** The parameter field: the packing list's RecId (IM_PackagingList). */
export const PACKING_LIST_FIELD = 'packingListId';
export const PACKING_LIST_REPORT_NAME = 'Packing List';

export const PACKING_LIST_SECTIONS = [
  ['section.header', 'Packing List Details'],
  ['section.orderQuantity', 'Order Quantity'],
  ['section.packagedQuantity', 'Packaged Quantity'],
  ['section.boxes', 'Boxes'],
] as const;

/** One entry for all size columns: their headings are the Work Order's own sizes, in Order sequence. */
const sizesColumn = (extra: Partial<SectionColumnDef> = {}) => c('sizes', 'Sizes (one column per size)', 'number', { labelEditable: false, ...extra });

/** Every column each section can print — each one a value the packing list's data carries. */
export const PACKING_LIST_SECTION_COLUMNS: Record<string, SectionColumnDef[]> = {
  'section.header': [
    c('packingNo', 'Packing No'), c('packingDate', 'Packing Date', 'date'), c('shipmentDate', 'Shipment Date', 'date'),
    c('orderNo', 'Order No'), c('customer', 'Customer'), c('customerOrderNo', 'Customer Order No'),
    c('styleCode', 'Style'), c('styleName', 'Style Description'), c('documentNo', 'Document No'), c('dimensions', 'Dimensions'),
    c('customerCode', 'Customer Code', 'string', opt), c('factory', 'Factory', 'string', opt),
    c('shipmentReceiptNo', 'Shipment Receipt No', 'string', opt), c('specialCode', 'Special Code', 'string', opt),
    c('explanation', 'Explanation', 'string', opt), c('status', 'Status', 'string', opt),
  ],
  // A row label first ("Order" / "Packaged") — it takes the spare width, so the size columns stay compact.
  'section.orderQuantity': [c('label', 'Quantity'), sizesColumn({ defaultWidth: 7 }), c('total', 'Total', 'number', { defaultWidth: 9 })],
  'section.packagedQuantity': [c('label', 'Quantity'), sizesColumn({ defaultWidth: 7 }), c('total', 'Total', 'number', { defaultWidth: 9 })],
  'section.boxes': [
    // Default widths (characters) as on the paper form; Color takes the remaining width.
    c('box', 'Box', 'string', { defaultWidth: 9 }), c('color', 'Color'), sizesColumn(),
    c('qtyPerBox', 'Qty Per Box', 'number', { defaultWidth: 8 }), c('totalQty', 'Total Qty', 'number', { defaultWidth: 9 }),
    c('netWeight', 'Net Weight', 'number', { defaultWidth: 9, defaultDecimals: 2 }),
    c('grossWeight', 'Gross Weight', 'number', { defaultWidth: 9, defaultDecimals: 2 }),
    c('boxes', 'Boxes', 'number', { ...opt, defaultWidth: 7 }),
    c('styleWeight', 'Style Weight', 'number', { ...opt, defaultWidth: 9 }),
    c('packageWeight', 'Package Weight', 'number', { ...opt, defaultWidth: 9 }),
    c('totalPackageWeight', 'Total Package Weight', 'number', { ...opt, defaultWidth: 10, defaultDecimals: 2 }),
    c('dimension', 'Dimension', 'string', opt), c('explanation', 'Explanation', 'string', opt),
  ],
};

export const PACKING_LIST_SOURCE: DocumentReportSource = {
  kind: 'document',
  key: PACKING_LIST_SOURCE_KEY,
  module: 'legacy-erp',
  label: 'Packing List',
  description: 'One Packing List printed as the packing list form: packing no, dates, order, customer, style and dimensions; the Order and Packaged quantities per size; the boxes with their color, size quantities, Qty Per Box, Total Qty and Net / Gross Weight, with totals. Columns are the sections (each with its own columns); the Packing List filter chooses the list.',
  builder: 'packing-list',
  defaultSort: { field: PACKING_LIST_FIELD, direction: 'asc' },
  menuSection: { title: 'Production Reports', icon: 'Factory' },
  fields: [
    {
      key: PACKING_LIST_FIELD, label: 'Packing List', group: 'Print For', type: 'number',
      operators: ['eq'], lookup: { masterKey: 'packing-list', lookupPath: '/legacy-erp/packing-lists-list' },
    },
    ...PACKING_LIST_SECTIONS.map(([key, label]): ReportField => ({
      key, label, group: 'Sections', type: 'string', section: true, sectionColumns: catalogForDesigner(PACKING_LIST_SECTION_COLUMNS[key]),
    })),
  ],
};

/** The packing list's sections, in the order and with the titles of the report's columns. */
export function packingListSections(d: PackingListReportData, columns: { field: string; label?: string; sectionColumns?: SectionColumnConfig[] }[]): ReportSection[] {
  const titles = new Map<string, string>(PACKING_LIST_SECTIONS);
  return columns.filter((col) => titles.has(col.field)).map((col): ReportSection => {
    const defs = PACKING_LIST_SECTION_COLUMNS[col.field];
    const cfg = visibleSectionConfig(defs, col.sectionColumns);
    const title = col.label || titles.get(col.field)!;
    // The "sizes" entry expands to one column per Work Order size (key size:<code>, heading = the size).
    const columnsOut = cfg.flatMap((x) => (x.key === 'sizes'
      ? d.sizes.map((s) => toSectionColumn(defs, x, `size:${s}`, s))
      : [toSectionColumn(defs, x)]));

    if (col.field === 'section.header') {
      const rows = cfg.map((x) => {
        const sc = toSectionColumn(defs, x);
        return { key: x.key, label: sc.label, value: d.header[x.key] ?? null, type: sc.type, align: sc.align, decimals: sc.decimals };
      });
      const widest = Math.max(0, ...cfg.map((x) => x.width ?? 0));
      return {
        key: col.field, title, layout: 'fields',
        columns: [{ key: 'label', label: 'Field', type: 'string', total: false }, { key: 'value', label: 'Value', type: 'string', total: false, width: widest || null }],
        rows, footerRows: [], note: null, emptyText: '',
      };
    }
    if (col.field === 'section.orderQuantity' || col.field === 'section.packagedQuantity') {
      const isOrder = col.field === 'section.orderQuantity';
      const bySize = isOrder ? d.order : d.packed;
      const row = { label: isOrder ? 'Order' : 'Packaged', ...Object.fromEntries(d.sizes.map((s) => [`size:${s}`, bySize[s] ?? 0])), total: isOrder ? d.orderTotal : d.packedTotal };
      return {
        key: col.field, title, layout: 'table', columns: columnsOut, rows: d.sizes.length ? [row] : [], footerRows: [], note: null,
        emptyText: 'This packing list has no Work Order sizes.',
      };
    }
    // Boxes: one row per box range; one Total row (sizes = packed pieces, i.e. per-box quantity × boxes).
    const t = d.totals;
    const footer = d.lines.length
      ? [{
        __label: 'Total', ...Object.fromEntries(d.sizes.map((s) => [`size:${s}`, t.bySize[s] ?? 0])),
        boxes: t.boxes, totalQty: t.totalQuantity, netWeight: t.netWeight, grossWeight: t.grossWeight, totalPackageWeight: t.totalPackageWeight,
      }]
      : [];
    return {
      key: col.field, title, layout: 'table', columns: columnsOut, rows: d.lines, footerRows: placeTotalLabels(columnsOut, footer), note: null,
      emptyText: 'This packing list has no boxes.',
    };
  });
}
