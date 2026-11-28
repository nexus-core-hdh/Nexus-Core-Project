// Report Builder "document" source: the Work Order Order Summary (legacy "Order Summary" window) —
// opened from the Work Orders list (right-click / ⋮ → Order Summary) for the right-clicked order.
// Same engine as the Order Form (work-order-order-form.report.ts): the report's columns are the
// sections, its one filter is the Work Order. The data is built by WorkOrderSummaryService
// (legacy-erp/work-order-summary.service.ts) from the services the Work Order screens and reports
// already use; this file only lays it out. Read only.
import type { WorkOrderSummary } from '../legacy-erp/work-order-summary.service';
import type { DocumentReportSource, ReportField } from './report-sources';
import {
  OPTIONAL_COLUMN, ReportSection, SectionColumnConfig, SectionColumnDef, catalogForDesigner, placeTotalLabels,
  sectionColumnDef, toSectionColumn, unitTotals, visibleSectionConfig,
} from './document-sections';

export const ORDER_SUMMARY_SOURCE_KEY = 'work-order-summary';
export const ORDER_SUMMARY_REPORT_NAME = 'Order Summary';
/** The parameter field: the Work Order's RecId (the right-clicked row's id). */
export const ORDER_SUMMARY_WORK_ORDER_FIELD = 'workOrderId';

export const ORDER_SUMMARY_SECTIONS = [
  ['section.header', 'Order'],
  ['section.production', 'Production by Color'],
  ['section.manufacturing', 'Manufacturing'],
  ['section.shipment', 'Shipment'],
  ['section.yarn', 'Yarn Requirements'],
  ['section.fabric', 'Fabric Requirements'],
  ['section.trim', 'Trim Requirements'],
  ['section.subcontracting', 'Subcontracting'],
] as const;

const c = sectionColumnDef;
const opt = OPTIONAL_COLUMN;
const q = { defaultDecimals: 2 };
const material = (nameLabel: string): SectionColumnDef[] => [
  c('name', nameLabel), c('code', 'Code', 'string', opt), c('process', 'Process', 'string', opt), c('variant1', 'Variant'),
  c('productionColor', 'Production Color'), c('materialColor', 'Material Color'), c('unit', 'Unit'),
  c('required', 'Required', 'number', q), c('ordered', 'Order', 'number', q), c('received', 'Received', 'number', q),
  c('orderBalance', 'Order Balance', 'number', q), c('balance', 'Balance', 'number', q),
];
export const ORDER_SUMMARY_SECTION_COLUMNS: Record<string, SectionColumnDef[]> = {
  'section.header': [
    c('workOrderNo', 'Order No'), c('styleCode', 'Style Code'), c('styleName', 'Style Name'), c('customer', 'Customer'),
    c('customerOrderNo', 'Customer Order No'), c('workOrderDate', 'Order Date', 'date'), c('deliveryDate', 'Delivery Date', 'date'),
    c('quantity', 'Order Quantity', 'number'), c('extraCuttingPercent', 'Extra Cutting %', 'number'),
    c('willBeCutQty', 'Will be Cut', 'number'), c('cutQty', 'Cut', 'number'), c('shippedQty', 'Shipment', 'number'),
    c('shipmentBalance', 'Shipment Balance (Order − Shipment)', 'number'), c('shipmentPct', 'Shipment %', 'number'),
    c('customerCode', 'Customer Code', 'string', opt), c('closed', 'Closed', 'boolean', opt),
  ],
  'section.production': [
    c('color', 'Color'), c('orderQty', 'Order', 'number', q), c('willBeCutQty', 'Will be Cut', 'number', q),
    c('cutQty', 'Cut', 'number', q), c('balance', 'Balance (Will be Cut − Cut)', 'number', q),
  ],
  'section.manufacturing': [
    c('process', 'Manufacturing'), c('color', 'Color'), c('sent', 'Sent', 'number', q), c('received', 'Received', 'number', q),
    c('returned', 'Return', 'number', q), c('balance', 'Balance', 'number', q),
  ],
  'section.shipment': [
    c('color', 'Color'), c('orderQty', 'Order', 'number', q), c('shippedQty', 'Shipment', 'number', q),
    c('balance', 'Balance', 'number', q), c('shipmentPct', '%', 'number', q),
  ],
  'section.yarn': material('Yarn'),
  'section.fabric': material('Fabric'),
  'section.trim': material('Trim'),
  'section.subcontracting': [
    c('process', 'Subcontracting'), c('unit', 'Unit'), c('sent', 'Sent', 'number', q), c('received', 'Received', 'number', q),
    c('returned', 'Return', 'number', q), c('balance', 'Balance', 'number', q), c('netReceived', 'Net Received', 'number', { ...q, ...opt }),
  ],
};

export const ORDER_SUMMARY_SOURCE: DocumentReportSource = {
  kind: 'document',
  key: ORDER_SUMMARY_SOURCE_KEY,
  module: 'legacy-erp',
  label: 'Work Order — Order Summary',
  description: 'One Work Order\'s summary: Order, Will be Cut and Cut per color, Manufacturing (Sent / Received / Return / Balance per process), Shipment, Yarn / Fabric / Trim requirements with Order, Received and balances, and Subcontracting. Read only — every figure comes from the screens and reports the ERP already has.',
  builder: 'work-order-summary',
  defaultSort: { field: ORDER_SUMMARY_WORK_ORDER_FIELD, direction: 'asc' },
  menuSection: { title: 'Production Reports', icon: 'Factory' },
  fields: [
    {
      key: ORDER_SUMMARY_WORK_ORDER_FIELD, label: 'Work Order', group: 'Print For', type: 'number',
      operators: ['eq'], lookup: { masterKey: 'manufacturing-order', lookupPath: '/legacy-erp/work-orders-list' },
    },
    ...ORDER_SUMMARY_SECTIONS.map(([key, label]): ReportField => ({
      key, label, group: 'Sections', type: 'string', section: true,
      sectionColumns: catalogForDesigner(ORDER_SUMMARY_SECTION_COLUMNS[key]),
    })),
  ],
};

/** Negative balances are tinted (the value itself is never changed). */
const NEGATIVE_FILL = '#FDE2E2';
const SUBTOTAL_FILL = '#F1F5F9';
const tintNegatives = (row: Record<string, unknown>, keys: string[]) => {
  const fills = Object.fromEntries(keys.filter((k) => typeof row[k] === 'number' && (row[k] as number) < 0).map((k) => [k, NEGATIVE_FILL]));
  return Object.keys(fills).length ? { ...row, __cellFills: fills } : row;
};
const BALANCES = ['balance', 'orderBalance'];

const materialNote = (m: { requirementSource: string; bomSource: string }, label: string) => {
  const parts: string[] = [];
  if (m.requirementSource === 'calculated') parts.push(`${label} requirements are not saved on the Requirements screen yet — calculated from the current BOM and quantities.`);
  if (m.bomSource === 'style-card') parts.push('This Work Order has no BOM of its own for this type yet: the requirement is calculated from the linked Style Card\'s BOM (shown for information — use Transfer from Style Card to give the Work Order its own).');
  parts.push('Order / Received / Order Balance / Balance are kept per material (shown on its first row). Order Balance = Order − Received; Balance = Required − Received.');
  return parts.join(' ');
};

export function orderSummarySections(d: WorkOrderSummary, columns: { field: string; label?: string; sectionColumns?: SectionColumnConfig[] }[]): ReportSection[] {
  const h = d.header;
  const cfgOf = (key: string, saved?: SectionColumnConfig[]) => visibleSectionConfig(ORDER_SUMMARY_SECTION_COLUMNS[key], saved);
  const col = (key: string, cfg: SectionColumnConfig) => toSectionColumn(ORDER_SUMMARY_SECTION_COLUMNS[key], cfg);

  const tables: Record<string, () => { rows: Record<string, unknown>[]; footerRows: Record<string, unknown>[]; note: string | null; emptyText: string }> = {
    'section.production': () => ({
      rows: d.production.colors.map((r) => tintNegatives({ ...r }, BALANCES)),
      footerRows: d.production.colors.length ? [tintNegatives({ __label: 'Total', ...d.production.total }, BALANCES)] : [],
      note: d.header.extraCuttingPercent ? `Will be Cut = Order + ${d.header.extraCuttingPercent}% Extra Cutting (per size, rounded up).` : null,
      emptyText: 'No Manufacturing Quantities have been entered for this Work Order.',
    }),
    'section.manufacturing': () => ({
      rows: d.manufacturing.processes.flatMap((p) => [
        ...p.colors.map((cl, i) => tintNegatives({ process: i === 0 ? p.process : '', ...cl }, BALANCES)),
        tintNegatives({ process: '', color: 'Total', ...p.total, __fill: SUBTOTAL_FILL }, BALANCES),
      ]),
      footerRows: [],
      note: [
        'From Order Manufacturing Entry: Sent = Manufacturing OUT; Received = Manufacturing IN; Return = sent for repair; Balance = Sent + Return − Received (0 while nothing is received), as in the Process Follow-up report.',
        d.manufacturing.truncated ? 'More lines than one report shows — the totals are of the lines shown.' : '',
      ].filter(Boolean).join(' '),
      emptyText: 'No Order Manufacturing entries for this Work Order.',
    }),
    'section.shipment': () => ({
      rows: d.shipment.colors.map((r) => tintNegatives({ ...r }, BALANCES)),
      footerRows: d.shipment.colors.length ? [tintNegatives({ __label: 'Total', ...d.shipment.total }, BALANCES)] : [],
      note: 'Shipment = packed quantities of the Work Order\'s shipped Packing Lists (linked to an Inventory Receipt). Balance = Order − Shipment; % = Shipment ÷ Order × 100.',
      emptyText: 'No Manufacturing Quantities have been entered for this Work Order.',
    }),
    'section.subcontracting': () => ({
      rows: d.subcontracting.processes.map((r) => tintNegatives({ ...r }, BALANCES)),
      footerRows: [],
      note: [
        'Every active subcontract process is listed (0 when this Work Order has no receipts for it). Outside Process receipts: Sent (Sent Receipt), Received (Receive Receipt, gross), Return (Sent Return Receipt); Balance = Sent − Received − Return, as in the Dyeing Follow-up report.',
        d.subcontracting.truncated ? 'More lines than one report shows — the totals are of the lines shown.' : '',
      ].filter(Boolean).join(' '),
      emptyText: 'No subcontracting (outside process) receipts for this Work Order.',
    }),
  };
  for (const [key, data, label] of [['section.yarn', d.yarn, 'Yarn'], ['section.fabric', d.fabric, 'Fabric'], ['section.trim', d.trim, 'Trim']] as const) {
    tables[key] = () => ({
      rows: data.rows.map((r) => tintNegatives({ ...r }, BALANCES)),
      footerRows: unitTotals(data.rows, ['required', 'ordered', 'received', 'orderBalance', 'balance']).map((r) => tintNegatives(r, BALANCES)),
      note: data.rows.length ? materialNote(data, label) : null,
      emptyText: `No ${label} requirement for this Work Order.`,
    });
  }

  const header = (cfg: SectionColumnConfig[]): Omit<ReportSection, 'key' | 'title'> => {
    const values: Record<string, unknown> = {
      workOrderNo: h.workOrderNo, styleCode: h.styleCode, styleName: h.styleName, customer: h.customer, customerOrderNo: h.customerOrderNo,
      workOrderDate: h.workOrderDate, deliveryDate: h.deliveryDate, quantity: h.quantity, extraCuttingPercent: h.extraCuttingPercent,
      willBeCutQty: d.production.total.willBeCutQty, cutQty: d.production.total.cutQty, shippedQty: d.shipment.total.shippedQty,
      shipmentBalance: d.shipment.total.balance, shipmentPct: d.shipment.total.shipmentPct,
      customerCode: h.customerCode, closed: h.closed,
    };
    const rows = cfg.map((x) => {
      const cl = col('section.header', x);
      return { key: x.key, label: cl.label, value: values[x.key] ?? null, type: cl.type, align: cl.align, decimals: cl.decimals };
    });
    return {
      layout: 'fields',
      columns: [{ key: 'label', label: 'Field', type: 'string', total: false }, { key: 'value', label: 'Value', type: 'string', total: false }],
      rows, footerRows: [], note: null, emptyText: '', badges: h.closed ? ['CLOSED'] : [],
    };
  };
  const table = (key: string, cfg: SectionColumnConfig[]): Omit<ReportSection, 'key' | 'title'> => {
    const data = tables[key]();
    const cols = cfg.map((x) => col(key, x));
    return { layout: 'table', columns: cols, rows: data.rows, footerRows: placeTotalLabels(cols, data.footerRows), note: data.note, emptyText: data.emptyText };
  };

  const titles = new Map<string, string>(ORDER_SUMMARY_SECTIONS);
  return columns
    .filter((cl) => titles.has(cl.field))
    .map((cl) => {
      const cfg = cfgOf(cl.field, cl.sectionColumns);
      return { key: cl.field, title: cl.label || titles.get(cl.field)!, ...(cl.field === 'section.header' ? header(cfg) : table(cl.field, cfg)) };
    });
}
