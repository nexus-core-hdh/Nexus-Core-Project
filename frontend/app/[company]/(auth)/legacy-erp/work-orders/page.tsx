"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useGridColumns } from "@/hooks/use-grid-columns";
import { useRouter } from "@/lib/app-navigation";
import { Button } from "@/components/ui/button";
import { ListButton } from "@/components/shared/list-button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";
import { ClipboardList, Save, Plus, Trash2, Search, ArrowDownToLine, ChevronDown, Image as ImageIcon, Ruler, Pencil, Copy, Hash, AlertTriangle, Boxes, FileText, RefreshCw, Printer, FileBarChart, History as HistoryIcon, X } from "lucide-react";
import { openWorkOrderOrderForm } from "@/components/legacy-erp/work-order-order-form";
import { openWorkOrderSummary } from "@/components/legacy-erp/work-order-summary";
import { WorkOrderHistoryDialog } from "@/components/legacy-erp/work-order-history-dialog";
import { materialRequirementActions } from "@/components/legacy-erp/yarn-requirement-report";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { costingSheetLabel, legacyErpApi, plmApi } from "@/lib/nexuscore-api";
import { currentAccountLabel } from "@/lib/legacy-erp/saved-line-refs";
import { MasterAutocompleteField } from "@/components/legacy-erp/master-autocomplete-field";
import { FormTextField as FieldText, FormSwitchField as FieldCheck } from "@/components/forms/form-field";
import { CardLookupDialog, type CardLookupRow } from "@/components/legacy-erp/card-lookup-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SelectSizesDialog, type SizeGroup } from "@/app/[company]/(auth)/plm/_components/select-sizes-dialog";
import { BomTab } from "@/app/[company]/(auth)/plm/style-cards/[id]/_components/bom-tab";
import { STYLE_CARD_TRANSFER_OPTIONS } from "@/app/[company]/(auth)/plm/style-cards/[id]/_components/work-order-bom-lines";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { RowContextMenu, RowActionsMenu, type RowAction } from "@/components/legacy-erp/row-actions";
import { StoredImage } from "@/components/legacy-erp/stored-image";
import { firstImageAttachment } from "@/lib/stored-file";
import { useWorkspaceSearchParams } from "@/hooks/use-workspace-search-params";
import { useWorkspaceTabContext } from "@/components/layout/workspace/workspace-tab-context";
import { useWorkspaceStore } from "@/lib/store/workspace-store";
import { useWorkspaceDirty } from "@/hooks/use-workspace-dirty";
import { useWorkspaceRecordLabel } from "@/hooks/use-workspace-tab-title";
import { useDecimalParameters } from "@/hooks/use-decimal-parameters";
import { EditableGridInput } from "@/components/ui/editable-grid-input";
import { navigateOrOpenTab, replaceWorkspaceUrl } from "@/lib/workspace/navigate";
import { normalizeNonNegative } from "@/lib/numeric-guards";
import { effectiveRouteCode } from "@/lib/plm/route-code";
import { CustomizedFieldsPanel, type CustomizedFieldsHandle } from "@/components/custom-fields/customized-fields-panel";

import { DatePicker } from "@/components/ui/date-picker";
import { CopyLineButton, insertCopyAfter } from "@/components/shared/copy-line-button";
import { linesForProductionColor, styleBomFallbackLines } from "@/lib/plm/style-bom-rows";
import {
  applyMatchingColourProposals, cellSignature, latestBomTypeLines, materialIndexes, materialKeyOf, otherMappingsInCell, positionalColourProposals, productionRowsToAdd, rebaseCellEdit,
  setCellMapping, unplacedColours, withRealColours, missingColorwayRows, remapFromSingleRow, MATCHING_COLOUR_LINE_TYPES,
  missingStyleLines, styleLineIdentity,
} from "@/lib/plm/production-colour-mapping";
const CURRENT_ACCOUNTS_LIST_PATH = "/legacy-erp/current-accounts-list";
const OUTER_TABS = ["General", "Detail", "General Explanation", "Customized Fields"];
const SECONDARY_TABS = [
  "C/S Details", "Price", "Additional Quantity for Manufacturing", "Will Cut Qty",
  "Color/Size Explanation", "Color/Size Barcode", "Explanation", "Expenses", "Revenue",
  "BOM", "Activities", "Wash & Care", "Attachments", "Style Picture Gallery",
];
const BOM_SUB_TABS = ["fabric", "trim", "ornament", "process"] as const;
type BomLineType = (typeof BOM_SUB_TABS)[number];

const uid = () => Math.random().toString(36).slice(2, 10);
const num = (v: any): number => (v === null || v === undefined || v === "" ? 0 : Number(v));
const COLOR_SIZE_SEP = "‖"; // ‖ — client-side composite-key convention documented in work-order.service.ts
// Will Be Cut = Math.ceil(OriginalSizeQuantity x (1 + ExtraCuttingPercent / 100)), applied to EVERY
// size independently — same formula/rounding-per-row rule as the backend's own willBeCutQty()
// (fabric-yarn-requirements.service.ts), which is what Requirements Calculate actually consumes.
// This is a read-only DERIVED display value only — the original per-size Quantity entered on C/S
// Details is never overwritten by it.
// Math.max(0, ...) is a defensive floor (the size/surplus/% inputs feeding this are already
// blocked from going negative at entry — see lib/numeric-guards.ts) — Will Be Cut must never
// display a negative quantity regardless of how a negative value reached either input.
const willBeCutQty = (originalQty: number, extraCuttingPercent: number): number => Math.max(0, Math.ceil(originalQty * (1 + extraCuttingPercent / 100)));

const emptyHeader = {
  workOrderNo: "", workOrderDate: new Date().toISOString().slice(0, 10),
  currentAccountId: "", currentAccountLabel: "", uD_Brands: "",
  deliveryDate: "", agreedDeliveryDate: "", planDate: "", shipmentDate: "",
  quantity: 0, isClosed: false, isSample: false,
  uD_SampleRevision: 0, uD_reasonOfRevision: "", explanation: "",
  // Detail tab — all real MA_WorkOrder columns (see work-order.service.ts's DETAIL_COLUMNS).
  // specialCode/customerOrderNo are the HEADER-level columns, distinct from the Style Info
  // grid's own per-row MA_WorkOrderItem.specialCode/customerOrderNo.
  specialCode: "", customerOrderNo: "", quantity2: 0, cmtPrice: 0,
  cmtForexId: "", cmtForexLabel: "",
  warehouseId: "", warehouseLabel: "", factoryId: "", factoryLabel: "",
  countryId: "", countryLabel: "", employeeId: "", employeeLabel: "",
  status: 0, seasonCode: "",
  productionColorCumulativeType: 0, rowColor: 0, productionCertificates: "",
  certificationId: "", certificationLabel: "", initialCostId: "", initialCostLabel: "",
  // Initial Cost = the linked PLM Costing Sheet (MA_WorkOrder."CostingSheetId").
  costingSheetId: "", costingSheetLabel: "",
  projectId: "", projectLabel: "", brokerId: "", brokerLabel: "",
  comissionPercent: 0, generalExpensePercent: 0,
  discountAmount: 0, discountType: 0, isItemDiscount: false, typeOfShipment: 0,
  handoverDate: "", cuttingApprovedDate: "",
  // The real, persisted link back to the Style Card this Work Order was created for (see
  // work-order.service.ts's own HEADER_COLUMNS comment — MA_WorkOrder.StyleCardId, added
  // specifically for "Create Order" from a Style Card). Empty for a Work Order created directly
  // from this screen, same as every other optional header field here.
  styleCardId: "",
};

// Status/DiscountType/TypeOfShipment/ProductionColorCumulativeType/RowColor are all real
// MA_WorkOrder smallint columns with NO existing lookup/enum master anywhere in this codebase
// (confirmed by inspection — same undocumented-business-convention pattern as RecipeType/ItemType
// elsewhere in this schema). No prior Work Order code defined labels for them either, so — per
// "if the system already uses 'Planned', preserve it" — since nothing pre-existing does, these
// are a new, clearly-documented convention assigned here, not extracted from existing code.
const STATUS_OPTIONS = [
  { value: 0, label: "Open" }, { value: 1, label: "Planned" }, { value: 2, label: "In Production" },
  { value: 3, label: "Completed" }, { value: 4, label: "Cancelled" },
];
const DISCOUNT_TYPE_OPTIONS = [{ value: 0, label: "Percent" }, { value: 1, label: "Amount" }];
const YES_NO_OPTIONS = [{ value: 0, label: "No" }, { value: 1, label: "Yes" }];
const SHIPMENT_TYPE_OPTIONS = [{ value: 0, label: "Not Specified" }, { value: 1, label: "By Sea" }, { value: 2, label: "By Air" }, { value: 3, label: "By Land" }];

// One Style Info row = one MA_WorkOrderItem. styleCardId is the row's REAL selected Style Card: row 1's
// is MA_WorkOrder.StyleCardId (it drives BOM / C/S Details / sizes), and every row's own is
// MA_WorkOrderItem.StyleCardId (staged migration 20261127000000_work_order_item_style_card).
// styleCode/styleName/routeCode are display values resolved from that Style Card on load — never
// inferred from the saved Explanation / Special Code text. A row with text but no styleCardId is NOT
// linked and is shown as such (unlinkedStyleRows).
type StyleRow = {
  id: string; recId?: number;
  styleCardId: string; styleCode: string; styleName: string;
  explanation: string; specialCode: string; routeCode: string;
  forexUnitPrice: number; unitPrice: number; packageQuantity: number;
  customerOrderNo: string; partOrderNo: string; shipmentDate: string;
};
const blankStyleRow = (): StyleRow => ({
  id: uid(), styleCardId: "", styleCode: "", styleName: "", explanation: "", specialCode: "", routeCode: "",
  forexUnitPrice: 0, unitPrice: 0, packageQuantity: 0, customerOrderNo: "", partOrderNo: "", shipmentDate: "",
});
/** What Save writes for the Style rows (order, each row's own Style Card link and its editable values) —
 *  compared against the last loaded/saved state for the unsaved-changes flag. Display values resolved
 *  from the Style Card (code, name, Route Code) and client row ids are not changes. */
const styleRowsKey = (rows: StyleRow[]) => JSON.stringify(rows.map((r) => [
  r.styleCardId, r.explanation, r.specialCode, r.customerOrderNo, r.partOrderNo,
  Number(r.forexUnitPrice) || 0, Number(r.unitPrice) || 0, Number(r.packageQuantity) || 0, r.shipmentDate,
]));

// One Color row, pivoted from N flat MA_WorkOrderItemVariant rows (one per selected Size) via the
// Explanation="Color‖Size" composite key — see work-order.service.ts's own comment on this.
// customerOrderNo/partOrderNo/explanation/deliveryDate have no column on MA_WorkOrderItemVariant
// (verified against its real 21-column shape) — they mirror the single Style Info (MA_WorkOrderItem)
// row above and are shown read-only here purely for reference-screen visual parity; edit them on
// the Style Info row. price/surplus/lot ARE real per-row values (UnitPrice/AdditionalQuantity/
// Barcode), written identically onto every Size cell of that Color on save.
// sizes: Record<string, string | number> -- holds the RAW string while a cell is being typed
// into (via GridInput, the same shared editable-cell component every other numeric grid in this
// app already uses) rather than an immediately-parsed number on every keystroke; num()/round()
// below already coerce either shape safely wherever a value is actually READ (totals, Save
// payload), so nothing downstream needs to know or care which shape a given cell is in right now.
type QtyRow = { id: string; color: string; price: number; surplus: number; lot: string; sizes: Record<string, string | number> };
const blankQtyRow = (): QtyRow => ({ id: uid(), color: "", price: 0, surplus: 0, lot: "", sizes: {} });

// Style -> Work Order color-row fallback — the exact same "Work Order's own saved data wins,
// Style Card only fills in when there is genuinely none yet" priority the sizes derivation
// (selectedSizes/styleCardSizes below) already uses, applied to qtyRows instead of a column list.
// Colors are real, editable, quantity-bearing rows (not a derived value recomputed every render
// like selectedSizes), so this is enforced at the few points qtyRows is actually initialized,
// gated on "is this genuinely the untouched single blank row" — never on top of anything a user
// (or a prior load()) has already put real data into. Restored per explicit product decision:
// without it, Manufacturing Quantities' own Color rows stay blank until a user types one by hand,
// which also means the C/S Details material columns (RIB/TERRY/...) have no Color to auto-fill
// against — see loadBomMaterialGroups' own cycle rule just below, which only activates once
// qtyRows actually has real Color text in it, however it got there.
// Sizes are checked by VALUE (every entry zero/blank), not just "no keys at all" — a Work Order
// whose grid was rendered/saved once with its size columns present but nothing actually typed in
// (every cell still 0) is exactly as untouched as one with no size keys yet, and must be just as
// eligible for the Style-Card-driven auto-population below (see load()'s own reconstruction of
// qtyRows from saved MA_WorkOrderItemVariant rows for the case this specifically fixes).
const isQtyRowsPristine = (rs: QtyRow[]): boolean =>
  rs.length === 1 && !rs[0].color.trim() && !rs[0].price && !rs[0].surplus && !rs[0].lot.trim() && Object.values(rs[0].sizes).every((v) => !num(v));
// StyleCard.colorways ({swatchCardId, colorName, pantoneCode}[] — swatchCardId is actually a real
// ColorCard.id despite the field's legacy name; see general-tab.tsx's own colorwayPick, sourced
// from plmApi.colors.list()) is the Style's own already-working multi-color picker (search +
// add/remove + Save/Reload, all pre-existing — see plm/style-cards/[id]/_components/general-tab.tsx).
// Reused as-is, read-only, here: one blank Color row per colorway, keyed by its display name —
// the same text-match identity (case-insensitive Color match) Variant-2/Production-Color mapping
// and Requirements calculation already use everywhere else, so a row created this way behaves
// identically to one a user typed by hand once it reaches Save/Calculate.
const qtyRowsFromColorways = (card: any): QtyRow[] | null => {
  const colorways = Array.isArray(card?.colorways) ? card.colorways : [];
  if (!colorways.length) return null;
  return colorways.map((cw: any) => ({ ...blankQtyRow(), color: String(cw?.colorName || "").trim() })).filter((r: QtyRow) => r.color);
};
// Second-tier color-row fallback for a Style Card that never had its own colorways set at all
// (StyleCard.colorways === []) but DOES have Material Colors already selected on its BOM — e.g.
// a fabric item with 2 colors chosen via Choose Color's own multi-select. With no colorways to go
// on, that BOM color data is the only color information that exists for this Style, so it is used
// to derive the Production Color rows instead — but ONLY from the material(s) marked "Main
// Fabric" (bom-tab.tsx's own existing checkbox), never a blind union across every BOM line.
// Reference-ERP evidence: a trim's own fixed Material Color (e.g. a reflector tape's grey swatch)
// never becomes its own "production color" row just because it happens to have one set — only the
// garment's actual Main Fabric colors represent real production colors. A Style Card with no
// material marked Main Fabric has no reliable single source to draw from, so this returns null
// rather than guessing from an arbitrary/irrelevant trim's own color. Only ever consulted when
// qtyRowsFromColorways() itself returned null — a Style Card with real colorways always wins.
const qtyRowsFromStyleBomColors = (bomLines: any[]): QtyRow[] | null => {
  const seen = new Map<string, string>();
  for (const l of Array.isArray(bomLines) ? bomLines : []) {
    if (!l?.mainFabric) continue;
    const id = l?.colorCardId;
    if (!id || seen.has(id)) continue;
    const label = String(l?.colorCard?.code || l?.colorCard?.name || "").trim();
    if (label) seen.set(id, label);
  }
  if (!seen.size) return null;
  return Array.from(seen.values()).map((color) => ({ ...blankQtyRow(), color }));
};
// Combines both tiers for a given Style Card — colorways first, BOM-color union only as a
// fallback (and only fetched at all when colorways is genuinely empty, so a normal Style Card
// with real colorways never pays for the extra request).
const resolveQtyRowsForStyleCard = async (card: any): Promise<QtyRow[] | null> => {
  const fromColorways = qtyRowsFromColorways(card);
  if (fromColorways || !card?.id) return fromColorways;
  try {
    const bomLines: any = await plmApi.styleBom.get(card.id);
    return qtyRowsFromStyleBomColors(Array.isArray(bomLines) ? bomLines : []);
  } catch {
    return null;
  }
};

type NoteRow = { id: number; explanationText?: string; explanation?: string; quantity?: number; amount?: number };

interface StyleCardLookupRow extends CardLookupRow { raw: any }

// Work Order transaction screen — dense legacy-ERP layout matching the reference screenshots.
// General/Style Info/Size Selection/C-S Details/BOM all bind to the real, pre-existing
// MA_WorkOrder/MA_WorkOrderItem/MA_WorkOrderItemVariant/MA_Recipe/MA_RecipeItem legacy tables
// (work-order.service.ts) plus the real Prisma StyleCard (Style master) — no new database
// structure. Style is looked up via the SAME StyleCard the PLM Style Card screen already owns
// (plmApi.styleCards), never a second Style master.
export default function WorkOrderPage() {
  const router = useRouter();
  const searchParams = useWorkspaceSearchParams();
  const tabCtx = useWorkspaceTabContext(); // null when rendered standalone (deep link, no tab bar)
  const updateTabHref = useWorkspaceStore((s) => s.updateTabHref);
  const initialMode = (searchParams.get("mode") as "view" | "edit" | "create" | null) || "create";
  const initialId = searchParams.get("id");
  // "Create Order" on a Style Card's Order Info tab navigates here with this param set — see
  // navigate-to-work-order below. Only ever consulted for a brand-new Work Order (no initialId);
  // opening this screen directly (Work Orders list -> New, or an existing Work Order) is
  // completely unaffected, same as before this feature.
  const initialStyleCardId = searchParams.get("styleCardId");
  // Set on this tab's own href (see the auto-preselect effect's catch branch below) once its
  // styleCardId has been confirmed dead and stripped out — a plain in-memory flag can't survive
  // that because patching tab.href re-keys WorkspaceContentStack's Provider (key includes href)
  // and remounts this whole component fresh; encoding it in the URL is what survives the remount.
  const initialStyleCardMissing = searchParams.get("styleCardMissing") === "1";
  const { round, ensureLoaded } = useDecimalParameters();
  useEffect(() => { ensureLoaded(); }, [ensureLoaded]);

  const [woId, setWoId] = useState<number | null>(null);
  const [header, setHeader] = useState(emptyHeader);
  const [readOnly, setReadOnly] = useState(initialMode === "view");
  const [loading, setLoading] = useState(!!initialId);
  const [saving, setSaving] = useState(false);
  const [lastSaved, setLastSaved] = useState(emptyHeader);

  const [styleRows, setStyleRows] = useState<StyleRow[]>([blankStyleRow()]);
  // The Style rows as last loaded / saved (styleRowsKey) — any difference is an unsaved change.
  const [savedStyleRowsKey, setSavedStyleRowsKey] = useState(() => styleRowsKey([blankStyleRow()]));
  // Rows carrying Style text (Explanation / Special Code) without a selected Style Card — NOT linked.
  const unlinkedStyleRowIds = useMemo(() => new Set(styleRows
    .filter((r) => !r.styleCardId && !!(r.explanation.trim() || r.specialCode.trim()))
    .map((r) => r.id)), [styleRows]);
  const [styleCardFull, setStyleCardFull] = useState<any>(null); // full detail of styleRows[0]'s StyleCard, for sizes/washCare/gallery
  // Which SIZE COLUMNS appear (selectedSizes below) and what QUANTITY VALUE sits in each cell
  // (qtyRows, further down) are two intentionally separate pieces of state — column structure is
  // derived fresh every render from the Style Card/saved data/manual override below, but the
  // actual entered numbers always live in qtyRows and are NEVER rewritten by that derivation. A
  // size appearing/disappearing from the column list only changes which keys of each row's own
  // `sizes` object are rendered — it can never blank out a value that's still in there for a key
  // that's still selected. These two are the only real, storable inputs to the column derivation:
  //   savedSizes      — reconstructed from this Work Order's own MA_WorkOrderItemVariant rows on
  //                      load() (empty for a Work Order with no quantities entered/saved yet).
  //   manualSizeGroup — an explicit right-click "Select Size" override (Size Group picker, still
  //                      reachable from the header's own [...] actions menu / right-click), never
  //                      persisted (see load()'s own comment on why), reset on every load/style
  //                      change so it can never outlive the record it was picked for.
  const [savedSizes, setSavedSizes] = useState<string[]>([]);
  const [manualSizeGroup, setManualSizeGroup] = useState<{ codes: string[]; label: string } | null>(null);
  const [qtyRows, setQtyRows] = useState<QtyRow[]>([blankQtyRow()]);
  const [primaryItemId, setPrimaryItemId] = useState<number | undefined>(undefined);

  const [explanationRows, setExplanationRows] = useState<NoteRow[]>([]);
  const [activityRows, setActivityRows] = useState<NoteRow[]>([]);
  const [expenseRows, setExpenseRows] = useState<NoteRow[]>([]);

  // BOM rows/tab state now live entirely inside BomTab (mounted below in "workOrder" mode) — no
  // parallel bomLines/bomTab state here anymore.
  const [bomReloadTick, setBomReloadTick] = useState(0);
  const [bomTransfer, setBomTransfer] = useState<{ token: number; linesByType: Record<string, any[]> } | null>(null);
  const [bomDirty, setBomDirty] = useState(false);
  const bomSaveRef = useRef<(() => Promise<boolean>) | null>(null);
  // Re-mounts BomTab (its key) so it re-reads the saved BOM — after C/S Details wrote mappings.
  const refreshBomTab = () => setBomReloadTick((t) => t + 1);
  // Customized Fields (User Defined Fields, entity "WorkOrder") — stored by this screen's Save
  // below, after the header and before the reload, same as the BOM.
  const udfRef = useRef<CustomizedFieldsHandle>(null);
  const [udfDirty, setUdfDirty] = useState(false);
  const [outerTab, setOuterTab] = useState("General");
  const registerBomSave = useCallback((fn: (() => Promise<boolean>) | null) => { bomSaveRef.current = fn; }, []);
  // BomTab mounts on the first visit to the BOM tab and then stays mounted (hidden) so an unsaved
  // transfer/edit survives switching tabs until Save.
  const [bomTabVisited, setBomTabVisited] = useState(false);

  // Material x Production Color columns for the C/S Details grid — an INDEPENDENT read (and,
  // for the Choose-Color cells, write) of the Work Order's own real BOM (MA_RecipeItem via
  // legacyErpApi.workOrders.listBom/upsertBom, the exact same table/endpoints BomTab itself
  // already uses). Deliberately NOT lifted out of BomTab's own internal state — BomTab keeps its
  // own load/save entirely as-is; this is a second, independent reader/writer of the same
  // already-existing data, refreshed after anything that can change it (initial load, Transfer
  // from Style Card, switching onto this tab). Grouped by Variant-1 (material identity) with the
  // same "text first, card id only as fallback" key BomTab's own materialGroups uses, so a
  // material with no linked Fabric/Trim Card still gets its own column instead of disappearing.
  const [bomMaterialGroups, setBomMaterialGroups] = useState<{
    key: string; lineType: string; materialLabel: string; fabricInventoryId: number | null; variant: string; rows: any[]; mainFabric: boolean;
    // Positions of `rows` in bomLinesByType[lineType].lines — what a mapping edit changes.
    indexes: number[];
  }[]>([]);
  // Every line of each type exactly as loaded (own BOM, else the Style Card fallback), in order —
  // a C/S Details mapping edit saves the WHOLE type from a fresh copy of this list, so no line is
  // ever dropped, reordered or has its fields thinned out.
  const [bomLinesByType, setBomLinesByType] = useState<Record<string, { source: "own" | "style"; lines: any[] }>>({});
  const [colorCards, setColorCards] = useState<{ id: string; code: string; name: string }[]>([]);
  useEffect(() => {
    plmApi.colors.list().then((r: any) => setColorCards(Array.isArray(r) ? r : [])).catch(() => {});
  }, []);
  // Same "Work Order owns it if it has any lines of that type, otherwise fall back to the linked
  // Style Card's own BOM" priority fabric-yarn-requirements.service.ts's resolveBomLines() already
  // enforces for Requirements calculation — applied here too, decided independently per lineType,
  // so the C/S Details material columns populate automatically the moment a Work Order is linked
  // to a Style Card with a BOM. No manual "Transfer from Style Card" click required; that button
  // still exists for a user who wants to make the copy permanent/editable up front, but is no
  // longer a precondition for the columns to appear. Style-sourced rows are normalized into the
  // exact same shape a real MA_RecipeItem row already has (inventoryId/variant1/variant2/
  // colorCardId/quantity/unitId/price/wastage) so nothing downstream needs to know or care which
  // source a group's rows came from.
  // Several loads can overlap (opening the record, the Style Card link resolving, Production Colors
  // being typed, a save's reload): only the most recently STARTED one may set state, so an older
  // pass that happens to finish last (e.g. one that ran before the Style Card link was known and
  // therefore found no fallback lines) can never overwrite newer data.
  // The Production Colors as SAVED (load()) — the ONE → 2+ re-map (remapFrom) compares the screen with them.
  const [savedProductionColors, setSavedProductionColors] = useState<string[]>([]);
  const bomLoadSeq = useRef(0);
  const loadBomMaterialGroups = async (id: number) => {
    const seq = ++bomLoadSeq.current;
    try {
      const lineTypes = ["fabric", "trim", "ornament", "process"] as const;
      const ownResults = await Promise.all(lineTypes.map((lt) => legacyErpApi.workOrders.listBom(id, lt).catch(() => [])));
      // Per type: initialized (its own header — possibly emptied on purpose) or never initialized.
      const bomStatus: any = await legacyErpApi.workOrders.bomStatus(id).catch(() => null);
      const styleCardIdForFallback = styleRows[0]?.styleCardId;
      const styleLinesByType: Record<string, any[]> = { fabric: [], trim: [], ornament: [], process: [] };
      // The Style Card BOM: shown (read-only) for a type this Work Order never initialized.
      if (styleCardIdForFallback) {
        try {
          const styleBom: any = await plmApi.styleBom.get(styleCardIdForFallback);
          for (const l of Array.isArray(styleBom) ? styleBom : []) (styleLinesByType[l.lineType] ||= []).push(l);
        } catch { /* best-effort — no Style Card fallback available */ }
      }
      const map = new Map<string, { key: string; lineType: string; materialLabel: string; fabricInventoryId: number | null; variant: string; rows: any[]; mainFabric: boolean; indexes: number[] }>();
      const linesByType: Record<string, { source: "own" | "style"; lines: any[] }> = {};
      lineTypes.forEach((lt, i) => {
        const ownLines = Array.isArray(ownResults[i]) ? (ownResults[i] as any[]) : [];
        // Explicit Production Color mapping only: a Style Card fallback line has no Production
        // Color (Variant-2 blank), so it shows in no C/S cell until a user maps it — never
        // cycled, wrapped or broadcast to every row (the same rule Requirements charges by).
        // Rows sharing a Variant-1 (e.g. two Fabric rows both "F1") land in that ONE column.
        // Work Order BOM independence: its own saved lines; an initialized-but-empty type stays EMPTY;
        // only a type it never initialized shows the Style Card BOM — a read-only preview ("style"):
        // its coloured lines are shown pending, and the Work Order's Save creates that type's own BOM from them.
        const initialized = ownLines.length > 0 || !!bomStatus?.[lt]?.initialized;
        const lines = initialized ? ownLines : styleBomFallbackLines(styleLinesByType[lt]);
        linesByType[lt] = { source: initialized ? "own" : "style", lines };
        lines.forEach((l, index) => {
          const v1 = String(l.variant1 || "").trim();
          if (!v1 && l.inventoryId == null) return;
          // Own MA_RecipeItem rows carry this as isMaster (the DB column's real name, mirroring
          // bom-tab.tsx's own `mainFabric: !!l.isMaster` for Work Order mode); Style Card fallback
          // rows were already normalized to `mainFabric` above. Either source flows into the same
          // per-GROUP flag below, which is what the final sort keys off of.
          const isMainFabric = initialized ? !!l.isMaster : !!l.mainFabric;
          const key = materialKeyOf(l, lt)!;
          const existing = map.get(key);
          if (existing) { existing.rows.push(l); existing.indexes.push(index); existing.mainFabric = existing.mainFabric || isMainFabric; }
          else map.set(key, { key, lineType: lt, materialLabel: v1 || `Item #${l.inventoryId}`, fabricInventoryId: l.inventoryId ?? null, variant: v1, rows: [l], indexes: [index], mainFabric: isMainFabric });
        });
      });
      if (seq !== bomLoadSeq.current) return; // superseded by a newer load
      setBomLinesByType(linesByType);
      // "Main Fabric" (Style BOM's own existing checkbox, e.g. marked on Terry/Rib) always sorts
      // first, ahead of every other material — a fixed priority independent of BOM entry order.
      // Array.from + sort is stable in every JS engine this app targets, so within each partition
      // (main-fabric / not) materials keep their original relative order.
      setBomMaterialGroups(Array.from(map.values()).sort((a, b) => (b.mainFabric ? 1 : 0) - (a.mainFabric ? 1 : 0)));
    } catch {
      // best-effort; the grid simply shows no material columns if this fails
    }
  };
  // Loads independently of which secondary tab is active/default — the explicit call sites below
  // (load(), Transfer from Style Card, switching TO C/S Details) cover the moments something
  // actually changed, but "C/S Details" being the tab's own *default* value means Radix Tabs'
  // onValueChange never fires for it on initial mount, so a Work Order opened straight to its
  // default tab would otherwise never populate the material columns until the user clicked away
  // and back. This is the standard/automatic load path — every existing call site above is still
  // kept as-is for its own specific refresh moment.
  // Stable string key derived from just the Color text of each qtyRow (never sizes/price/lot) —
  // included in the effect's own deps below so it re-fires, with the CURRENT qtyRows already
  // closed over, the moment Production Colors actually change (auto-population resolving, a user
  // adding/renaming a Color row). Without this, the effect's closure could otherwise still be
  // holding whatever qtyRows looked like the last time woId/styleCardId themselves changed — a
  // real race that let a stale ("no colors yet") pass overwrite the correct cycled cell values
  // moments after they were first computed.
  const qtyColorsKey = useMemo(() => qtyRows.map((r) => r.color.trim()).join("‖"), [qtyRows]);
  useEffect(() => { if (woId) loadBomMaterialGroups(woId); }, [woId, styleRows[0]?.styleCardId, qtyColorsKey]);
  // The workspace keeps this screen mounted while other tabs are used, so its BOM copy goes stale
  // when e.g. the linked Style Card's BOM is edited and saved in another tab. Reload it whenever
  // this Work Order's tab becomes the active tab again.
  const isActiveWorkspaceTab = useWorkspaceStore((s) => !tabCtx || s.activeKey === tabCtx.tabKey);
  const wasActiveTab = useRef(isActiveWorkspaceTab);
  useEffect(() => {
    if (isActiveWorkspaceTab && !wasActiveTab.current && woId) loadBomMaterialGroups(woId);
    wasActiveTab.current = isActiveWorkspaceTab;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActiveWorkspaceTab]);
  // Choose Color lookup dialog for a C/S Details material cell (group + the row's own Color text).
  const [matColorLookupTarget, setMatColorLookupTarget] = useState<{ groupKey: string; rowColor: string } | null>(null);
  // The full line list of one type as it is on the server NOW (production-colour-mapping.ts
  // latestBomTypeLines): ONLY the Work Order's own BOM — its saved lines, or [] when the type is
  // initialized but empty. A type it never initialized is "uninitialized": mapping saves are refused
  // (Transfer from Style Card first) — they never copy the Style Card BOM in. `workOrderId` is passed
  // explicitly so a just-created Work Order (woId state not yet updated) can be used from save().
  const latestTypeLines = (workOrderId: number, lineType: string) => latestBomTypeLines({
    listOwn: async () => { const r: any = await legacyErpApi.workOrders.listBom(workOrderId, lineType as any); return Array.isArray(r) ? r : []; },
    isInitialized: async () => {
      const s: any = await legacyErpApi.workOrders.bomStatus(workOrderId).catch(() => null);
      return s && s[lineType] ? !!s[lineType].initialized : null;
    },
  });
  // A Material Color → Production Color mapping is stored ONLY on the Work Order's own BOM lines
  // (MA_RecipeItem.Variant2); StyleBomLine has no such field, and the Style Card BOM is never copied in
  // behind the user's back (fabric-yarn-requirements.service.ts updateRequirementLine). So SAVING a
  // mapping needs the Work Order's own BOM; READING does not — C/S Details, Requirements, Cutting and
  // Planning already use the Style Card BOM as a read-only fallback (resolveBomLines).
  const uninitializedMessage = (lineType: string) =>
    `This Work Order has no ${lineType} BOM of its own yet (C/S Details and Requirements are using the Style Card's ${lineType} BOM, read-only). Save the Work Order: its own ${lineType} BOM is then created from the Style Card with the matching colours mapped — after that a colour can be chosen here. Nothing was changed.`;

  type MappingEdit = (latest: any[]) => { ok: true; lines: any[] } | { ok: false; message: string };
  // Saves one type's mapping change. `edit` is applied to the LATEST server lines (never to the copy
  // C/S Details loaded earlier) and decides per cell whether the change still holds — an unrelated
  // BOM change elsewhere no longer blocks it, a change to that very cell still refuses it (with a
  // reload). Never drops/reorders a line or changes a line's colour (production-colour-mapping.ts).
  // The BOM tab (BomTab) keeps its OWN copy of these lines and saves all of them with the Work
  // Order's Save. So (1) while it holds unsaved edits, a mapping change here is refused — either
  // write would otherwise overwrite the other (e.g. bring back a mapping cleared here); and (2) after
  // every mapping write here, the BOM tab is reloaded (refreshBomTab) so its panel/grid show — and
  // later save — what is actually saved, never its stale copy.
  const saveTypeMapping = async (lineType: string, edit: MappingEdit, successMessage: string | null, workOrderId: number | null = woId) => {
    if (!workOrderId) { toast.error("Save the Work Order first"); return false; }
    if (bomDirty) {
      toast.error("The BOM tab has unsaved changes. Save the Work Order first, then change the mapping here — nothing was changed.");
      return false;
    }
    try {
      const latest = await latestTypeLines(workOrderId, lineType);
      if (!latest.ok) {
        toast.error(latest.reason === "uninitialized" ? uninitializedMessage(lineType) : "This Work Order's BOM could not be read. Nothing was saved — C/S Details has been reloaded.");
        await loadBomMaterialGroups(workOrderId);
        return false;
      }
      const result = edit(latest.lines);
      if (!result.ok) {
        toast.error(result.message);
        await loadBomMaterialGroups(workOrderId);
        return false;
      }
      await legacyErpApi.workOrders.upsertBom(workOrderId, lineType as any, result.lines);
      await loadBomMaterialGroups(workOrderId);
      refreshBomTab();
      if (successMessage) toast.success(successMessage);
      return true;
    } catch (e: any) {
      toast.error(e.message || "Failed to save the Material Color mapping");
      return false;
    }
  };

  // What one cell holds on screen right now — compared with the server's cell before saving.
  const seenCellOf = (group: (typeof bomMaterialGroups)[number], rowColor: string) =>
    cellSignature(bomLinesByType[group.lineType]?.lines ?? [], group.indexes, rowColor);
  const colourLabel = (id: unknown) => { const cc = colorCards.find((c) => c.id === id); return cc ? cc.code || cc.name : "—"; };
  const cellChangedMessage = (group: (typeof bomMaterialGroups)[number], rowColor: string) =>
    `${group.materialLabel} for ${rowColor} was changed since C/S Details was loaded (saved elsewhere). Nothing was saved — C/S Details has been reloaded with the current mapping.`;
  const materialRemovedMessage = (group: (typeof bomMaterialGroups)[number]) =>
    `${group.materialLabel} is no longer in this Work Order's ${group.lineType} BOM. Nothing was saved — C/S Details has been reloaded.`;

  // C/S Details cell → Choose Color: maps that Material Color to this row's Production Color for
  // this material only, ADDING to the cell — an existing mapping is never removed (Clear does that,
  // explicitly). When the cell already holds a different colour the user confirms first, since both
  // are then charged. Never changes another line's colour. If the cell was changed elsewhere in the
  // meantime, the user's choice is kept and offered again against the cell's CURRENT content.
  const [pendingCellSelect, setPendingCellSelect] = useState<{ group: (typeof bomMaterialGroups)[number]; rowColor: string; colorCardId: string; existing: string[]; seenCell?: string } | null>(null);
  const saveCellMapping = async (group: (typeof bomMaterialGroups)[number], rowColor: string, colorCardId: string, seenCell = seenCellOf(group, rowColor)) => {
    let changedCell: { latest: any[]; idx: number[] } | null = null;
    const ok = await saveTypeMapping(group.lineType, (latest) => {
      const r = rebaseCellEdit({ latest, lineType: group.lineType, materialKey: group.key, productionColor: rowColor, seenCell,
        apply: (lines, idx) => setCellMapping(lines, idx, rowColor, colorCardId) });
      if (r.ok) return r;
      if (r.reason === "cell-changed") changedCell = { latest, idx: materialIndexes(latest, group.lineType, group.key) };
      return { ok: false, message: r.reason === "material-removed" ? materialRemovedMessage(group) : cellChangedMessage(group, rowColor) };
    }, "Material Color mapped");
    if (!ok && changedCell) {
      // Not discarded: ask again, showing what the cell holds now.
      const { latest, idx } = changedCell as { latest: any[]; idx: number[] };
      const others = otherMappingsInCell(latest, idx, rowColor, colorCardId);
      if (others.length) setPendingCellSelect({ group, rowColor, colorCardId, existing: others.map((i) => colourLabel(latest[i]?.colorCardId)), seenCell: cellSignature(latest, idx, rowColor) });
      else return saveCellMapping(group, rowColor, colorCardId, cellSignature(latest, idx, rowColor));
    }
    return ok;
  };
  const setMaterialColorForCell = (group: (typeof bomMaterialGroups)[number], rowColor: string, colorCardId: string) => {
    const loaded = bomLinesByType[group.lineType]?.lines ?? [];
    const others = otherMappingsInCell(loaded, group.indexes, rowColor, colorCardId);
    if (!others.length) return saveCellMapping(group, rowColor, colorCardId);
    setPendingCellSelect({ group, rowColor, colorCardId, existing: others.map((i) => colourLabel(loaded[i]?.colorCardId)) });
  };

  // Automatic mapping rule (production-colour-mapping.ts positionalColourProposals): with ONE Production
  // Color every Material Color of each Fabric/Trim material maps to it; with 2+, each material's Nth
  // Material Color (Style Card BOM order) → the Nth Production Color row, no wrap. The same rule for the
  // pending cells, the Work Order's Save and Refresh Style Card → Add. Mapping is fully automatic: there
  // is no separate manual action and no per-assignment clear — picking a colour in a cell still adds one.
  const productionColorsNow = useMemo(() => qtyRows.map((r) => r.color.trim()).filter(Boolean), [qtyRows]);
  // The linked Style Card had NO production colours to fill the still-empty C/S Details grid with (no
  // Colorways, no coloured Main Fabric BOM line) — its Style Number, for the explanation shown in C/S
  // Details. Set only by the fill points below (create from Style Card, Style selection, reopening an
  // untouched Work Order, Refresh Style Card); nothing is ever invented in its place.
  const [styleColourGap, setStyleColourGap] = useState<string | null>(null);
  // Records the outcome of a fill attempt for `card` (null rows = the Style Card had no colours).
  const noteStyleColours = (card: any, rows: QtyRow[] | null) => setStyleColourGap(card && !rows?.length ? String(card.styleNumber || card.title || "the linked Style Card") : null);
  // Why C/S Details has no Production Colors, and how to get them: the linked Style Card is their only
  // source (its Colorways, else the colours of its Main Fabric BOM lines) — see resolveQtyRowsForStyleCard.
  const noProductionColoursMessage = styleColourGap
    ? `Style Card ${styleColourGap} has no production colours to fill C/S Details with: add its Colorways (Style Card → General → Colorways, then Save General Info) — or give its Main Fabric BOM line a colour — and click Refresh Style Card (⟳ beside the Style Name). Or enter the colours here with Add Color.`
    : "Enter the Production Colors on C/S Details first (Add Color).";
  const colourNameOf = (id: string) => colorCards.find((c) => c.id === id)?.name ?? null;
  // Each variant's colour ORDER for the rule is the Work Order's OWN BOM line order (user decision
  // 2026-11-27 — its own BOM is authoritative; e.g. W/O-000217 F2: NAVY BLUE 1st, OXFORD TAN 2nd); for a
  // type it never initialized, the Style Card's lines (the lines Save would create).
  // The lines the rule reads per Fabric/Trim type: the Work Order's own lines ("own" — an initialized but
  // emptied type has none, so it stays empty), or for a type it never initialized the Style Card's lines
  // ("style" — Save creates that type's own BOM from them with the mapping). Every unmapped colour is
  // proposed; explicit mappings are never changed — except the ONE → 2+ re-map below.
  // ONE → 2+ Production Colors (user decision 2026-11-27): while the Work Order was SAVED with a single
  // Production Color, the one-row rule mapped every colour to it. Once 2+ rows are on screen, the lines
  // mapped to that one colour are re-assigned by position (remapFromSingleRow) — shown pending, written by Save.
  const remapFrom = useMemo(() => {
    const saved = [...new Set(savedProductionColors.map((c) => c.trim().toLowerCase()).filter(Boolean))];
    const now = new Set(productionColorsNow.map((c) => c.toLowerCase()));
    return saved.length === 1 && now.size >= 2 && now.has(saved[0]) ? savedProductionColors.find((c) => c.trim().toLowerCase() === saved[0])!.trim() : null;
  }, [savedProductionColors, productionColorsNow]);
  const effectiveLinesByType = useMemo(() => {
    if (!remapFrom) return bomLinesByType;
    const out: typeof bomLinesByType = { ...bomLinesByType };
    for (const lt of MATCHING_COLOUR_LINE_TYPES) {
      const t = bomLinesByType[lt];
      if (t?.source === "own") out[lt] = { ...t, lines: remapFromSingleRow(t.lines, lt, productionColorsNow, remapFrom) };
    }
    return out;
  }, [bomLinesByType, productionColorsNow, remapFrom]);
  // C/S Details shows the lines being re-mapped at their NEW row (pending), not at their saved one.
  const displayMaterialGroups = useMemo(() => (effectiveLinesByType === bomLinesByType ? bomMaterialGroups
    : bomMaterialGroups.map((g) => ({ ...g, rows: g.indexes.map((i, k) => effectiveLinesByType[g.lineType]?.lines[i] ?? g.rows[k]) }))),
  [bomMaterialGroups, effectiveLinesByType, bomLinesByType]);
  const autoMappingSources = (linesByType: typeof bomLinesByType) =>
    MATCHING_COLOUR_LINE_TYPES
      .filter((lt) => linesByType[lt]?.lines.length)
      .map((lt) => ({ lineType: lt, source: linesByType[lt].source, lines: linesByType[lt].source === "style" ? withRealColours(linesByType[lt].lines) : linesByType[lt].lines }));
  const proposalsByType = (linesByType: typeof bomLinesByType, productionColors: string[]) =>
    autoMappingSources(linesByType)
      .map((t) => ({ ...t, proposals: positionalColourProposals(t.lines, t.lineType, productionColors, colourNameOf) }))
      .filter((t) => t.proposals.length);
  // Colours the rule cannot place (more colours than Production Color rows, or the row was mapped by hand
  // to another colour) — listed on C/S Details instead of being dropped silently ("F1 · PTA NI KI NAME").
  const unplacedColourLabels = useMemo(() => {
    if (!productionColorsNow.length) return [] as string[];
    const labelOf = (lineType: string, materialKey: string) => bomMaterialGroups.find((g) => g.lineType === lineType && g.key === materialKey)?.materialLabel ?? materialKey;
    return autoMappingSources(effectiveLinesByType).flatMap(({ lineType, lines }) =>
      unplacedColours(lines, lineType, productionColorsNow)
        .map((u) => `${labelOf(lineType, u.materialKey)} · ${colourLabel(u.colorCardId)}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveLinesByType, bomMaterialGroups, productionColorsNow, colorCards]);

  // AUTOMATIC MAPPING (pending until Save): while editing, the proposals are shown in their C/S Details
  // cells as pending and saved together with the Work Order's own Save (save() below). Viewing never
  // writes; a cell with an explicit mapping is never touched; a row beyond a material's colour count
  // simply stays "Select...".
  const pendingAutoMappings = useMemo(
    () => (readOnly || !productionColorsNow.length ? [] : proposalsByType(effectiveLinesByType, productionColorsNow)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [readOnly, effectiveLinesByType, productionColorsNow, colorCards],
  );
  // Pending Material Colors per C/S Details cell (material × Production Color) — one entry per distinct
  // colour assignment (two lines of one colour — e.g. two BOM rows sharing a Variant-1 — show it once).
  // Each is displayed on its own vertical sub-row, never concatenated into one cell.
  const pendingCellLabels = useMemo(() => {
    const m = new Map<string, { colorCardId: string; label: string }[]>();
    for (const t of pendingAutoMappings) for (const p of t.proposals) {
      const k = `${p.materialKey}|${p.productionColor.trim().toLowerCase()}`;
      const list = m.get(k) ?? m.set(k, []).get(k)!;
      if (!list.some((e) => e.colorCardId === p.colorCardId)) list.push({ colorCardId: p.colorCardId, label: colourLabel(p.colorCardId) });
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingAutoMappings, colorCards]);

  // Missing Production Color rows (approved: Fabric variants only, 2+ rows). When a Fabric variant has
  // more unmapped colours than this Work Order has Production Color rows, the missing rows are appended
  // here — named by the colour code, zero quantities, UNSAVED (they reach the database only with the
  // Work Order's Save, together with the pending mappings that fill them). Existing rows are never
  // changed or reordered. Only once a row exists (the untouched single blank row keeps its own
  // colorway / Main Fabric auto-population), never in read-only view, and a name added once is not
  // re-added while these rows stay on screen — so a row the user deletes stays deleted (its colour is
  // then reported). load() clears this when it replaces the rows with the saved ones.
  const autoAddedRowNames = useRef(new Set<string>());
  const announcedRowNames = useRef(new Set<string>()); // the "rows added" message, once per name
  useEffect(() => {
    if (readOnly || !productionColorsNow.length) return;
    const fabric = autoMappingSources(effectiveLinesByType).find((t) => t.lineType === "fabric")?.lines ?? [];
    if (!fabric.length) return;
    const labelOf = (id: string) => { const cc = colorCards.find((c) => c.id === id); return cc ? (cc.code || cc.name || null) : null; };
    const added = productionRowsToAdd(fabric, productionColorsNow, labelOf).filter((n) => !autoAddedRowNames.current.has(n.toLowerCase()));
    if (!added.length) return;
    for (const n of added) autoAddedRowNames.current.add(n.toLowerCase());
    setQtyRows((prev) => {
      const present = new Set(prev.map((r) => r.color.trim().toLowerCase()));
      const rows = added.filter((n) => !present.has(n.toLowerCase())).map((color) => ({ ...blankQtyRow(), color }));
      return rows.length ? [...prev, ...rows] : prev;
    });
    const announce = added.filter((n) => !announcedRowNames.current.has(n.toLowerCase()));
    for (const n of announce) announcedRowNames.current.add(n.toLowerCase());
    if (announce.length) toast.info(`Production Color rows added from the BOM: ${announce.join(", ")} — enter their quantities, then Save.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly, effectiveLinesByType, productionColorsNow, colorCards]);

  const [styleLookupOpen, setStyleLookupOpen] = useState(false);
  const [lookupRowId, setLookupRowId] = useState<string | null>(null);
  // True only while THIS tab's own linked Style Card genuinely failed to resolve (see the
  // auto-preselect effect below) — rendered as an inline banner inside this component's own tree,
  // never a global toast, so it can only ever be visible while this tab itself is the one showing
  // (WorkspaceContentStack hides inactive tabs via an ancestor `hidden` class; a portal-based toast
  // has no such scoping, which is exactly how the old version leaked onto other screens).
  const [styleCardMissing, setStyleCardMissing] = useState(initialStyleCardMissing);

  const totalQuantity = useMemo(
    () => qtyRows.reduce((sum, r) => {
      const rowTotal = Object.values(r.sizes).reduce<number>((s, v) => s + num(v), 0);
      return sum + rowTotal;
    }, 0),
    [qtyRows],
  );

  // Dedupe + trim helper — a duplicate size code would otherwise render two grid columns bound to
  // the exact same `sizes[code]` value under a duplicate React key, which is what "the column
  // won't let you type" actually is when it happens: React can't reliably tell the two same-keyed
  // cells apart across re-renders. One column per real, distinct size code, always.
  const cleanSizes = (raw: unknown): string[] => Array.from(new Set(
    (Array.isArray(raw) ? raw : [])
      .filter((s: any): s is string => typeof s === "string" && s.trim() !== "")
      .map((s: string) => s.trim())
  ));

  // The linked Style Card's OWN current sizes (StyleCard.sizes — the exact field/data the Style
  // Card's own General tab "Select Sizes" control already manages) — recomputed every time
  // styleCardFull changes, so it is IMPOSSIBLE for this to lag behind whichever Style Card is
  // currently loaded/selected. This is what was missing before: sizes were being copied into
  // independent useState via a "only if not already set" guard, which is exactly what let a
  // PREVIOUS record's sizes survive a switch to a new one.
  const styleCardSizes = useMemo<string[]>(() => cleanSizes(styleCardFull?.sizes), [styleCardFull]);

  // ONE derived source of truth for both the Size Columns selector and the C/S Details grid —
  // never independently set. Priority: an explicit manual Size Group override (right-click Select
  // Size) > this Work Order's own already-saved Manufacturing Quantity sizes (real DB data for
  // THIS record) > the linked Style Card's current sizes > empty (no fabricated fallback, ever).
  const selectedSizes = useMemo<string[]>(() => {
    if (manualSizeGroup) return manualSizeGroup.codes;
    if (savedSizes.length) return savedSizes;
    return styleCardSizes;
  }, [manualSizeGroup, savedSizes, styleCardSizes]);

  const load = async (id: number) => {
    setLoading(true);
    // A manual Size Group override is never persisted (see below) and belongs to whatever record
    // was previously open in this same tab, if any — always start a fresh load with none, so
    // sizes fall through to this record's own saved/Style Card data instead of carrying over a
    // stale override from a different Work Order.
    setManualSizeGroup(null);
    setStyleCardMissing(false); // this is a different, already-saved record — any stale banner from a previous tab session no longer applies
    try {
      const wo = await legacyErpApi.workOrders.get(id);
      const acc = (wo as any).currentAccountId ? await legacyErpApi.accounts.get((wo as any).currentAccountId).catch(() => null) : null;
      const f: any = {
        ...emptyHeader, ...(wo as any),
        workOrderDate: (wo as any).workOrderDate ? String((wo as any).workOrderDate).slice(0, 10) : emptyHeader.workOrderDate,
        deliveryDate: (wo as any).deliveryDate ? String((wo as any).deliveryDate).slice(0, 10) : "",
        agreedDeliveryDate: (wo as any).agreedDeliveryDate ? String((wo as any).agreedDeliveryDate).slice(0, 10) : "",
        planDate: (wo as any).planDate ? String((wo as any).planDate).slice(0, 10) : "",
        shipmentDate: (wo as any).shipmentDate ? String((wo as any).shipmentDate).slice(0, 10) : "",
        handoverDate: (wo as any).handoverDate ? String((wo as any).handoverDate).slice(0, 10) : "",
        cuttingApprovedDate: (wo as any).cuttingApprovedDate ? String((wo as any).cuttingApprovedDate).slice(0, 10) : "",
        isClosed: !!(wo as any).isClosed, isSample: !!(wo as any).isSample, isItemDiscount: !!(wo as any).isItemDiscount,
        currentAccountLabel: currentAccountLabel(acc),
      };
      // MA_WorkOrder has many nullable legacy text/numeric columns (customerOrderNo, specialCode,
      // uD_Brands, seasonCode, productionCertificates, ...) — the raw `...wo` spread above passes
      // a real DB `null` straight through for any of them, which every controlled <input
      // value={header.x}> below can't render (React: "value prop on input should not be null").
      // The date fields already get their own explicit null-coalescing above; this generically
      // covers every other field declared in emptyHeader using ITS OWN already-correct default —
      // so this never needs updating when a new header field is added.
      for (const key of Object.keys(emptyHeader) as (keyof typeof emptyHeader)[]) {
        if (f[key] === null) f[key] = emptyHeader[key];
      }
      setHeader(f);
      setLastSaved(f);
      setWoId((wo as any).id);
      // Material-columns load is deferred to right after qtyRows is resolved further down (see
      // finalQtyRows) — calling it here too, before Production Colors are known, only produced a
      // throwaway "no colors yet" pass immediately superseded by the real one, and doubling every
      // fetch this function makes was enough extra load to trip the API's rate limiter during
      // create-then-save (where load() itself, several other effects, and a component remount can
      // all fire in the same second). One correctly-timed call is both cheaper and correct.

      // Resolve the 8 FK ids stored on the header (Warehouse/Factory/Country/Customer Represent/
      // Certification/Initial Cost/Project/Commissioner/CMT Forex) back to display labels — the
      // list endpoints only support typeahead search, so a saved id needs the dedicated
      // resolve-by-id lookup (legacy-master-lookup.controller.ts's new :key/:id route) instead.
      const resolveLabel = (key: string, id: any) => id ? legacyErpApi.lookupTableGet(key, Number(id)).catch(() => null) : Promise.resolve(null);
      const resolveAccount = (id: any) => id ? legacyErpApi.accounts.get(Number(id)).catch(() => null) : Promise.resolve(null);
      Promise.all([
        resolveLabel("warehouse", f.warehouseId), resolveAccount(f.factoryId), resolveLabel("country", f.countryId),
        resolveLabel("employee", f.employeeId), resolveLabel("certification", f.certificationId),
        resolveLabel("initial-cost", f.initialCostId), resolveLabel("project", f.projectId),
        resolveAccount(f.brokerId), resolveLabel("forex", f.cmtForexId),
        f.costingSheetId ? plmApi.costingSheets.lookup({ id: String(f.costingSheetId) }).then((rows) => rows[0] ?? null).catch(() => null) : Promise.resolve(null),
      ]).then(([wh, fac, ctry, emp, cert, ic, proj, brk, fx, cs]: any[]) => {
        const labels = {
          // Never the raw id: a link that can't be resolved (not visible to this user's company, or
          // the lookup failed) says so; the stored id is kept as-is until the user changes it.
          costingSheetLabel: cs ? costingSheetLabel(cs) : f.costingSheetId ? "Linked costing sheet unavailable" : "",
          warehouseLabel: wh?.name || "", factoryLabel: currentAccountLabel(fac),
          countryLabel: ctry?.name || "", employeeLabel: emp?.name || "", certificationLabel: cert?.name || "",
          initialCostLabel: ic?.name || "", projectLabel: proj?.name || "",
          brokerLabel: currentAccountLabel(brk), cmtForexLabel: fx?.name || "",
        };
        // Applied to BOTH header and lastSaved — resolving a display label is not a user edit,
        // so it must never flip isDirty (and trigger useWorkspaceDirty's auto-save) on its own.
        setHeader((p) => ({ ...p, ...labels }));
        setLastSaved((p) => ({ ...p, ...labels }));
      });

      const items = await legacyErpApi.workOrders.listItems(id).catch(() => []);
      const itemList = Array.isArray(items) ? items : [];
      // Style Name / Code come ONLY from the row's linked Style Card (resolved below) — the saved
      // Explanation text is shown in Explanation, never presented as a selected Style Card.
      // Row 1 gets the header's link (MA_WorkOrder.StyleCardId) once that Style Card is fetched below —
      // that change of styleRows[0].styleCardId is what re-runs loadBomMaterialGroups after a reload, so it
      // is kept as it was. The "saved" baseline for unsaved changes already counts row 1 as linked.
      const loadedStyleRows: StyleRow[] = itemList.length ? itemList.map((r: any) => ({
        id: uid(), recId: r.id, styleCardId: r.styleCardId || "", styleCode: "", styleName: "",
        explanation: r.explanation || "", specialCode: r.specialCode || "", routeCode: "",
        forexUnitPrice: num(r.forexUnitPrice), unitPrice: num(r.unitPrice), packageQuantity: num(r.packageQuantity),
        customerOrderNo: r.customerOrderNo || "", partOrderNo: r.partOrderNo || "",
        shipmentDate: r.shipmentDate ? String(r.shipmentDate).slice(0, 10) : "",
      })) : [blankStyleRow()];
      setStyleRows(loadedStyleRows);
      setSavedStyleRowsKey(styleRowsKey(loadedStyleRows.map((r, i) => (i === 0 && f.styleCardId ? { ...r, styleCardId: String(f.styleCardId) } : r))));

      // Restore the real Style Card link (f.styleCardId — MA_WorkOrder.StyleCardId, carried
      // through the generic `{...emptyHeader, ...wo}` spread above like any other header field)
      // onto row 0's in-memory selection + styleCardFull, fixing "Global Rule #5"'s own
      // documented gap for the one thing that now actually persists.
      //
      // styleCode/styleName here now ALWAYS prefer the freshly-fetched StyleCard record over
      // `r.styleCode`/`r.styleName` — this is a real fix, not a style choice: `r.styleName` above
      // was seeded from `r.explanation` (MA_WorkOrderItem.Explanation), which save() itself writes
      // as `explanation: r.explanation || r.styleName` — i.e. a PERMANENT SNAPSHOT of whatever the
      // Style Card's title was at the moment of that save. The previous `r.styleName ||
      // linkedStyleCard.title` fallback order meant that snapshot, once non-empty, could never be
      // displaced by a newer title even after a full reload — exactly the reported "Style Name not
      // reliably shown / stale after the linked Style Card is edited elsewhere" bug. `styleCode`
      // never showed this symptom only because nothing ever seeds it from a snapshot before this
      // point (it starts "" above) — flipped here too, for the same correctness reason, not because
      // it was broken. `r.styleCode || r.styleName` remains the fallback ONLY for when there is no
      // real link (f.styleCardId falsy) or the fetch genuinely fails (catch block below) — i.e.
      // exactly "if StyleCard cannot be resolved, don't fabricate a name," never overwriting real
      // saved text with nothing.
      let linkedStyleCard: any = null;
      if (f.styleCardId) {
        try {
          linkedStyleCard = await plmApi.styleCards.get(f.styleCardId);
          setStyleRows((rs) => rs.map((r, i) => i === 0 ? {
            ...r, styleCardId: linkedStyleCard.id, styleCode: linkedStyleCard.styleNumber || r.styleCode, styleName: linkedStyleCard.title || r.styleName,
            // Route Code is not stored on the Work Order — it is the linked Style Card's (as on Select / Refresh).
            routeCode: effectiveRouteCode(linkedStyleCard) || r.routeCode,
          } : r));
          setStyleCardFull(linkedStyleCard);
        } catch {
          // Style Card may have been deleted since (FK is ON DELETE SET NULL, so this can only
          // be a transient fetch failure, not a dangling reference) — row 0's own already-loaded
          // text fields are left exactly as set above; its link is kept (shown "Unavailable"), so Save
          // never drops it and the row is not an unsaved change.
          setStyleRows((rs) => rs.map((r, i) => (i === 0 ? { ...r, styleCardId: String(f.styleCardId) } : r)));
        }
      }
      // Every other row's OWN saved link (MA_WorkOrderItem.StyleCardId): resolved by its id, per row —
      // a row never borrows another row's Style Card. Row 1 is resolved from the header link above
      // (when it has one). A failed fetch keeps the id (so Save keeps the link) and says so.
      const rowLinks = itemList.map((r: any, i: number) => (i === 0 && f.styleCardId ? "" : String(r.styleCardId || "")));
      const toResolve = [...new Set(rowLinks.filter(Boolean))];
      if (toResolve.length) {
        const cards = new Map<string, any>(await Promise.all(toResolve.map(async (sid) => [sid, await plmApi.styleCards.get(sid).catch(() => null)] as [string, any])));
        setStyleRows((rs) => rs.map((r, i) => {
          const card = rowLinks[i] ? cards.get(rowLinks[i]) : undefined;
          return card ? { ...r, styleCardId: card.id, styleCode: card.styleNumber || "", styleName: card.title || "", routeCode: effectiveRouteCode(card) || r.routeCode } : r;
        }));
      }

      const primId = itemList[0]?.id;
      setPrimaryItemId(primId);
      const variants = primId ? await legacyErpApi.workOrders.listItemVariants(primId).catch(() => []) : [];
      const variantList = Array.isArray(variants) ? variants : [];
      const byColor = new Map<string, QtyRow>();
      const sizesSeen = new Set<string>();
      for (const v of variantList) {
        const [color, size] = String(v.explanation || "").split(COLOR_SIZE_SEP);
        // Guard on SIZE, not color — a blank Color is a completely valid, common case (every
        // brand-new qtyRow starts with color:"" via blankQtyRow(), and nothing requires the user
        // to fill it in before entering size quantities). The composite key is "Color‖Size", so a
        // row with no size half at all (explanation genuinely empty/unparseable — no persisted
        // size data to recover) is the only thing actually worth skipping here. The previous
        // `if (!color) continue` silently dropped every size value on EVERY blank-color row on
        // reload — real data was persisted correctly (MA_WorkOrderItemVariant/save() were never
        // the problem), this reconstruction step just refused to read a color of "" back in.
        if (!size) continue;
        sizesSeen.add(size);
        if (!byColor.has(color)) byColor.set(color, { id: uid(), color, price: num(v.unitPrice), surplus: num(v.additionalQuantity), lot: v.barcode || "", sizes: {} });
        const row = byColor.get(color)!;
        row.sizes[size] = num(v.quantity);
      }
      // Same priority as selectedSizes just below: this Work Order's OWN saved Manufacturing
      // Quantity rows always win; the linked Style Card's colors are only used to pre-populate
      // blank Color rows when this record genuinely has none saved yet — never merged with, and
      // never overwrites, real saved data. "Genuinely none saved yet" now also covers a Work Order
      // that was already saved once with its size columns rendered but every cell still at 0 (a
      // single blank-color row, isQtyRowsPristine's broadened definition) — that grid state is
      // exactly as untouched as a brand-new Work Order's, so it stays eligible for auto-population
      // instead of getting permanently stuck showing a bare, colorless grid.
      const reconstructedRows = byColor.size ? Array.from(byColor.values()) : [blankQtyRow()];
      const styleFillRows = isQtyRowsPristine(reconstructedRows) ? await resolveQtyRowsForStyleCard(linkedStyleCard) : null;
      const finalQtyRows = styleFillRows || reconstructedRows;
      // Explain an empty grid only when it was eligible for the Style Card's colours and there were none.
      noteStyleColours(isQtyRowsPristine(reconstructedRows) ? linkedStyleCard : null, styleFillRows);
      // Material-columns cycle-fill re-runs on its own once this lands — see qtyColorsKey's own
      // comment on the loadBomMaterialGroups effect just above, which is what actually reacts to
      // this. No explicit call needed here (nor is it safe to add one back: a second concurrent
      // pass here, on top of that effect's own, is exactly what caused a request-storm/rate-limit
      // during create-then-save before this was fixed).
      // The rows are being REPLACED by the saved ones, so rows the missing-rows effect added earlier
      // are gone for a reason other than the user deleting them: let it add them again (two
      // overlapping loads — React Strict Mode runs the mount load twice in development — would
      // otherwise leave the second load's rows without them, permanently).
      autoAddedRowNames.current.clear();
      setSavedProductionColors(Array.from(byColor.keys()));
      setQtyRows(finalQtyRows);
      // Feeds the selectedSizes derivation above -- this record's own real saved sizes when it
      // has any (MA_WorkOrderItemVariant), else the derivation itself falls through to the linked
      // Style Card's current sizes (styleCardFull was just set above, if f.styleCardId was
      // present) -- no separate fallback call needed here, one source of truth handles both cases.
      setSavedSizes(Array.from(sizesSeen));

      // BOM itself (Fabric/Trim/Ornament/Process rows) is loaded by BomTab's own internal load()
      // once mounted in "workOrder" mode below — no parallel fetch/state here.
      const [expl, acts, exps] = await Promise.all([
        legacyErpApi.workOrders.listTab(id, "work-order-explanation").catch(() => []),
        legacyErpApi.workOrders.listTab(id, "work-order-activities").catch(() => []),
        legacyErpApi.workOrders.listTab(id, "work-order-expenses").catch(() => []),
      ]);
      setExplanationRows(Array.isArray(expl) ? expl : []);
      setActivityRows(Array.isArray(acts) ? acts : []);
      setExpenseRows(Array.isArray(exps) ? exps : []);
    } catch (e: any) {
      toast.error(e.message || "Failed to load work order");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { if (initialId) load(Number(initialId)); }, [initialId]);
  useEffect(() => { setReadOnly(initialMode === "view"); }, [initialMode]);

  // Patches THIS tab's own persisted href in place — never router.replace/openTab, which would
  // touch the live browser URL and/or activeKey. Reused by both the Style Card normalization
  // below and save()/switchToEdit()'s own CREATE->EDIT / VIEW->EDIT route sync: after
  // router.replace changes the visible URL, this is what keeps the workspace tab bar's own
  // persisted state (what a reload actually rehydrates from) pointed at the same place — without
  // it, a reload restores the tab's OLD href instead of the route the app is actually showing
  // (the root cause of the duplicate-Work-Order-on-reload bug: a stale ?mode=create&styleCardId=X
  // href surviving past the point the record was already saved as a real, numbered Work Order).
  // Patching href re-keys WorkspaceContentStack's Provider for THIS tab only (its key is
  // `${tab.key}:${tab.href}`) and remounts THIS component immediately — every other open tab's
  // own key is untouched, so nothing else is affected, no tab is activated/created/closed, and no
  // focus is stolen. Callers must only invoke this once any async work whose result should
  // survive the remount (DB writes, load()) has already completed — see call sites.
  const syncTabHref = (href: string) => { if (tabCtx) updateTabHref(tabCtx.tabKey, href); };

  // Rewrites the tab's href (via syncTabHref above) to strip the dead styleCardId param and,
  // while `missing` is true, carry a styleCardMissing=1 sentinel instead. The sentinel (not
  // component state) is what the banner's initial value reads on the next mount, since the same
  // remount that discards a plain useState flag also happens here. ONLY EVER CALL THIS AT MOUNT
  // TIME (the effect below, before the user has touched anything else) — calling it later, after
  // the user has entered other data, would silently discard all of it via that same remount.
  // That's exactly why onStyleSelected and the banner's own Dismiss button deliberately do NOT
  // call this.
  const normalizeTabStyleCardParam = (missing: boolean) => {
    if (!tabCtx) return;
    const params = new URLSearchParams(tabCtx.params);
    params.delete("styleCardId");
    if (missing) params.set("styleCardMissing", "1"); else params.delete("styleCardMissing");
    const qs = params.toString();
    syncTabHref(qs ? `/legacy-erp/work-orders?${qs}` : "/legacy-erp/work-orders");
  };

  // Auto-select the Style Card this new Work Order was created from ("+ Create Order" on
  // Style Card -> Order Info). Only for a brand-new Work Order (initialId unset) — an existing
  // Work Order's own load() below resolves its saved StyleCardId instead, and opening this
  // screen normally (no styleCardId param) leaves the blank row exactly as before. Populates
  // row 0 the same way picking a Style via the lookup dialog would (onStyleSelected), plus the
  // header-level link Save persists — not a second selection code path.
  useEffect(() => {
    if (initialId || !initialStyleCardId) return;
    let cancelled = false;
    (async () => {
      try {
        const card: any = await plmApi.styleCards.get(initialStyleCardId);
        if (cancelled) return;
        setStyleRows((rs) => rs.map((r, i) => i === 0 ? {
          ...r, styleCardId: card.id, styleCode: card.styleNumber, styleName: card.title,
          routeCode: effectiveRouteCode(card),
        } : r));
        setStyleCardFull(card);
        setHeader((h) => ({ ...h, styleCardId: card.id }));
        setStyleCardMissing(false);
        // Brand-new Work Order — qtyRows is still its untouched initial blank row at this point,
        // so this always fires for the "+ Create Order" flow; the pristine check is still applied
        // (not skipped) so it stays inert if a race ever left real data in place first.
        const fallbackRows = await resolveQtyRowsForStyleCard(card);
        if (cancelled) return;
        setQtyRows((prev) => (isQtyRowsPristine(prev) ? (fallbackRows || prev) : prev));
        noteStyleColours(card, fallbackRows);
      } catch {
        if (cancelled) return;
        // Genuinely valid case, not a transient network failure: this tab's own styleCardId was
        // captured at "Create Order" time and persists in the workspace tab bar independently of
        // the Style Card record itself — if that Style Card was deleted afterward, reopening this
        // tab hits exactly this. The screen itself is still fully usable (blank Style Info row,
        // same as opening New Work Order directly) — pick a Style via the lookup, or Save without
        // one, same as any other Work Order. Surfaced as an inline banner (below), never a global
        // toast: this tab stays mounted (hidden, not unmounted) when another workspace tab is
        // active, and a toast has no concept of "which tab is visible" — that mismatch is exactly
        // what let this warning appear on top of the Style Cards screen before this fix.
        setStyleCardMissing(true);
        // Normalize the stale id out of THIS tab's own persisted href (not router.replace — a
        // BACKGROUND tab correcting itself must never steal focus or rewrite the live browser URL
        // out from under whatever tab the user is actually on) so it isn't retried, and re-warned,
        // on every future reload of this tab. The database itself never holds a dangling
        // MA_WorkOrder.StyleCardId (FK_MA_WorkOrder_StyleCard_DbOnly is ON DELETE SET NULL) — an
        // unsaved "New Work Order" tab's own URL is the only place this stale id can live.
        normalizeTabStyleCardParam(true);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialId, initialStyleCardId]);

  const set = (key: keyof typeof header, value: any) => setHeader((p) => ({ ...p, [key]: value }));
  // Pending automatic colour mappings are unsaved changes too (saved by Save — see save()).
  // Style rows too: a Style Card picked, changed or cleared on ANY row (and the row's own values) is unsaved.
  const styleRowsDirty = styleRowsKey(styleRows) !== savedStyleRowsKey;
  const isDirty = !readOnly && (JSON.stringify(header) !== JSON.stringify(lastSaved) || bomDirty || udfDirty || pendingAutoMappings.length > 0 || styleRowsDirty);
  // Save & Close: a failed (or refused) Save throws, so the tab bar keeps the tab — and its changes — open.
  useWorkspaceDirty(isDirty, async () => { if (!(await save())) throw new Error("The Work Order was not saved"); });
  useWorkspaceRecordLabel(woId ? header.workOrderNo || undefined : undefined);

  // ── Style selection ─────────────────────────────────────────────────────────────────────
  const openStyleLookup = (rowId: string) => { setLookupRowId(rowId); setStyleLookupOpen(true); };

  const onStyleSelected = async (row: StyleCardLookupRow) => {
    const card = row.raw;
    setStyleRows((rs) => rs.map((r) => r.id === lookupRowId ? {
      ...r, styleCardId: card.id, styleCode: card.styleNumber, styleName: card.title,
      routeCode: effectiveRouteCode(card), customerOrderNo: r.customerOrderNo,
    } : r));
    // First Style row drives BOM-transfer/Wash&Care/Gallery/Sizes for this Work Order. It's also
    // the one that now persists to the real MA_WorkOrder.StyleCardId column on Save (header-level
    // — one durable Style link per Work Order, matching how BOM-transfer/Wash&Care/Gallery already
    // only ever look at row 0).
    if (styleRows[0]?.id === lookupRowId || styleRows.length === 1) {
      try {
        const full: any = await plmApi.styleCards.get(card.id);
        // Switching to a genuinely different Style Card mid-session — this record's own
        // previously-saved sizes (savedSizes) belonged to the OLD Style, not this new one; clear
        // it (and any manual Size Group override) so selectedSizes' own derivation immediately
        // falls through to the new card's current sizes instead of keeping the old ones around.
        if (styleCardFull?.id !== full.id) {
          setSavedSizes([]);
          setManualSizeGroup(null);
        }
        setStyleCardFull(full);
        setHeader((h) => ({ ...h, styleCardId: card.id }));
        setStyleCardMissing(false); // user just resolved it by picking a live Style Card
        // Same pristine-only guard as the other two initialization points — only ever fills in
        // the still-blank default row; a Work Order already carrying real (even unsaved) Color/
        // Size entries is left completely untouched by switching Style Card.
        const fallbackRows = await resolveQtyRowsForStyleCard(full);
        setQtyRows((prev) => (isQtyRowsPristine(prev) ? (fallbackRows || prev) : prev));
        noteStyleColours(full, fallbackRows);
        // Deliberately NOT calling normalizeTabStyleCardParam here: patching tab.href re-keys
        // WorkspaceContentStack's Provider and remounts this whole component immediately, which
        // would discard the in-memory selection just made above before the user ever gets to Save
        // it. Save() already rewrites the tab's URL (via router.replace) once this is persisted;
        // leaving the styleCardMissing=1 sentinel in place until then is harmless — worst case, an
        // unsaved pick that's abandoned by closing the tab shows the banner again on reopen, which
        // is no different from any other unsaved edit being lost on close.
      } catch {
        toast.error("Failed to load Style Card");
      }
    }
  };

  // Explicit "refresh linked Style Card" — the same fresh-fetch load() already does on mount/
  // reopen/browser-reload, exposed as an on-demand action so a user who opens the linked Style
  // Card in its own workspace tab, edits it there, and switches back to this ALREADY-MOUNTED Work
  // Order tab (which does not itself re-run on tab-switch — this app's workspace context has no
  // "tab activated" signal to hook into, confirmed via workspace-tab-context.tsx, and adding one
  // would mean changing shared infrastructure every screen relies on, well beyond this fix's own
  // scope) can pull the latest Style Code/Name without closing/reopening the tab or reloading the
  // whole browser. Deliberately narrow: touches ONLY styleCardId/styleCode/styleName/routeCode on
  // row 0 + styleCardFull (the same fields load()'s own StyleCard-resolution block sets) — never
  // qtyRows/sizes/prices/customer-order/part-order/BOM or any other Work Order-specific data, so a
  // Style Card refresh can never clobber real Work Order entries (see this task's own "Style Card
  // is a source/reference, not a command to overwrite Work Order data" rule).
  // Saved Style Card Colorways with no C/S Details row yet → rows to append (zero quantities, named by the
  // Colorway). Only Colorways (never the Main Fabric BOM-colour fallback, never a Material Color); existing
  // rows are kept exactly; an untouched blank grid is left to the whole-grid fill. Used by the explicit
  // Refresh Style Card and by Save — never on load/view.
  const colorwayRowsFor = (card: any, rows: QtyRow[]): { rows: QtyRow[]; added: string[] } => {
    if (readOnly || !card || isQtyRowsPristine(rows)) return { rows, added: [] };
    const added = missingColorwayRows((qtyRowsFromColorways(card) ?? []).map((r) => r.color), rows.map((r) => r.color));
    return added.length ? { rows: [...rows, ...added.map((color) => ({ ...blankQtyRow(), color }))], added } : { rows, added };
  };
  const withMissingColorwayRows = async (rows: QtyRow[]) => {
    const styleCardId = styleRows[0]?.styleCardId || header.styleCardId;
    if (readOnly || !styleCardId || isQtyRowsPristine(rows)) return { rows, added: [] as string[] };
    const card: any = await plmApi.styleCards.get(styleCardId).catch(() => null); // read NOW, not a stale copy
    return colorwayRowsFor(card, rows);
  };
  const [refreshingStyle, setRefreshingStyle] = useState(false);
  const refreshLinkedStyleCard = async () => {
    const styleCardId = styleRows[0]?.styleCardId || header.styleCardId;
    if (!styleCardId) return;
    setRefreshingStyle(true);
    try {
      const card: any = await plmApi.styleCards.get(styleCardId);
      setStyleRows((rs) => rs.map((r, i) => i === 0 ? {
        ...r, styleCode: card.styleNumber || r.styleCode, styleName: card.title || r.styleName, routeCode: effectiveRouteCode(card) || r.routeCode,
      } : r));
      setStyleCardFull(card);
      // Production colours added to the Style Card since (Colorways, or a coloured Main Fabric BOM line)
      // fill the C/S Details grid — but ONLY while it is still the untouched blank row, the same rule as
      // every other fill point: rows, colours or quantities already entered here are never replaced.
      if (isQtyRowsPristine(qtyRows)) {
        const fillRows = await resolveQtyRowsForStyleCard(card);
        setQtyRows((prev) => (isQtyRowsPristine(prev) ? (fillRows || prev) : prev));
        noteStyleColours(card, fillRows);
      } else {
        // A grid with rows: only the Style Card Colorways it does not have yet are appended (unsaved —
        // written by Save; nothing else on the grid changes).
        const added = colorwayRowsFor(card, qtyRows).added;
        if (added.length) {
          setQtyRows((prev) => colorwayRowsFor(card, prev).rows);
          toast.info(`Production Color rows added from the Style Card Colorways: ${added.join(", ")} — enter their quantities, then Save.`);
        }
      }
      toast.success("Style Card data refreshed");
      // Style Card BOM lines this Work Order's own BOM does not have (e.g. an F2 added to the Style Card
      // later) — OFFERED for adding, never added without the user's confirmation.
      if (woId) {
        const offer = await findMissingStyleLines(woId, card.id);
        if (offer.length) setMissingLinesOffer({ styleNumber: String(card.styleNumber || ""), types: offer, chosen: new Set(offer.flatMap((t) => t.missing.map((_, i) => `${t.lineType}#${i}`))) });
      }
    } catch (e: any) {
      toast.error(e.message || "Failed to refresh Style Card");
    } finally {
      setRefreshingStyle(false);
    }
  };

  // ── Refresh Style Card → missing BOM lines (explicit, per line, confirmed) ───────────────────────
  // A BOM line's identity here is (material card, Variant-1, Material Color) — Fabric Code alone is not
  // unique (FABRIC-00003 is both F1 and F2), and a multi-colour row is one line per colour. Counted, so
  // two identical Style lines need two Work Order lines. Only types the Work Order OWNS lines of:
  // a never-initialized type already reads the Style Card BOM (read-only fallback) and an initialized-
  // but-emptied type was emptied on purpose — neither is touched. Existing lines are written back
  // exactly as they are (mappings, quantities, Work Order-only lines included); only the chosen
  // missing lines — the Style Card's current lines as Transfer writes them, unmapped — are appended.
  // The Style Card itself is never changed.
  type MissingLinesType = { lineType: string; missing: any[] };
  const [missingLinesOffer, setMissingLinesOffer] = useState<{ styleNumber: string; types: MissingLinesType[]; chosen: Set<string> } | null>(null);
  const [addingMissing, setAddingMissing] = useState(false);
  // (lib/plm/production-colour-mapping.ts — the same functions the tests exercise.)
  const styleLineKey = styleLineIdentity;
  const missingFrom = missingStyleLines;
  const findMissingStyleLines = async (workOrderId: number, styleCardId: string): Promise<MissingLinesType[]> => {
    const out: MissingLinesType[] = [];
    for (const lineType of ["fabric", "trim", "ornament", "process"]) {
      const latest = await latestTypeLines(workOrderId, lineType).catch(() => null);
      if (!latest?.ok || !latest.lines.length) continue;
      const preview: any = await legacyErpApi.workOrders.previewBomTransferFromStyleCard(workOrderId, styleCardId, lineType as any).catch(() => null);
      const styleLines = preview?.lines?.[lineType];
      if (!Array.isArray(styleLines)) continue;
      const missing = missingFrom(lineType, latest.lines, styleLines);
      if (missing.length) out.push({ lineType, missing });
    }
    return out;
  };
  const missingLineLabel = (lineType: string, l: any) =>
    [lineType, String(l?.variant1 || "").trim() || `Item #${l?.inventoryId ?? "?"}`, l?.colorCardId ? colourLabel(l.colorCardId) : "no colour"].join(" · ");
  const addMissingStyleLines = async () => {
    const offer = missingLinesOffer;
    const styleCardId = styleRows[0]?.styleCardId || header.styleCardId;
    if (!offer || !woId || !styleCardId) return;
    if (bomDirty) {
      toast.error("The BOM tab has unsaved changes. Save the Work Order first, then add the missing lines — nothing was changed.");
      return;
    }
    setAddingMissing(true);
    try {
      let added = 0;
      let mapped = 0;
      for (const t of offer.types) {
        const wanted = t.missing.filter((_, i) => offer.chosen.has(`${t.lineType}#${i}`));
        if (!wanted.length) continue;
        // Re-read both sides now and re-derive what is still missing — a line added meanwhile is not added twice.
        const latest = await latestTypeLines(woId, t.lineType);
        if (!latest.ok || !latest.lines.length) continue;
        const preview: any = await legacyErpApi.workOrders.previewBomTransferFromStyleCard(woId, styleCardId, t.lineType as any);
        const stillMissing = missingFrom(t.lineType, latest.lines, Array.isArray(preview?.lines?.[t.lineType]) ? preview.lines[t.lineType] : []);
        const want = new Map<string, number>();
        for (const l of wanted) want.set(styleLineKey(t.lineType, l), (want.get(styleLineKey(t.lineType, l)) ?? 0) + 1);
        const toAdd = stillMissing.filter((l) => {
          const k = styleLineKey(t.lineType, l);
          const n = want.get(k) ?? 0;
          if (n > 0) { want.set(k, n - 1); return true; }
          return false;
        });
        if (!toAdd.length) continue;
        let lines = [...latest.lines, ...toAdd];
        // Unmapped eligible colours are mapped in the SAME write by the automatic rule (one Production Color
        // takes every colour; 2+ by position) — exactly what the Work Order's Save does. Explicit mappings stay.
        if (MATCHING_COLOUR_LINE_TYPES.includes(t.lineType) && productionColorsNow.length) {
          const proposals = positionalColourProposals(lines, t.lineType, productionColorsNow, colourNameOf);
          if (proposals.length) { lines = applyMatchingColourProposals(lines, proposals); mapped += proposals.length; }
        }
        await legacyErpApi.workOrders.upsertBom(woId, t.lineType as any, lines);
        added += toAdd.length;
      }
      await loadBomMaterialGroups(woId);
      refreshBomTab();
      if (added) toast.success(`${added} BOM line${added === 1 ? "" : "s"} added from the Style Card${mapped ? ` and mapped to ${productionColorsNow.length === 1 ? productionColorsNow[0] : "their Production Colors"}` : ""} — existing lines unchanged`);
      else toast.info("Nothing was added — those lines are already on this Work Order's BOM.");
      setMissingLinesOffer(null);
    } catch (e: any) {
      toast.error(e.message || "Failed to add the missing BOM lines");
    } finally {
      setAddingMissing(false);
    }
  };

  // ── Select Size (right-click) — Size Group / Size Set master (MA_SizeSet/MA_SizeSetItem), the
  // same existing master + SelectSizesDialog StyleCard's own Sizes UI already uses (generalized
  // with an onApply callback so this writes to Work Order's own in-memory sizes, never to
  // StyleCard.sizes). Single-select by construction — SelectSizesDialog applies exactly one
  // group per click, always a full replace of whatever was previously loaded, never a merge of
  // two groups. No restriction from Style was found to honor (StyleCard.masterSize is plain free
  // text, not a Size Group relationship — confirmed by inspection), so every existing, active
  // Size Group is offered, per "use the existing Size Group master according to current ERP rules".
  const [sizeGroupDialogOpen, setSizeGroupDialogOpen] = useState(false);
  const applySizeGroup = (codes: string[], group: SizeGroup): boolean => {
    const hasQtyData = qtyRows.some((r) => Object.values(r.sizes).some((v) => num(v) > 0));
    if (hasQtyData) {
      if (!window.confirm(`Replace the current size selection with "${group.name.trim()}"? Existing Manufacturing Quantities for sizes not in this group will be lost.`)) {
        return false; // Cancel = keep current group and quantities
      }
    }
    setManualSizeGroup({ codes: cleanSizes(codes), label: group.name.trim() });
    return true;
  };

  // ── Save / Copy Order — shared builders ─────────────────────────────────────────────────
  // Extracted so "Copy Order" (right-click) can reuse the exact same field mapping save() uses,
  // instead of a second hand-maintained copy of it drifting out of sync over time.
  const buildHeaderDto = (): Record<string, any> => ({
    workOrderDate: header.workOrderDate, currentAccountId: header.currentAccountId ? Number(header.currentAccountId) : undefined,
    uD_Brands: header.uD_Brands, deliveryDate: header.deliveryDate || undefined, agreedDeliveryDate: header.agreedDeliveryDate || undefined,
    planDate: header.planDate || undefined, shipmentDate: header.shipmentDate || undefined,
    quantity: totalQuantity || header.quantity, isClosed: header.isClosed, isSample: header.isSample,
    uD_SampleRevision: header.uD_SampleRevision, uD_reasonOfRevision: header.uD_reasonOfRevision, explanation: header.explanation,
    // Detail tab
    specialCode: header.specialCode || undefined, customerOrderNo: header.customerOrderNo || undefined,
    quantity2: round(header.quantity2, "quantity"), cmtPrice: round(header.cmtPrice, "unit-price"),
    cmtForexId: header.cmtForexId ? Number(header.cmtForexId) : undefined,
    warehouseId: header.warehouseId ? Number(header.warehouseId) : undefined,
    factoryId: header.factoryId ? Number(header.factoryId) : undefined,
    countryId: header.countryId ? Number(header.countryId) : undefined,
    employeeId: header.employeeId ? Number(header.employeeId) : undefined,
    status: header.status, seasonCode: header.seasonCode || undefined,
    productionColorCumulativeType: header.productionColorCumulativeType, rowColor: header.rowColor,
    productionCertificates: header.productionCertificates || undefined,
    certificationId: header.certificationId ? Number(header.certificationId) : undefined,
    initialCostId: header.initialCostId ? Number(header.initialCostId) : undefined,
    // null clears the link (the field's clear); the server checks it is the company's own sheet.
    costingSheetId: header.costingSheetId || null,
    projectId: header.projectId ? Number(header.projectId) : undefined,
    brokerId: header.brokerId ? Number(header.brokerId) : undefined,
    comissionPercent: round(header.comissionPercent, "recipe-percent"), generalExpensePercent: round(header.generalExpensePercent, "recipe-percent"),
    discountAmount: round(header.discountAmount, "amount"), discountType: header.discountType,
    isItemDiscount: header.isItemDiscount, typeOfShipment: header.typeOfShipment,
    handoverDate: header.handoverDate || undefined, cuttingApprovedDate: header.cuttingApprovedDate || undefined,
    styleCardId: header.styleCardId || undefined,
  });
  const buildStyleRowsDto = () => styleRows.map((r) => ({
    // The row's own selected Style Card (each row its own; row 1's also goes on the header).
    styleCardId: r.styleCardId || undefined,
    explanation: r.explanation || r.styleName, specialCode: r.specialCode || r.styleCode,
    customerOrderNo: r.customerOrderNo, partOrderNo: r.partOrderNo,
    forexUnitPrice: round(r.forexUnitPrice, "forex-unit-price"), unitPrice: round(r.unitPrice, "unit-price"),
    packageQuantity: r.packageQuantity, shipmentDate: r.shipmentDate || undefined,
  }));
  const buildVariantRows = (rows: QtyRow[] = qtyRows) => rows.flatMap((r) => selectedSizes.map((size) => ({
    explanation: `${r.color}${COLOR_SIZE_SEP}${size}`,
    quantity: round(r.sizes[size] ?? 0, "variant-quantity"),
    unitPrice: round(r.price, "unit-price"),
    additionalQuantity: round(r.surplus, "variant-quantity"),
    barcode: r.lot || "",
  })));
  // ── Save ─────────────────────────────────────────────────────────────────────────────────
  // Also persists the BOM grid's unsaved changes (incl. a Transfer from Style Card) through
  // BomTab's own save() — the same upsertBom path as the BOM toolbar's Save button, not a second
  // mechanism. BomTab (the reused Sample BOM component, mounted below in "workOrder" mode) keeps
  // that Save button too, exactly like it does for Style Card/Sample Card.
  // Work Order Save → automatic colour mapping, per Fabric/Trim type, on what is on the server NOW:
  //  - the Work Order owns the type: its unmapped eligible colours get the rule's mapping (explicit
  //    mappings are never touched; an initialized-but-emptied type has no lines and stays empty);
  //  - the type was never initialized (re-checked now): its own BOM is created from the Style Card's
  //    CURRENT lines — the exact lines Transfer from Style Card writes (previewBomTransferFromStyleCard) —
  //    with the mapping applied, in ONE write; only when those lines have Material Colors to map (a type
  //    with no colours is left reading the Style Card, untouched). The Style Card itself is never changed.
  //  - ONE → 2+ Production Colors (`remapFrom`, decided from the rows saved BEFORE this Save): the lines
  //    the one-row rule mapped to that single colour are re-assigned by position (remapFromSingleRow).
  // Each variant's colour order is the Work Order's own line order (a created type: the Style Card's).
  // Runs after the Work Order itself is saved, so a failure here never loses that save — it is reported
  // and the cells stay pending. Returns the "F2 · TOTAL ECLIPSE → DARK DENIM" labels and created types.
  const applyMatchingColoursOnSave = async (workOrderId: number, productionColors: string[], remapFromSaved: string | null): Promise<{ mapped: string[]; created: string[] }> => {
    const done = { mapped: [] as string[], created: [] as string[] };
    if (readOnly || !productionColors.length) return done;
    const styleCardId = styleRows[0]?.styleCardId;
    for (const lineType of MATCHING_COLOUR_LINE_TYPES) {
      try {
        const latest = await latestTypeLines(workOrderId, lineType);
        if (!latest.ok && (latest.reason !== "uninitialized" || !styleCardId)) {
          if (latest.reason !== "uninitialized" && pendingAutoMappings.some((t) => t.lineType === lineType)) toast.error(`Work order saved, but the ${lineType} colours could not be mapped: the BOM could not be read. They are still shown as pending.`);
          continue;
        }
        const creating = !latest.ok;
        let base: any[];
        if (creating) {
          // The Style Card's CURRENT lines, exactly as Transfer from Style Card writes them.
          const r: any = await legacyErpApi.workOrders.previewBomTransferFromStyleCard(workOrderId, styleCardId, lineType as any);
          if (!Array.isArray(r?.lines?.[lineType])) throw new Error("the linked Style Card's BOM could not be read");
          base = r.lines[lineType];
        } else {
          base = remapFromSingleRow(latest.lines, lineType, productionColors, remapFromSaved);
        }
        // An empty / whitespace Material Color is no colour (never proposed as a mapping).
        const proposals = positionalColourProposals(creating ? withRealColours(base) : base, lineType, productionColors, colourNameOf);
        if (!proposals.length) continue;
        await legacyErpApi.workOrders.upsertBom(workOrderId, lineType as any, applyMatchingColourProposals(base, proposals));
        if (creating) done.created.push(`${lineType[0].toUpperCase()}${lineType.slice(1)} BOM created from the Style Card (${base.length} line${base.length === 1 ? "" : "s"})`);
        for (const p of proposals) {
          const l = base[p.index];
          const label = `${String(l?.variant1 || "").trim() || `Item #${l?.inventoryId ?? "?"}`} · ${colourLabel(p.colorCardId)} → ${p.productionColor}`;
          if (!done.mapped.includes(label)) done.mapped.push(label);
        }
      } catch (e: any) {
        toast.error(`Work order saved, but the matching ${lineType} colours could not be mapped: ${e.message || "error"}. They are still shown as pending.`);
      }
    }
    return done;
  };

  // A Style Card selected on Style row 2+ is stored on that row (MA_WorkOrderItem.StyleCardId) — a
  // column added by a STAGED migration. Checked BEFORE anything is written, so a Save never half-
  // completes (header saved, Style rows refused) and a selected link is never silently dropped.
  const styleRowLinksStorable = async (): Promise<boolean> => {
    const later = styleRows.findIndex((r, i) => i > 0 && !!r.styleCardId);
    if (later < 0) return true;
    const status: any = await legacyErpApi.workOrders.styleRowLinks().catch(() => null);
    if (status?.supported) return true;
    toast.error(status
      ? `Style row ${later + 1} (${styleRows[later].styleCode || "selected Style Card"}) can't be linked yet: the database update "20261127000000_work_order_item_style_card" has not been applied. Only the first Style row's Style Card can be saved until then — nothing was saved.`
      : "Could not check whether Style rows can be linked — nothing was saved. Try again.");
    return false;
  };

  /** true once everything is saved; false when refused or failed (the changes stay unsaved). */
  const save = async (): Promise<boolean> => {
    // Required Customized Fields are checked before anything is written.
    if (udfRef.current && !udfRef.current.validate()) { setOuterTab("Customized Fields"); return false; }
    if (!(await styleRowLinksStorable())) return false;
    setSaving(true);
    try {
      const dto = buildHeaderDto();
      let id = woId;
      let justCreated = false;
      if (id) {
        await legacyErpApi.workOrders.update(id, dto);
      } else {
        if (header.workOrderNo) dto.workOrderNo = header.workOrderNo;
        const created: any = await legacyErpApi.workOrders.create(dto);
        id = created.id;
        justCreated = true;
        setWoId(id);
        replaceWorkspaceUrl(router, `/legacy-erp/work-orders?id=${id}&mode=edit`);
      }

      // Production Colors as saved BEFORE this Save (read now) — decides the ONE → 2+ re-map below.
      const savedBefore: any[] = primaryItemId && !justCreated ? await legacyErpApi.workOrders.listItemVariants(primaryItemId).catch(() => null) : [];
      const savedColours = Array.isArray(savedBefore)
        ? [...new Set(savedBefore.map((v: any) => String(v.explanation ?? "").split(COLOR_SIZE_SEP)[0].trim()).filter(Boolean))]
        : savedProductionColors;
      // Saved Style Card Colorways this Work Order has no C/S Details row for yet (e.g. a Colorway added to
      // the Style Card after the Work Order was saved): appended, zero quantities, read from the Style Card
      // NOW — existing rows, their quantities and values are untouched; never on an untouched blank grid
      // (that one is filled from the Style Card as a whole on load).
      const rowsToSave = await withMissingColorwayRows(qtyRows);
      if (rowsToSave.added.length) setQtyRows(rowsToSave.rows);
      const productionColors = rowsToSave.rows.map((r) => r.color.trim()).filter(Boolean);
      const distinctNow = new Set(productionColors.map((c) => c.toLowerCase()));
      const remapFromSaved = savedColours.length === 1 && distinctNow.size >= 2 && distinctNow.has(savedColours[0].toLowerCase()) ? savedColours[0] : null;

      const savedItems: any = await legacyErpApi.workOrders.upsertItems(id!, buildStyleRowsDto());
      const primId = Array.isArray(savedItems) ? savedItems[0]?.id : undefined;
      setPrimaryItemId(primId);
      if (primId) await legacyErpApi.workOrders.upsertItemVariants(primId, buildVariantRows(rowsToSave.rows));
      if (bomDirty && bomSaveRef.current) {
        if (!(await bomSaveRef.current())) throw new Error("The BOM could not be saved");
        setBomTransfer(null);
        setBomDirty(false);
      }
      // A refused value is reported by the panel itself and stays on screen, unsaved.
      await udfRef.current?.save(String(id));

      // Automatic colour mapping, saved with the Work Order (see pendingAutoMappings).
      const { mapped, created } = await applyMatchingColoursOnSave(id!, productionColors, remapFromSaved);
      if (mapped.length) refreshBomTab(); // the BOM tab saved (and re-read) BEFORE these mappings were written

      const rowsNote = rowsToSave.added.length ? ` · Production Color rows added from the Style Card Colorways: ${rowsToSave.added.join(", ")}` : "";
      toast.success(`Work order saved${rowsNote}${mapped.length ? ` · ${created.length ? `${created.join(", ")} · ` : ""}colours mapped: ${mapped.join(", ")}` : ""}`);
      setLastSaved(header);
      setStyleCardMissing(false); // saved (with or without a Style Card) — nothing left to warn about
      await load(id!);
      // Keep the workspace tab bar's own persisted href in sync with the CREATE->EDIT route
      // change above — otherwise a reload rehydrates the tab's OLD "?mode=create&styleCardId=X"
      // href (the exact root cause of the duplicate-Work-Order-on-reload bug) instead of this now-
      // real, numbered record. Deferred until after load(id!) so this tab's own remount (syncTabHref
      // patches href, which re-keys this component) only ever happens once every DB write and the
      // fresh reload above have already completed — nothing pending is lost.
      if (justCreated) syncTabHref(`/legacy-erp/work-orders?id=${id}&mode=edit`);
      return true;
    } catch (e: any) {
      toast.error(e.message || "Failed to save work order");
      return false;
    } finally {
      setSaving(false);
    }
  };

  // ── Copy Order (right-click) — a NEW Work Order, never touching the original. Reuses the
  // exact same create/upsertItems/upsertItemVariants calls save() already uses; the new
  // WorkOrderNo comes from the same auto-numbering nextWorkOrderNo() create() already falls back
  // to (workOrderNo is deliberately never copied), and every child row is a fresh INSERT under
  // the new header's own RecId, never the original's — no primary key is ever copied. BOM is
  // copied by reading the ORIGINAL's already-persisted MA_RecipeItem rows fresh (BomTab owns its
  // own unsaved edits, not exposed to this page) and re-inserting them under the new id — the raw
  // rows' own id/recipeId fields are simply ignored by upsertBom (it only reads known column
  // keys), so this can never carry over the original's primary keys.
  const [copying, setCopying] = useState(false);
  const copyOrder = async () => {
    if (!woId) return;
    if (!(await styleRowLinksStorable())) return;
    setCopying(true);
    try {
      const created: any = await legacyErpApi.workOrders.create(buildHeaderDto());
      const newId = created.id;
      const savedItems: any = await legacyErpApi.workOrders.upsertItems(newId, buildStyleRowsDto());
      const newPrimId = Array.isArray(savedItems) ? savedItems[0]?.id : undefined;
      if (newPrimId) await legacyErpApi.workOrders.upsertItemVariants(newPrimId, buildVariantRows());
      for (const lt of BOM_SUB_TABS) {
        const existingLines = await legacyErpApi.workOrders.listBom(woId, lt).catch(() => []);
        if (Array.isArray(existingLines) && existingLines.length) await legacyErpApi.workOrders.upsertBom(newId, lt, existingLines);
      }
      toast.success(`Copied to new Work Order ${created.workOrderNo}`);
      const newHref = `/legacy-erp/work-orders?id=${newId}&mode=edit`;
      router.push(newHref);
      // Same stale-href class of bug save() already had: without this, the tab bar keeps
      // persisting the SOURCE record's href (WorkspaceContentStack's URL-sync effect no-ops for
      // an already-open+active tab), so the screen stays frozen on the source's own data — not
      // just after a reload, but immediately, since this component never otherwise re-fetches by
      // the new id. Patching the href here triggers exactly that: a remount whose own "load by
      // initialId" effect picks up newId fresh, which is also how the copy's data actually ends up
      // on screen at all (copyOrder never called load(newId) directly — it didn't need to, the
      // remount's existing effect already does it). All writes above are already complete, so
      // nothing pending is lost.
      syncTabHref(newHref);
    } catch (e: any) {
      toast.error(e.message || "Failed to copy work order");
    } finally {
      setCopying(false);
    }
  };

  // ── Edit (view -> edit, same screen) ────────────────────────────────────────────────────
  const switchToEdit = () => {
    setReadOnly(false);
    if (woId) {
      const href = `/legacy-erp/work-orders?id=${woId}&mode=edit`;
      replaceWorkspaceUrl(router, href);
      // Same reasoning as save()/copyOrder(): without this, the tab bar keeps persisting the old
      // "?mode=view" href, so a reload silently reverts back to read-only (confirmed in a real
      // browser — Save button was disabled again after reload, despite the URL still showing
      // mode=edit). Safe to remount here: view mode has nothing unsaved to lose, and the fresh
      // mount's own initialMode read from this same new href already starts it in edit mode.
      syncTabHref(href);
    }
  };

  // ── Edit Code — WorkOrderNo, using the uniqueness check work-order.service.ts's update()
  // now also runs (assertWorkOrderNoAvailable, the same helper create() already used — not a new
  // validation mechanism, just newly wired into update() too).
  const [editCodeOpen, setEditCodeOpen] = useState(false);
  const [editCodeValue, setEditCodeValue] = useState("");
  const [editCodeSaving, setEditCodeSaving] = useState(false);
  const openEditCode = () => { setEditCodeValue(header.workOrderNo); setEditCodeOpen(true); };
  const submitEditCode = async () => {
    if (!woId) return;
    const next = editCodeValue.trim();
    if (!next || next === header.workOrderNo) return setEditCodeOpen(false);
    setEditCodeSaving(true);
    try {
      await legacyErpApi.workOrders.update(woId, { workOrderNo: next });
      toast.success("Order No updated");
      setEditCodeOpen(false);
      await load(woId);
    } catch (e: any) {
      toast.error(e.message || "Failed to update Order No"); // surfaces the existing 409 uniqueness conflict as-is
    } finally {
      setEditCodeSaving(false);
    }
  };

  // ── Requirements (Fabric/Yarn/Trim) — one config array + one navigate() call, not three
  // near-identical handlers. Reuses the EXISTING fabric-yarn-requirements screen end to end (same
  // route, same ?type= tab it already supports, same MA_Requirement/BOM/Yarn-Recipe architecture
  // documented in its own header comment) — the only thing added is `&id=${woId}` so that screen's
  // own already-existing `initialId` auto-load (searchParams.get("id") -> loadWorkOrder) fires
  // immediately, with no new API/table. navigateOrOpenTab (not a raw router.push) is what keeps
  // the destination tab's own persisted href correctly in sync from the moment it's first opened —
  // the same mechanism this screen's own Save/Copy/Edit fixes already rely on, so this can't
  // reintroduce that class of stale-href bug.
  const REQUIREMENT_TYPES: { type: "fabric" | "yarn" | "trim" | "ornament"; label: string }[] = [
    { type: "fabric", label: "Fabric Requirements" },
    { type: "yarn", label: "Yarn Requirements" },
    { type: "trim", label: "Trim Requirements" },
    { type: "ornament", label: "Ornament Requirements" },
  ];
  const openRequirements = (type: "fabric" | "yarn" | "trim" | "ornament", label: string) => {
    if (!woId) return;
    navigateOrOpenTab(router, `/legacy-erp/fabric-yarn-requirements?type=${type}&id=${woId}`, { title: label });
  };

  // Opens the Cutting Card for one Production Color row — requires the Work Order to already be
  // saved (a real woId), same gate openRequirements uses above. The row's own Color text IS the
  // Production Color identity everywhere else on this screen (Requirements' own Variant2 match,
  // BOM material-color mapping), so it's reused as-is here too — never a second color concept.
  const openCuttingCard = (row: QtyRow) => {
    if (!woId || !row.color.trim()) return;
    navigateOrOpenTab(router, `/legacy-erp/cutting-card/entry?id=${woId}&color=${encodeURIComponent(row.color.trim())}`, { title: `Cutting — ${row.color.trim()}` });
  };

  // ── Right-click menu — RowContextMenu/RowActionsMenu, the SAME existing ERP context-menu
  // primitive every other Legacy ERP screen already uses (purchase-orders/page.tsx, the Sizes
  // panel above, etc.) — not a new menu system. Each entry calls the exact handler this screen
  // already has; disabled reflects genuine data-state, not a placeholder.
  const [orderHistoryOpen, setOrderHistoryOpen] = useState(false);
  const workOrderActions: RowAction[] = [
    { key: "save", label: "Save", icon: Save, onSelect: save, disabled: readOnly || saving },
    { key: "edit", label: "Edit", icon: Pencil, onSelect: switchToEdit, disabled: !readOnly },
    { key: "copy-order", label: "Copy Order", icon: Copy, onSelect: copyOrder, disabled: !woId || copying, separatorBefore: true },
    { key: "edit-code", label: "Edit Code", icon: Hash, onSelect: openEditCode, disabled: !woId || readOnly },
    { key: "select-size", label: "Select Size", icon: Ruler, onSelect: () => setSizeGroupDialogOpen(true), disabled: readOnly || !styleRows[0]?.styleCardId, separatorBefore: true },
    {
      key: "requirements", label: "Requirements", icon: Boxes, onSelect: () => {}, disabled: !woId, separatorBefore: true,
      subActions: REQUIREMENT_TYPES.map((r) => ({
        key: `requirements-${r.type}`, label: r.label, icon: FileText, disabled: !woId,
        onSelect: () => openRequirements(r.type, r.label),
      })),
    },
    // Order Summary: the read-only Order Summary report for THIS saved Work Order — the same shared
    // opener as the Work Orders list's right-click (components/legacy-erp/work-order-summary.ts).
    {
      key: "order-summary", label: "Order Summary", icon: FileBarChart, disabled: !woId, separatorBefore: true,
      onSelect: () => { if (woId) void openWorkOrderSummary(router, { id: woId, workOrderNo: header.workOrderNo }); },
    },
    // Order History: every saved receipt / order line of THIS saved Work Order, in the Order History
    // window (components/legacy-erp/work-order-history-dialog.tsx). Read only.
    {
      key: "order-history", label: "Order History", icon: HistoryIcon, disabled: !woId,
      onSelect: () => { if (woId) setOrderHistoryOpen(true); },
    },
    // Print → Order Form: the Order Form report (Legacy ERP → Manage Reports) for this saved Work Order.
    {
      key: "print", label: "Print", icon: Printer, onSelect: () => {}, disabled: !woId,
      subActions: [{
        key: "print-order-form", label: "Order Form", icon: FileText, disabled: !woId,
        onSelect: () => { if (woId) void openWorkOrderOrderForm(router, { id: woId, workOrderNo: header.workOrderNo }); },
      }, ...materialRequirementActions(router, woId ? [{ id: woId, workOrderNo: header.workOrderNo }] : [], !woId)],
    },
  ];

  // Transfer buttons live in BomTab's own toolbar (via its toolbarExtra slot) — after a
  // successful transfer, bumping bomReloadTick remounts BomTab so its internal load() re-fetches
  // the freshly-written MA_RecipeItem rows (BomTab has no exposed imperative reload API, and
  // adding one would mean touching its internals just for this — a key-based remount reuses what
  // already exists).
  const [transferring, setTransferring] = useState(false);
  // Transfer is an UNSAVED edit: the read-only transfer API returns the Style Card BOM mapped to
  // this Work Order's BOM line shape, BomTab loads it into its grid (in memory), and nothing is
  // written until this screen's Save — which persists the BOM through BomTab's own save()
  // (registered below). Closing without Save leaves the saved BOM untouched.
  // One of STYLE_CARD_TRANSFER_OPTIONS: "Recipe All Detail" transfers every line type; the others
  // only their own type (only those rows are replaced in the grid).
  const transferFromStyleCard = async (option: (typeof STYLE_CARD_TRANSFER_OPTIONS)[number]) => {
    const styleCardId = styleRows[0]?.styleCardId;
    if (!styleCardId) return toast.error("Select a Style first");
    if (!woId) return toast.error("Save the work order first, then Transfer from Style Card");
    setTransferring(true);
    try {
      const preview: any = await legacyErpApi.workOrders.previewBomTransferFromStyleCard(woId, styleCardId, option.lineType);
      setBomTransfer({ token: Date.now(), linesByType: preview?.lines ?? {} });
      toast.success(`${option.label.replace(/^Transfer /, "")} transferred from Style Card — Save the Work Order to keep it`);
    } catch (e: any) {
      toast.error(e.message || "Transfer failed");
    } finally {
      setTransferring(false);
    }
  };

  const addNote = async (tab: "work-order-explanation" | "work-order-activities" | "work-order-expenses", setRows: (fn: (rs: NoteRow[]) => NoteRow[]) => void, dto: Record<string, any>) => {
    if (!woId) return toast.error("Save the work order first");
    try {
      const row: any = await legacyErpApi.workOrders.createTabRow(woId, tab, dto);
      setRows((rs) => [...rs, row]);
    } catch (e: any) { toast.error(e.message || "Failed to add row"); }
  };
  const removeNote = async (tab: "work-order-explanation" | "work-order-activities" | "work-order-expenses", setRows: (fn: (rs: NoteRow[]) => NoteRow[]) => void, id: number) => {
    if (!woId) return;
    try { await legacyErpApi.workOrders.removeTabRow(woId, tab, id); setRows((rs) => rs.filter((r) => r.id !== id)); }
    catch (e: any) { toast.error(e.message || "Failed to remove row"); }
  };

  const titleText = woId ? `Work Order ${header.workOrderNo}` : "New Work Order";
  const th = "border-r border-border/70 bg-slate-700 dark:bg-slate-800 px-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-white h-6 whitespace-nowrap";
  const td = "border-r border-b border-border/50 p-0";
  const cellInput = "h-6 w-full bg-transparent px-1.5 text-[11.5px] outline-none focus:bg-accent/50 focus:rounded-sm disabled:cursor-not-allowed";
  const detailInput = "h-7 w-full rounded border bg-background px-1.5 text-xs outline-none disabled:opacity-60";

  if (loading) return <p className="p-8 text-center text-sm text-muted-foreground">Loading...</p>;

  return (
    <div className="mx-auto max-w-[1900px] space-y-3 p-4">
      {/* Right-click anywhere on the Work Order — Save/Edit/Copy Order/Edit Code/Select Size/Print —
          same RowContextMenu/RowActionsMenu primitive purchase-orders/page.tsx's own universal
          action menu already uses, not a new context-menu system. */}
      <RowContextMenu actions={workOrderActions}>
        <div className="space-y-3">
          <div className="flex items-center gap-3 rounded-md border bg-muted/20 px-3 py-2">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 ring-1 ring-primary/10">
              <ClipboardList className="h-4 w-4 text-primary" />
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-[15px] font-semibold leading-tight">{titleText}</h1>
              <p className="text-[11px] text-muted-foreground">Manufacturing Work Order</p>
            </div>
            {/* The linked Style Card's first picture (the same image its Picture Gallery shows). */}
            <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded border border-dashed bg-background text-muted-foreground">
              <StoredImage url={firstImageAttachment(styleCardFull?.attachments)?.url} alt={styleCardFull?.title || "Style"} className="h-full w-full object-cover" placeholder={<ImageIcon className="h-4 w-4" />} />
            </div>
            <ListButton href={"/legacy-erp/work-orders-list"} className="h-7 text-xs" />
            <Button size="sm" className="h-7 text-xs" onClick={save} disabled={saving || readOnly}>
              <Save className="h-3.5 w-3.5 mr-1" />{saving ? "Saving..." : "Save"}
            </Button>
            <RowActionsMenu actions={workOrderActions} />
          </div>

          {styleCardMissing && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>Style Card no longer available</AlertTitle>
              <AlertDescription>The Style Card linked to this Work Order no longer exists. Pick a different Style below, or continue and Save without one.</AlertDescription>
              <div className="col-start-2 mt-1">
                {/* Only clears local state, never the tab's own href — patching href re-keys this
                    component's Provider and remounts it immediately, which would silently discard
                    any other unsaved edits (quantity, dates, customer, ...) made in the meantime. */}
                <Button size="sm" variant="outline" className="h-6 text-xs" onClick={() => setStyleCardMissing(false)}>Dismiss</Button>
              </div>
            </Alert>
          )}

          <Tabs value={outerTab} onValueChange={setOuterTab}>
        <TabsList className="h-8 flex-wrap">{OUTER_TABS.map((t) => <TabsTrigger key={t} value={t} className="h-7 text-xs">{t}</TabsTrigger>)}</TabsList>

        <TabsContent value="General" className="pt-2 space-y-2">
          <fieldset disabled={readOnly} className="contents">
            {/* General header — dense inline grid */}
            <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-md border p-2 sm:grid-cols-4 lg:grid-cols-6 [&_label]:text-[10.5px] [&_input]:h-7 [&_input]:text-xs">
              <FieldText label="Order No" value={woId ? header.workOrderNo : "(auto on Save)"} onChange={() => {}} disabled />
              <FieldText label="Date" type="date" value={header.workOrderDate} onChange={(v) => set("workOrderDate", v)} />
              <FieldCheck label="Closed" checked={header.isClosed} onChange={(v) => set("isClosed", v)} />
              <FieldCheck label="Sample" checked={header.isSample} onChange={(v) => set("isSample", v)} />
              <div className="col-span-2">
                <MasterAutocompleteField
                  label="Customer" masterKey="currentAccount" displayValue={header.currentAccountLabel ?? ""}
                  fetchOptions={(term) => legacyErpApi.accounts.list(term) as Promise<any[]>}
                  lookupPath={CURRENT_ACCOUNTS_LIST_PATH}
                  onSelect={(o) => setHeader((p) => ({ ...p, currentAccountId: String(o.id), currentAccountLabel: `${o.code} — ${o.name}` }))}
                  onClear={() => setHeader((p) => ({ ...p, currentAccountId: "", currentAccountLabel: "" }))}
                />
              </div>
              <FieldText label="Brand" value={header.uD_Brands} onChange={(v) => set("uD_Brands", v)} />
              <FieldText label="Delivery" type="date" value={header.deliveryDate} onChange={(v) => set("deliveryDate", v)} />
              <FieldText label="A. Delivery" type="date" value={header.agreedDeliveryDate} onChange={(v) => set("agreedDeliveryDate", v)} />
              <FieldText label="Planned" type="date" value={header.planDate} onChange={(v) => set("planDate", v)} />
              <FieldText label="Shipment" type="date" value={header.shipmentDate} onChange={(v) => set("shipmentDate", v)} />
              <FieldText label="Quantity" type="number" value={totalQuantity || header.quantity} onChange={() => {}} disabled />
              <FieldText label="Revision #" type="number" value={header.uD_SampleRevision} onChange={(v) => set("uD_SampleRevision", parseFloat(v) || 0)} />
              <div className="col-span-2 sm:col-span-2 lg:col-span-3">
                <FieldText label="Reason of Revision" value={header.uD_reasonOfRevision} onChange={(v) => set("uD_reasonOfRevision", v)} />
              </div>
            </div>

            {/* Style Info grid */}
            <div className="rounded-md border overflow-x-auto">
              <table className="w-full min-w-[1500px] table-fixed border-collapse text-[11.5px]">
                <thead><tr className="bg-slate-700 hover:bg-slate-700 dark:bg-slate-800 dark:hover:bg-slate-800 [&>th]:text-white">
                  <th className={th} style={{ width: 120 }}>Style Code</th>
                  <th className={th} style={{ width: 200 }}>Style Name</th>
                  <th className={th} style={{ width: 220 }}>Explanation</th>
                  <th className={th} style={{ width: 110 }}>Special Code</th>
                  <th className={th} style={{ width: 100 }}>Route Code</th>
                  <th className={th} style={{ width: 140 }}>Customer Order No</th>
                  <th className={th} style={{ width: 120 }}>Part Order No</th>
                  <th className={`${th} text-right`} style={{ width: 100 }}>Forex Price</th>
                  <th className={`${th} text-right`} style={{ width: 100 }}>Price</th>
                  <th className={`${th} text-right`} style={{ width: 100 }}>Package (Lot)</th>
                  <th className={`${th} text-right`} style={{ width: 100 }}>Total Quantity</th>
                  <th className={th} style={{ width: 120 }}>Ship Date</th>
                  <th className={th} style={{ width: 32 }} />
                </tr></thead>
                <tbody>
                  {styleRows.map((r, rowIndex) => (
                    <tr key={r.id}>
                      <td className={td}>
                        <span className="flex h-6 items-center">
                          <button type="button" disabled={readOnly} onClick={() => openStyleLookup(r.id)}
                            className="flex h-6 min-w-0 flex-1 items-center gap-1 px-1.5 text-[11.5px] font-mono hover:bg-accent">
                            <Search className="h-3 w-3 shrink-0 text-muted-foreground" /><span className="truncate">{r.styleCode || (r.styleCardId ? "Unavailable" : "Select...")}</span>
                          </button>
                          {/* Clear this row's own Style Card (rows 2+): only its link and the values shown from it — the
                              row's typed Explanation / Special Code and every other row stay. Row 1's Style Card is the
                              Work Order's BOM / C/S Details source; it is changed by picking another one. */}
                          {rowIndex > 0 && r.styleCardId && !readOnly && (
                            <button type="button" title="Clear the Style Card" aria-label="Clear the Style Card" data-clear-style-card
                              className="flex h-6 w-5 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
                              onClick={() => setStyleRows((rs) => rs.map((x) => (x.id === r.id ? { ...x, styleCardId: "", styleCode: "", styleName: "", routeCode: "" } : x)))}>
                              <X className="h-3 w-3" />
                            </button>
                          )}
                        </span>
                      </td>
                      <td className={td}>
                        <span className="flex h-6 items-center gap-1 px-1.5">
                          {r.styleCardId
                            ? <span className="truncate" title={r.styleCode ? undefined : "The linked Style Card could not be loaded — the link is kept"}>{r.styleName || "—"}</span>
                            : unlinkedStyleRowIds.has(r.id) && <span className="truncate text-amber-600 dark:text-amber-400" data-style-row-unlinked title="This row has text but no selected Style Card. Select its Style Code to link it.">Not linked</span>}
                          {/* Row 0 only — its Style Card (MA_WorkOrder.StyleCardId) drives BOM / C/S
                              Details, which is what refreshLinkedStyleCard() refreshes. A later row's
                              own link (MA_WorkOrderItem.StyleCardId) is re-resolved on every load and
                              never feeds the BOM, so this button there would refresh the WRONG data. */}
                          {rowIndex === 0 && r.styleCardId && (
                            <Button
                              variant="ghost" size="icon" className="h-5 w-5 shrink-0"
                              disabled={readOnly || refreshingStyle}
                              onClick={refreshLinkedStyleCard}
                              title="Refresh Style Code/Name from the current Style Card record"
                            >
                              <RefreshCw className={`h-3 w-3 text-muted-foreground ${refreshingStyle ? "animate-spin" : ""}`} />
                            </Button>
                          )}
                        </span>
                      </td>
                      <td className={td}><input className={cellInput} value={r.explanation} disabled={readOnly} onChange={(e) => setStyleRows((rs) => rs.map((x) => x.id === r.id ? { ...x, explanation: e.target.value } : x))} /></td>
                      <td className={td}><input className={cellInput} value={r.specialCode} disabled={readOnly} onChange={(e) => setStyleRows((rs) => rs.map((x) => x.id === r.id ? { ...x, specialCode: e.target.value } : x))} /></td>
                      <td className={td}><span className="flex h-6 items-center px-1.5 truncate text-muted-foreground">{r.routeCode}</span></td>
                      <td className={td}><input className={cellInput} value={r.customerOrderNo} disabled={readOnly} onChange={(e) => setStyleRows((rs) => rs.map((x) => x.id === r.id ? { ...x, customerOrderNo: e.target.value } : x))} /></td>
                      <td className={td}><input className={cellInput} value={r.partOrderNo} disabled={readOnly} onChange={(e) => setStyleRows((rs) => rs.map((x) => x.id === r.id ? { ...x, partOrderNo: e.target.value } : x))} /></td>
                      <td className={td}><input type="number" min={0} className={`${cellInput} text-right font-mono`} value={r.forexUnitPrice} disabled={readOnly} onChange={(e) => setStyleRows((rs) => rs.map((x) => x.id === r.id ? { ...x, forexUnitPrice: normalizeNonNegative(e.target.value) } : x))} /></td>
                      <td className={td}><input type="number" min={0} className={`${cellInput} text-right font-mono`} value={r.unitPrice} disabled={readOnly} onChange={(e) => setStyleRows((rs) => rs.map((x) => x.id === r.id ? { ...x, unitPrice: normalizeNonNegative(e.target.value) } : x))} /></td>
                      <td className={td}><input type="number" min={0} className={`${cellInput} text-right font-mono`} value={r.packageQuantity} disabled={readOnly} onChange={(e) => setStyleRows((rs) => rs.map((x) => x.id === r.id ? { ...x, packageQuantity: normalizeNonNegative(e.target.value) } : x))} /></td>
                      <td className={td}><span className="flex h-6 items-center justify-end px-1.5 font-mono text-muted-foreground">{totalQuantity}</span></td>
                      <td className={td}><DatePicker className={cellInput} value={r.shipmentDate} disabled={readOnly} onChange={(e) => setStyleRows((rs) => rs.map((x) => x.id === r.id ? { ...x, shipmentDate: e.target.value } : x))} /></td>
                      <td className={`${td} text-center`}>
                        <span className="inline-flex items-center">
                          {/* Copy Line: a NEW style line (fresh client id, no saved recId) below this one; saved by Save. */}
                          <CopyLineButton className="h-6 w-6" iconClassName="h-3 w-3" disabled={readOnly} onCopy={() => setStyleRows((rs) => { const i = rs.findIndex((x) => x.id === r.id); if (i < 0) return rs; const { recId: _saved, ...src } = rs[i]; return insertCopyAfter(rs, i, { ...src, id: uid() }); })} />
                          <Button variant="ghost" size="icon" className="h-6 w-6" disabled={readOnly} title="Delete" aria-label="Delete line" onClick={() => setStyleRows((rs) => rs.filter((x) => x.id !== r.id))}><Trash2 className="h-3 w-3 text-muted-foreground" /></Button>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {unlinkedStyleRowIds.size > 0 && (
              <p className="text-[11px] text-amber-600 dark:text-amber-400" data-style-rows-unlinked-notice>
                {`Style row ${styleRows.flatMap((r, i) => (unlinkedStyleRowIds.has(r.id) ? [String(i + 1)] : [])).join(", ")} ${unlinkedStyleRowIds.size > 1 ? "have" : "has"} text but no selected Style Card, so ${unlinkedStyleRowIds.size > 1 ? "they are" : "it is"} not linked. Select the Style Code to link ${unlinkedStyleRowIds.size > 1 ? "them" : "it"}.`}
              </p>
            )}
            <Button variant="outline" size="sm" className="h-6 text-[11px]" disabled={readOnly} onClick={() => setStyleRows((rs) => [...rs, blankStyleRow()])}><Plus className="h-3 w-3 mr-1" />Add Style Row</Button>

            <SelectSizesDialog
              open={sizeGroupDialogOpen} onOpenChange={setSizeGroupDialogOpen}
              currentSizes={selectedSizes} onApply={applySizeGroup}
            />

            {/* Secondary tabs */}
            <Tabs defaultValue="C/S Details" onValueChange={(v) => { if (v === "BOM") setBomTabVisited(true); if (v === "C/S Details" && woId) loadBomMaterialGroups(woId); }}>
              <TabsList className="h-7 flex-wrap justify-start overflow-x-auto">
                {SECONDARY_TABS.map((t) => <TabsTrigger key={t} value={t} className="h-6 whitespace-nowrap px-2 text-[11px]">{t}</TabsTrigger>)}
              </TabsList>

              <TabsContent value="C/S Details" className="pt-2">
                {styleColourGap && !productionColorsNow.length && !readOnly && (
                  <Alert className="mb-1.5 py-2" data-testid="no-production-colours">
                    <AlertTriangle className="h-4 w-4" />
                    <AlertTitle className="text-xs">No Production Colors to fill in</AlertTitle>
                    <AlertDescription className="text-[11px]">{noProductionColoursMessage}</AlertDescription>
                  </Alert>
                )}
                {unplacedColourLabels.length > 0 && (
                  <p className="mb-1.5 text-[11px] text-amber-700 dark:text-amber-400" data-unplaced-colours="true">
                    No Production Color row for: {unplacedColourLabels.join(", ")} (no requirement) — the material has more
                    Material Colors than this Work Order has Production Color rows, or that row was mapped by hand to another colour. Add a
                    Production Color row, or choose the colour in a cell, if it is needed.
                  </p>
                )}
                <ManufacturingQuantitiesGrid
                  readOnly={readOnly} qtyRows={qtyRows} setQtyRows={setQtyRows} selectedSizes={selectedSizes}
                  styleRow={styleRows[0]} round={round} onSelectSize={() => setSizeGroupDialogOpen(true)}
                  bomMaterialGroups={displayMaterialGroups} colorCards={colorCards}
                  onOpenColorLookup={(groupKey, rowColor) => setMatColorLookupTarget({ groupKey, rowColor })}
                  pendingCellLabel={(groupKey, rowColor) => pendingCellLabels.get(`${groupKey}|${rowColor.trim().toLowerCase()}`)}
                  onOpenCutting={openCuttingCard}
                />
              </TabsContent>

              <TabsContent value="Price" className="pt-2">
                <p className="text-[11.5px] text-muted-foreground">Uses the Price / Forex Price fields already entered on the Style Info row above — no separate structure exists for a per-color Price breakdown on this table.</p>
              </TabsContent>

              <TabsContent value="Additional Quantity for Manufacturing" className="pt-2">
                <QtySurplusGrid readOnly={readOnly} qtyRows={qtyRows} setQtyRows={setQtyRows} />
              </TabsContent>

              <TabsContent value="Will Cut Qty" className="pt-2">
                <WillCutQtyGrid qtyRows={qtyRows} selectedSizes={selectedSizes} extraCuttingPercent={num(header.quantity2)} />
              </TabsContent>

              <TabsContent value="Color/Size Explanation" className="pt-2">
                <p className="text-[11.5px] text-muted-foreground">No dedicated existing per-Color/Size explanation column exists on MA_WorkOrderItemVariant beyond the Color/Size key itself — not implemented this pass.</p>
              </TabsContent>

              <TabsContent value="Color/Size Barcode" className="pt-2">
                <LotByColorGrid readOnly={readOnly} qtyRows={qtyRows} setQtyRows={setQtyRows} selectedSizes={selectedSizes} />
              </TabsContent>

              <TabsContent value="Explanation" className="pt-2 space-y-1.5">
                {explanationRows.map((r) => (
                  <div key={r.id} className="flex items-center gap-2 rounded border px-2 py-1 text-xs">
                    <span className="flex-1">{r.explanationText}</span>
                    <Button variant="ghost" size="icon" className="h-6 w-6" disabled={readOnly} onClick={() => removeNote("work-order-explanation", setExplanationRows, r.id)}><Trash2 className="h-3 w-3 text-muted-foreground" /></Button>
                  </div>
                ))}
                <AddNoteRow disabled={readOnly} placeholder="Add explanation..." onAdd={(text) => addNote("work-order-explanation", setExplanationRows, { explanationText: text })} />
              </TabsContent>

              <TabsContent value="Expenses" className="pt-2 space-y-1.5">
                {expenseRows.map((r) => (
                  <div key={r.id} className="flex items-center gap-2 rounded border px-2 py-1 text-xs">
                    <span className="flex-1">{r.explanation}</span>
                    <span className="font-mono text-muted-foreground">{r.amount}</span>
                    <Button variant="ghost" size="icon" className="h-6 w-6" disabled={readOnly} onClick={() => removeNote("work-order-expenses", setExpenseRows, r.id)}><Trash2 className="h-3 w-3 text-muted-foreground" /></Button>
                  </div>
                ))}
                <AddNoteRow disabled={readOnly} placeholder="Add expense..." onAdd={(text) => addNote("work-order-expenses", setExpenseRows, { explanation: text, amount: 0 })} />
              </TabsContent>

              <TabsContent value="Revenue" className="pt-2">
                <p className="text-[11.5px] text-muted-foreground">No existing Work Order revenue data structure identified — not implemented this pass.</p>
              </TabsContent>

              <TabsContent value="BOM" forceMount className="pt-2 space-y-2 data-[state=inactive]:hidden">
                {/* Reuses the EXACT existing Sample BOM component (BomTab, from
                    plm/style-cards/[id]/_components/bom-tab.tsx — the same one plm/sample-cards
                    already mounts) in "workOrder" mode: same columns, calculations, column
                    manager, grid/lookup behavior; only persistence differs (MA_Recipe/
                    MA_RecipeItem instead of StyleBomLine). Not a second BOM implementation. */}
                {!woId ? (
                  <p className="text-[11.5px] text-muted-foreground">Save the Work Order first — BOM lines persist under this Work Order's own record (MA_Recipe.WorkOrderId).</p>
                ) : bomTabVisited && (
                  <BomTab
                    key={bomReloadTick}
                    workOrder={{
                      workOrderId: woId,
                      transfer: bomTransfer,
                      onDirtyChange: setBomDirty,
                      registerSave: registerBomSave,
                      toolbarExtra: (
                        <div className="flex gap-1.5">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="outline" size="sm" className="h-6 text-[11px]" disabled={readOnly || transferring}>
                                <ArrowDownToLine className="h-3 w-3 mr-1" />Transfer from Style Card<ChevronDown className="h-3 w-3 ml-1" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="start">
                              {STYLE_CARD_TRANSFER_OPTIONS.map((option) => (
                                <DropdownMenuItem key={option.key} className="text-xs" onSelect={() => transferFromStyleCard(option)}>
                                  {option.label}
                                </DropdownMenuItem>
                              ))}
                            </DropdownMenuContent>
                          </DropdownMenu>
                          <Button variant="outline" size="sm" className="h-6 text-[11px]" disabled title="No existing Customer Trim source identified for this Work Order's Customer — not implemented this pass (Sample BOM has no Customer Trim transfer either)">
                            <ArrowDownToLine className="h-3 w-3 mr-1" />Transfer Customer Trims
                          </Button>
                        </div>
                      ),
                    }}
                  />
                )}
              </TabsContent>

              <TabsContent value="Activities" className="pt-2 space-y-1.5">
                {activityRows.map((r) => (
                  <div key={r.id} className="flex items-center gap-2 rounded border px-2 py-1 text-xs">
                    <span className="flex-1">{r.explanation}</span>
                    <span className="font-mono text-muted-foreground">{r.quantity}</span>
                    <Button variant="ghost" size="icon" className="h-6 w-6" disabled={readOnly} onClick={() => removeNote("work-order-activities", setActivityRows, r.id)}><Trash2 className="h-3 w-3 text-muted-foreground" /></Button>
                  </div>
                ))}
                <AddNoteRow disabled={readOnly} placeholder="Add activity..." onAdd={(text) => addNote("work-order-activities", setActivityRows, { explanation: text, quantity: 0 })} />
              </TabsContent>

              <TabsContent value="Wash & Care" className="pt-2">
                {styleCardFull?.washCare ? (
                  <div className="grid grid-cols-2 gap-1.5 rounded border p-2 text-[11.5px] sm:grid-cols-4">
                    {Object.entries(styleCardFull.washCare).filter(([k]) => !["id", "styleCardId", "createdAt", "updatedAt"].includes(k)).map(([k, v]) => (
                      <div key={k}><span className="text-muted-foreground">{k}: </span><span>{String(v ?? "—")}</span></div>
                    ))}
                    <p className="col-span-full text-[10.5px] text-muted-foreground">Read-only, from the selected Style Card's own Wash &amp; Care.</p>
                  </div>
                ) : <p className="text-[11.5px] text-muted-foreground">No Wash & Care data on the selected Style Card.</p>}
              </TabsContent>

              <TabsContent value="Attachments" className="pt-2">
                <p className="text-[11.5px] text-muted-foreground">MA_WorkOrderAttachment exists but its binary-storage plumbing (separate from the generic satellite-CRUD pattern used elsewhere here) was not wired in this pass.</p>
              </TabsContent>

              <TabsContent value="Style Picture Gallery" className="pt-2">
                {Array.isArray(styleCardFull?.attachments) && styleCardFull.attachments.length ? (
                  <div className="flex flex-wrap gap-2">
                    {styleCardFull.attachments.map((a: any, i: number) => (
                      <div key={i} className="h-20 w-20 overflow-hidden rounded border">
                        <StoredImage url={typeof a === "string" ? a : a?.url} alt={a?.name || ""} className="h-full w-full object-cover" />
                      </div>
                    ))}
                  </div>
                ) : <p className="text-[11.5px] text-muted-foreground">No images on the selected Style Card.</p>}
              </TabsContent>
            </Tabs>
          </fieldset>
        </TabsContent>

        <TabsContent value="Detail" className="pt-2">
          <fieldset disabled={readOnly} className="contents">
            <div className="grid grid-cols-1 gap-x-8 gap-y-1 rounded-md border p-2 lg:grid-cols-2">
              {/* LEFT SIDE */}
              <div className="space-y-1">
                <DField label="Special Code"><input className={detailInput} value={header.specialCode} onChange={(e) => set("specialCode", e.target.value)} /></DField>
                <DField label="Customer Order No"><input className={detailInput} value={header.customerOrderNo} onChange={(e) => set("customerOrderNo", e.target.value)} /></DField>
                <DField label="Extra Cutting %">
                  <input type="number" min={0} step="any" className={`${detailInput} text-right font-mono`} value={header.quantity2} onChange={(e) => set("quantity2", normalizeNonNegative(e.target.value))} />
                </DField>
                <DField label="CMT Price">
                  <div className="flex gap-1">
                    <input type="number" min={0} className={`${detailInput} text-right font-mono`} value={header.cmtPrice} onChange={(e) => set("cmtPrice", normalizeNonNegative(e.target.value))} />
                    <div className="w-28 shrink-0">
                      <MasterAutocompleteField label="CMT Forex" masterKey="forex" compact displayValue={header.cmtForexLabel}
                        onSelect={(o) => setHeader((p) => ({ ...p, cmtForexId: String(o.id), cmtForexLabel: o.name }))}
                        onClear={() => setHeader((p) => ({ ...p, cmtForexId: "", cmtForexLabel: "" }))} />
                    </div>
                  </div>
                </DField>
                <DField label="Warehouse">
                  <MasterAutocompleteField label="Warehouse" masterKey="warehouse" compact displayValue={header.warehouseLabel}
                    onSelect={(o) => setHeader((p) => ({ ...p, warehouseId: String(o.id), warehouseLabel: o.name }))}
                    onClear={() => setHeader((p) => ({ ...p, warehouseId: "", warehouseLabel: "" }))} />
                </DField>
                <DField label="Factory">
                  <MasterAutocompleteField label="Factory" masterKey="factory-account" compact displayValue={header.factoryLabel}
                    fetchOptions={(term) => legacyErpApi.accounts.list(term) as Promise<any[]>} lookupPath={CURRENT_ACCOUNTS_LIST_PATH}
                    onSelect={(o: any) => setHeader((p) => ({ ...p, factoryId: String(o.id), factoryLabel: `${o.code} — ${o.name}` }))}
                    onClear={() => setHeader((p) => ({ ...p, factoryId: "", factoryLabel: "" }))} />
                </DField>
                <DField label="Country">
                  <MasterAutocompleteField label="Country" masterKey="country" compact displayValue={header.countryLabel}
                    onSelect={(o) => setHeader((p) => ({ ...p, countryId: String(o.id), countryLabel: o.name }))}
                    onClear={() => setHeader((p) => ({ ...p, countryId: "", countryLabel: "" }))} />
                </DField>
                <DField label="Customer Represent">
                  <MasterAutocompleteField label="Customer Represent" masterKey="employee" compact displayValue={header.employeeLabel}
                    onSelect={(o) => setHeader((p) => ({ ...p, employeeId: String(o.id), employeeLabel: o.name }))}
                    onClear={() => setHeader((p) => ({ ...p, employeeId: "", employeeLabel: "" }))} />
                </DField>
                <DField label="Status"><DSelect value={header.status} onChange={(v) => set("status", v)} options={STATUS_OPTIONS} /></DField>
                <DField label="Season">
                  {/* MA_WorkOrder.SeasonCode is a plain varchar (confirmed live — no FK), so this
                      stays a free-text column; the existing Season master (SeasonCard, via
                      plmApi.seasons) is wired in as pick-assist only — selecting a season fills
                      the text, but typing an untracked season still commits, matching what the
                      real column actually allows. */}
                  <MasterAutocompleteField label="Season" masterKey="season" compact displayValue={header.seasonCode}
                    fetchOptions={async (term) => {
                      const rows: any = await plmApi.seasons.list(term ? { search: term } : {});
                      return (Array.isArray(rows) ? rows : []).map((s: any) => ({ id: s.id, code: s.code, name: s.name }));
                    }}
                    onSelect={(o) => set("seasonCode", o.code || o.name)}
                    onFreeTextCommit={(text) => set("seasonCode", text)}
                    onClear={() => set("seasonCode", "")}
                  />
                </DField>
                <DField label="Explanation"><input className={detailInput} value={header.explanation} onChange={(e) => set("explanation", e.target.value)} /></DField>
              </div>

              {/* RIGHT SIDE */}
              <div className="space-y-1">
                <DField label="Color Based Mfg."><DSelect value={header.productionColorCumulativeType} onChange={(v) => set("productionColorCumulativeType", v)} options={YES_NO_OPTIONS} /></DField>
                <DField label="Main Color Column"><DSelect value={header.rowColor} onChange={(v) => set("rowColor", v)} options={YES_NO_OPTIONS} /></DField>
                <DField label="Manufacturing Cert."><input className={detailInput} value={header.productionCertificates} onChange={(e) => set("productionCertificates", e.target.value)} /></DField>
                <DField label="Certification">
                  <MasterAutocompleteField label="Certification" masterKey="certification" compact displayValue={header.certificationLabel}
                    onSelect={(o) => setHeader((p) => ({ ...p, certificationId: String(o.id), certificationLabel: o.name }))}
                    onClear={() => setHeader((p) => ({ ...p, certificationId: "", certificationLabel: "" }))} />
                </DField>
                <DField label="Initial Cost">
                  {/* Any Costing Sheet of the user's branch (newest first; search by Costing No, Style,
                      Style Name, Buyer, Brand) — the search icon / F2 opens the full Costing Sheets
                      list in lookup mode. Saved as MA_WorkOrder."CostingSheetId". */}
                  <MasterAutocompleteField label="Initial Cost" masterKey="costing-sheet" compact displayValue={header.costingSheetLabel}
                    lookupPath="/plm/costing-sheets"
                    fetchOptions={async (term) => {
                      const rows = await plmApi.costingSheets.lookup({ search: term, take: 50 });
                      return rows.map((c) => ({ id: c.id, code: c.costingNo, name: costingSheetLabel(c), cs: c }));
                    }}
                    renderOption={(o: any) => (
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate font-medium">{o.cs?.costingNo ?? o.code}{o.cs?.isLocked && <span className="ml-1.5 text-[10px] font-normal text-amber-600">Locked</span>}</span>
                        <span className="truncate text-[11px] text-muted-foreground">
                          {[o.cs?.styleCode, o.cs?.styleName, o.cs?.accountName, o.cs?.costingDate ? new Date(o.cs.costingDate).toLocaleDateString() : null].filter(Boolean).join(" · ") || "—"}
                        </span>
                      </span>
                    )}
                    onSelect={(o) => setHeader((p) => ({ ...p, costingSheetId: String(o.id), costingSheetLabel: o.name }))}
                    onClear={() => setHeader((p) => ({ ...p, costingSheetId: "", costingSheetLabel: "" }))} />
                </DField>
                <DField label="Project No">
                  <MasterAutocompleteField label="Project No" masterKey="project" compact displayValue={header.projectLabel}
                    onSelect={(o) => setHeader((p) => ({ ...p, projectId: String(o.id), projectLabel: o.name }))}
                    onClear={() => setHeader((p) => ({ ...p, projectId: "", projectLabel: "" }))} />
                </DField>
                <DField label="Commissioner">
                  <MasterAutocompleteField label="Commissioner" masterKey="broker-account" compact displayValue={header.brokerLabel}
                    fetchOptions={(term) => legacyErpApi.accounts.list(term) as Promise<any[]>} lookupPath={CURRENT_ACCOUNTS_LIST_PATH}
                    onSelect={(o: any) => setHeader((p) => ({ ...p, brokerId: String(o.id), brokerLabel: `${o.code} — ${o.name}` }))}
                    onClear={() => setHeader((p) => ({ ...p, brokerId: "", brokerLabel: "" }))} />
                </DField>
                <DField label="Commission % / Gen. Exp.">
                  <div className="flex gap-1">
                    <input type="number" min={0} className={`${detailInput} text-right font-mono`} value={header.comissionPercent} onChange={(e) => set("comissionPercent", normalizeNonNegative(e.target.value))} />
                    <input type="number" min={0} className={`${detailInput} text-right font-mono`} value={header.generalExpensePercent} onChange={(e) => set("generalExpensePercent", normalizeNonNegative(e.target.value))} />
                  </div>
                </DField>
                <DField label="Discount">
                  <div className="flex gap-1">
                    <input type="number" min={0} className={`${detailInput} text-right font-mono`} value={header.discountAmount} onChange={(e) => set("discountAmount", normalizeNonNegative(e.target.value))} />
                    <div className="w-28 shrink-0"><DSelect value={header.discountType} onChange={(v) => set("discountType", v)} options={DISCOUNT_TYPE_OPTIONS} /></div>
                  </div>
                </DField>
                <DField label="Apply Discount to Item">
                  <Checkbox checked={header.isItemDiscount} onCheckedChange={(v) => setHeader((p) => ({ ...p, isItemDiscount: !!v }))} className="h-3.5 w-3.5" />
                </DField>
                <DField label="Purchase / Shipment Type"><DSelect value={header.typeOfShipment} onChange={(v) => set("typeOfShipment", v)} options={SHIPMENT_TYPE_OPTIONS} /></DField>
                <DField label="Handover Date"><DatePicker className={detailInput} value={header.handoverDate} onChange={(e) => set("handoverDate", e.target.value)} /></DField>
                <DField label="Cutting Approval Date"><DatePicker className={detailInput} value={header.cuttingApprovedDate} onChange={(e) => set("cuttingApprovedDate", e.target.value)} /></DField>
              </div>
            </div>
          </fieldset>
        </TabsContent>
        <TabsContent value="General Explanation" className="pt-2">
          <p className="text-[11.5px] text-muted-foreground">See the Explanation tab under General's secondary tab bar (MA_WorkOrderExplanation).</p>
        </TabsContent>
        {/* Usable before the first Save (stored with it); kept mounted so unsaved values survive
            switching tabs. */}
        <TabsContent value="Customized Fields" forceMount className="pt-2 data-[state=inactive]:hidden">
          <CustomizedFieldsPanel ref={udfRef} entity="WorkOrder" entityId={woId ? String(woId) : null} readOnly={readOnly} saveWithDocument onDirtyChange={setUdfDirty} />
        </TabsContent>
          </Tabs>
        </div>
      </RowContextMenu>

      {/* Right-click → Order History: this saved Work Order's receipts and orders (read only). */}
      <WorkOrderHistoryDialog
        open={orderHistoryOpen}
        onOpenChange={setOrderHistoryOpen}
        workOrder={woId ? { id: woId, workOrderNo: header.workOrderNo } : null}
      />

      <CardLookupDialog<StyleCardLookupRow>
        open={styleLookupOpen}
        onOpenChange={setStyleLookupOpen}
        title="Select Style"
        fetchOptions={async (search) => {
          // plm()'s query-string builder runs every value through URLSearchParams, which
          // stringifies `undefined` to the literal text "undefined" instead of omitting the key
          // (confirmed live) — sending {search: undefined} on the dialog's initial open therefore
          // asked the backend for style cards whose Code/Name literally CONTAINS "undefined",
          // silently returning zero real rows. This is the actual root cause of "no Style can be
          // selected / no sizes ever load": the query object must omit `search` entirely when
          // there's no term, not pass it as undefined.
          const q: Record<string, any> = { limit: 50 };
          if (search) q.search = search;
          const res: any = await plmApi.styleCards.list(q);
          const rows = Array.isArray(res) ? res : res?.data || [];
          return rows.map((c: any): StyleCardLookupRow => ({ id: c.id, inventoryCode: c.styleNumber, inventoryName: c.title, inUse: c.status !== "archived", raw: c }));
        }}
        onSelect={onStyleSelected}
      />

      {/* Material Color lookup for the C/S Details material columns — same reusable
          CardLookupDialog + ColorCard master every other "Choose Color" search icon in this app
          already uses (bom-tab.tsx's own colorLookupRowId dialog), not a second implementation.
          Always re-fetches ColorCard fresh so a card created moments ago (F2/inline) is
          immediately selectable here too. */}
      <CardLookupDialog<CardLookupRow>
        open={!!matColorLookupTarget}
        onOpenChange={(open) => { if (!open) setMatColorLookupTarget(null); }}
        title="Select Material Color"
        fetchOptions={async (search) => {
          const all: any = await plmApi.colors.list().catch(() => []);
          const list = Array.isArray(all) ? all : [];
          setColorCards(list);
          const term = (search || "").trim().toLowerCase();
          const filtered = term ? list.filter((c: any) => (c.code || "").toLowerCase().includes(term) || (c.name || "").toLowerCase().includes(term)) : list;
          return filtered.map((c: any): CardLookupRow => ({ id: c.id, inventoryCode: c.code, inventoryName: c.name, inUse: c.inUse !== false }));
        }}
        onSelect={(row) => {
          const target = matColorLookupTarget;
          setMatColorLookupTarget(null);
          if (!target) return;
          const group = bomMaterialGroups.find((g) => g.key === target.groupKey);
          if (!group) return;
          setMaterialColorForCell(group, target.rowColor, String(row.id));
        }}
      />

      {/* C/S Details Select on a cell that already holds a different Material Color: adding keeps the
          existing mapping (both are charged); nothing is unmapped. */}
      <Dialog open={!!pendingCellSelect} onOpenChange={(open) => { if (!open) setPendingCellSelect(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Add another Material Color?</DialogTitle></DialogHeader>
          <p className="text-[12px] text-muted-foreground">
            {pendingCellSelect?.group.materialLabel} for {pendingCellSelect?.rowColor} is already mapped to{" "}
            <span className="font-medium text-foreground">{pendingCellSelect?.existing.join(" + ")}</span>.
            Adding keeps that mapping, so both are charged for this Production Color. To replace it instead, Cancel, Clear the cell (×), then choose again.
          </p>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setPendingCellSelect(null)}>Cancel</Button>
            <Button size="sm" onClick={() => {
              const p = pendingCellSelect;
              setPendingCellSelect(null);
              // The cell content this confirmation was shown for — re-checked against the server on save.
              if (p) saveCellMapping(p.group, p.rowColor, p.colorCardId, p.seenCell ?? seenCellOf(p.group, p.rowColor));
            }}>Add as another mapping</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Refresh Style Card → the Style Card BOM lines this Work Order's own BOM is missing, offered per line. */}
      <Dialog open={!!missingLinesOffer} onOpenChange={(open) => { if (!open && !addingMissing) setMissingLinesOffer(null); }}>
        <DialogContent className="max-w-lg" data-testid="missing-bom-lines">
          <DialogHeader><DialogTitle>Add missing BOM lines from the Style Card?</DialogTitle></DialogHeader>
          <p className="text-[12px] text-muted-foreground">
            Style Card {missingLinesOffer?.styleNumber} has BOM lines this Work Order&apos;s own BOM does not. The ticked lines are added as
            the Style Card has them now (no Production Color yet). Lines already on the Work Order — their quantities, mappings and edits,
            and lines only the Work Order has — stay exactly as they are. The Style Card is not changed.
          </p>
          <div className="max-h-72 overflow-y-auto rounded-md border">
            {(missingLinesOffer?.types ?? []).flatMap((t) => t.missing.map((l, i) => {
              const key = `${t.lineType}#${i}`;
              return (
                <label key={key} className="flex cursor-pointer items-center gap-2 border-b px-2.5 py-1.5 text-[12px] last:border-b-0">
                  <Checkbox
                    checked={!!missingLinesOffer?.chosen.has(key)}
                    onCheckedChange={(v) => setMissingLinesOffer((o) => {
                      if (!o) return o;
                      const chosen = new Set(o.chosen);
                      if (v) chosen.add(key); else chosen.delete(key);
                      return { ...o, chosen };
                    })}
                  />
                  <span>{missingLineLabel(t.lineType, l)}</span>
                </label>
              );
            }))}
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" disabled={addingMissing} onClick={() => setMissingLinesOffer(null)}>Not now</Button>
            <Button size="sm" disabled={addingMissing || !missingLinesOffer?.chosen.size} onClick={addMissingStyleLines}>{addingMissing ? "Adding..." : "Add ticked lines"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={editCodeOpen} onOpenChange={setEditCodeOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Edit Order No</DialogTitle></DialogHeader>
          <input
            className="h-9 w-full rounded-md border bg-background px-3 text-sm outline-none"
            value={editCodeValue}
            onChange={(e) => setEditCodeValue(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") submitEditCode(); }}
            autoFocus
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditCodeOpen(false)}>Cancel</Button>
            <Button onClick={submitEditCode} disabled={editCodeSaving || !editCodeValue.trim()}>{editCodeSaving ? "Saving..." : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// Detail tab's label+control row — fixed-width label column so both sides' controls line up
// consistently, matching the reference's compact two-column form density (General/C-S Details).
function DField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[128px_1fr] items-center gap-2">
      <span className="truncate text-[11px] text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

// Detail tab's compact dropdown — the same shadcn Select component/density already used for
// Unit etc. in style-cards/[id]/_components/bom-tab.tsx, not a raw <select>.
function DSelect({ value, onChange, options, disabled }: { value: number; onChange: (v: number) => void; options: { value: number; label: string }[]; disabled?: boolean }) {
  return (
    <Select value={String(value)} onValueChange={(v) => onChange(Number(v))} disabled={disabled}>
      <SelectTrigger className="h-7 w-full text-xs"><SelectValue /></SelectTrigger>
      <SelectContent>
        {options.map((o) => <SelectItem key={o.value} value={String(o.value)}>{o.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

function AddNoteRow({ onAdd, disabled, placeholder }: { onAdd: (text: string) => void; disabled?: boolean; placeholder: string }) {
  const [value, setValue] = useState("");
  return (
    <div className="flex items-center gap-2">
      <input className="h-7 flex-1 rounded border bg-background px-2 text-xs outline-none" placeholder={placeholder} value={value} disabled={disabled}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && value.trim()) { onAdd(value.trim()); setValue(""); } }} />
      <Button size="sm" variant="outline" className="h-7" disabled={disabled || !value.trim()} onClick={() => { onAdd(value.trim()); setValue(""); }}><Plus className="h-3 w-3" /></Button>
    </div>
  );
}

// Manufacturing Quantities (C/S Details) — the single unified grid matching the reference legacy
// screen: fixed columns, THEN the Style's own selected sizes as dynamic columns immediately after
// Lot, THEN a per-row Total, THEN a footer summary row (Total Lots / per-size column totals /
// Grand Total) so the footer can never drift out of sync with the header — both read the exact
// same `selectedSizes` array. Customer Order No/Part Order No/Explanation/Delivery Date are
// read-only mirrors of the single Style Info row (MA_WorkOrderItem has no per-Color equivalent
// columns) — edit those on the Style Info grid above; Price/Surplus/Lot are real per-row values.
function ManufacturingQuantitiesGrid({
  readOnly, qtyRows, setQtyRows, selectedSizes, styleRow, round, onSelectSize,
  bomMaterialGroups, colorCards, onOpenColorLookup, onOpenCutting, pendingCellLabel,
}: {
  // Automatic (positional) mapping for an unmapped cell, saved with the Work Order's Save (pending).
  pendingCellLabel?: (groupKey: string, rowColor: string) => { colorCardId: string; label: string }[] | undefined;
  readOnly: boolean; qtyRows: QtyRow[]; setQtyRows: (fn: (rs: QtyRow[]) => QtyRow[]) => void; selectedSizes: string[];
  styleRow?: StyleRow; round: (v: unknown, k: any) => number; onSelectSize: () => void;
  // BOM Variant-1 materials (rib, terry, ...) as HORIZONTAL columns against this grid's own
  // production-color ROWS — reads the Work Order's own real BOM (see loadBomMaterialGroups),
  // independent of and never touching Variant-1 itself. Optional so this component still renders
  // unchanged for any caller that doesn't pass it.
  bomMaterialGroups?: { key: string; lineType: string; materialLabel: string; rows: any[] }[];
  colorCards?: { id: string; code: string; name: string }[];
  // Mapping is automatic (pending → saved by the Work Order's Save); picking a colour here adds a manual one.
  onOpenColorLookup?: (groupKey: string, rowColor: string) => void;
  // Opens the Cutting Card for this ONE row's own Production Color — see work-orders/page.tsx's
  // own openCuttingCard, which requires the Work Order to already be saved (a real id) exactly
  // like openRequirements does. Optional so this component still renders unchanged for any caller
  // that doesn't pass it (e.g. a future reuse with no Cutting Card concept at all).
  onOpenCutting?: (row: QtyRow) => void;
}) {
  const th = "border-r border-border/70 bg-slate-700 dark:bg-slate-800 px-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-white h-6 whitespace-nowrap";
  const td = "border-r border-b border-border/50 p-0";
  const cellInput = "h-6 w-full bg-transparent px-1.5 text-[11.5px] outline-none focus:bg-accent/50 focus:rounded-sm disabled:cursor-not-allowed";
  const rowTotal = (r: QtyRow) => round(selectedSizes.reduce((s, sz) => s + num(r.sizes[sz]), 0), "quantity");
  const grandTotal = round(qtyRows.reduce((s, r) => s + rowTotal(r), 0), "quantity");
  const totalLots = qtyRows.filter((r) => r.lot.trim()).length;
  const materialGroups = bomMaterialGroups || [];
  const colorById = new Map((colorCards || []).map((c) => [c.id, c]));
  // The lines of this material explicitly mapped to this Production Color (Variant-2) — exactly
  // what Requirements charges for it. Several when more than one BOM row of the material is mapped
  // to it (e.g. two Fabric rows both "F1"). Unmapped lines show in no cell.
  const materialCellFor = (group: (typeof materialGroups)[number], rowColor: string) => linesForProductionColor(group.rows, rowColor);

  // Excel-style column widths (hooks/use-grid-columns.ts — the app's shared grid-column mechanism):
  // drag a header's right edge; double-click it to reset. Columns are keyed by stable IDs, never
  // positions — BOM material columns by their material (`dyn:mat:fabric:variant:f1`), size columns by
  // size (`dyn:size:3Y`) — so a width follows its column whatever the Work Order. Defaults are the
  // grid's previous fixed widths. Widths are kept for this browser tab (sessionStorage — survives
  // switching tabs, reopening the Work Order and refreshing); column order is never changed here.
  const csColumns = useMemo(() => [
    { key: "color", label: "Color", defaultWidth: 140, minWidth: 70 },
    { key: "customerOrderNo", label: "Customer Order No", defaultWidth: 130, minWidth: 60 },
    { key: "partOrderNo", label: "Part Order No", defaultWidth: 120, minWidth: 60 },
    { key: "explanation", label: "Explanation", defaultWidth: 160, minWidth: 60 },
    { key: "deliveryDate", label: "Delivery Date", defaultWidth: 110, minWidth: 60 },
    { key: "price", label: "Price", defaultWidth: 90, minWidth: 50 },
    { key: "surplus", label: "Cutting/Mfg Surplus", defaultWidth: 110, minWidth: 50 },
    { key: "lot", label: "Lot", defaultWidth: 90, minWidth: 40 },
    ...materialGroups.map((g) => ({ key: `dyn:mat:${g.key}`, label: g.materialLabel, defaultWidth: 130, minWidth: 70 })),
    ...selectedSizes.map((s) => ({ key: `dyn:size:${s}`, label: s, defaultWidth: 70, minWidth: 40 })),
    { key: "total", label: "Total", defaultWidth: 90, minWidth: 50 },
    { key: "cutting", label: "", defaultWidth: 80, minWidth: 80 },
    { key: "delete", label: "", defaultWidth: 32, minWidth: 32 },
  ], [materialGroups, selectedSizes]);
  const csGrid = useGridColumns<string>({ storageKey: "workOrderCsDetailsGrid", columns: csColumns });
  const csWidthsKey = JSON.stringify(csGrid.colWidths);
  const csFirstWidths = useRef(csWidthsKey);
  useEffect(() => { if (csWidthsKey !== csFirstWidths.current) csGrid.persistWidthsSession(); }, [csWidthsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // One header cell: its width from the hook, and (for every data column) a resize handle on its
  // right edge. The handle stops the mousedown, so it never starts a selection or any header action.
  const headerCell = (key: string, label: ReactNode, extra = "", title?: string, resizable = true) => (
    <th key={key} className={`${th} ${extra} relative overflow-hidden text-ellipsis`} style={{ width: csGrid.getWidth(key) }} title={title ?? (typeof label === "string" ? label : undefined)} data-cs-col={key}>
      {label}
      {resizable && (
        <div
          className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize hover:bg-white/40"
          onMouseDown={csGrid.startResize(key)}
          onDoubleClick={() => csGrid.resetWidth(key)}
          title="Drag to resize · double-click to reset"
          aria-hidden="true"
          data-resize-handle={key}
        />
      )}
    </th>
  );

  // No Size Group has been applied yet — the dynamic size columns genuinely can't render without
  // a real, non-hardcoded size source (per the task's own hard rule). Point directly at the
  // action that resolves it instead of a passive message, since this exact empty state is what
  // was being read as "the columns aren't showing" — they're correctly absent until a group is
  // actually picked, not hidden/filtered by a bug.
  if (!selectedSizes.length) {
    return (
      <div className="flex flex-col items-start gap-2 rounded-md border border-dashed p-4">
        <p className="text-[11.5px] text-muted-foreground">No Size Group selected yet — the dynamic size columns (e.g. Lot | 2Y | 3Y | 4Y | ... | Total) appear here once one is picked.</p>
        <Button variant="outline" size="sm" className="h-7 text-xs" disabled={readOnly} onClick={onSelectSize}>
          <Ruler className="h-3.5 w-3.5 mr-1.5" />Select Size
        </Button>
      </div>
    );
  }
  return (
    <div className="rounded-md border overflow-x-auto">
      {/* table-layout: fixed with an explicit width = the sum of the column widths, so each column
          renders at exactly its width (see useGridColumns' totalWidth) — an extra minimum would be
          spread over every column and undo a narrowing drag. The wrapper scrolls horizontally. */}
      <table className="table-fixed border-collapse text-[11.5px]" style={{ width: csGrid.totalWidth(), tableLayout: "fixed" }}>
        <thead><tr className="bg-slate-700 hover:bg-slate-700 dark:bg-slate-800 dark:hover:bg-slate-800 [&>th]:text-white">
          {headerCell("color", "Color")}
          {headerCell("customerOrderNo", "Customer Order No")}
          {headerCell("partOrderNo", "Part Order No")}
          {headerCell("explanation", "Explanation")}
          {headerCell("deliveryDate", "Delivery Date")}
          {headerCell("price", "Price", "text-right")}
          {headerCell("surplus", "Cutting/Mfg Surplus", "text-right")}
          {headerCell("lot", "Lot")}
          {materialGroups.map((g) => headerCell(`dyn:mat:${g.key}`, g.materialLabel, "", g.materialLabel))}
          {selectedSizes.map((s) => headerCell(`dyn:size:${s}`, s, "text-right"))}
          {headerCell("total", "Total", "text-right")}
          {headerCell("cutting", null, "", undefined, false)}
          {headerCell("delete", null, "", undefined, false)}
        </tr></thead>
        <tbody>
          {qtyRows.map((r) => {
            // Every Material Color assignment of each material for THIS Production Color — saved mappings
            // (the structured BOM lines, one entry per distinct colour) then pending proposals — each on its
            // own vertical sub-row: one cell holds ONE assignment. The sub-rows belong to this same
            // Production Color row (its colour, quantities and actions span them); they are not new records.
            const entriesOf = (g: (typeof materialGroups)[number]) => {
              if (!r.color.trim()) return [] as { colorCardId: string; label: string; pending: boolean }[];
              const out: { colorCardId: string; label: string; pending: boolean }[] = [];
              for (const m of materialCellFor(g, r.color) as any[]) {
                const id = String(m.colorCardId ?? "");
                if (out.some((e) => e.colorCardId === id)) continue;
                const cc = id ? colorById.get(id) : undefined;
                out.push({ colorCardId: id, label: cc ? (cc.code || cc.name) : "—", pending: false });
              }
              for (const p of pendingCellLabel?.(g.key, r.color) ?? []) {
                if (!out.some((e) => e.colorCardId === p.colorCardId)) out.push({ ...p, pending: true });
              }
              return out;
            };
            const entriesByGroup = new Map(materialGroups.map((g) => [g.key, entriesOf(g)]));
            const subRows = Math.max(1, ...materialGroups.map((g) => entriesByGroup.get(g.key)!.length));
            const materialCell = (g: (typeof materialGroups)[number], k: number) => {
              const entries = entriesByGroup.get(g.key)!;
              const e = entries[k];
              // An empty continuation sub-row (this material has fewer assignments than another one).
              if (k > 0 && !e) return <td key={g.key} className={td}><span className="flex h-6 items-center px-1.5 text-muted-foreground/60">—</span></td>;
              return (
                <td key={g.key} className={td} data-assignment={e ? e.label : undefined}>
                  <div className="flex h-6 w-full items-center">
                    <button
                      type="button" disabled={readOnly || !r.color.trim()}
                      title={!r.color.trim() ? "Enter a Color for this row first"
                        : e?.pending ? `${e.label} matches the Production Color ${r.color.trim()} — mapped automatically when you Save the Work Order. Click to choose a different Material Color.`
                        : `Choose Material Color for ${g.materialLabel}`}
                      onClick={() => onOpenColorLookup?.(g.key, r.color)}
                      className="flex h-6 min-w-0 flex-1 items-center gap-1 px-1.5 text-[11.5px] hover:bg-accent disabled:cursor-not-allowed disabled:hover:bg-transparent"
                    >
                      <Search className="h-3 w-3 shrink-0 text-muted-foreground" />
                      {e?.pending
                        ? <span className="truncate italic text-muted-foreground" data-pending-mapping="true">{e.label} <span className="text-[10px]">(pending)</span></span>
                        : <span className="truncate">{e ? e.label : "Select..."}</span>}
                    </button>
                  </div>
                </td>
              );
            };
            const span = subRows > 1 ? subRows : undefined;
            return (
            <Fragment key={r.id}>
            <tr data-production-row={r.color.trim() || undefined}>
              <td className={td} rowSpan={span}><input className={cellInput} value={r.color} disabled={readOnly} onChange={(e) => setQtyRows((rs) => rs.map((x) => x.id === r.id ? { ...x, color: e.target.value } : x))} /></td>
              <td className={td} rowSpan={span}><span className="flex h-6 items-center px-1.5 truncate text-muted-foreground">{styleRow?.customerOrderNo || "—"}</span></td>
              <td className={td} rowSpan={span}><span className="flex h-6 items-center px-1.5 truncate text-muted-foreground">{styleRow?.partOrderNo || "—"}</span></td>
              <td className={td} rowSpan={span}><span className="flex h-6 items-center px-1.5 truncate text-muted-foreground">{styleRow?.explanation || "—"}</span></td>
              <td className={td} rowSpan={span}><span className="flex h-6 items-center px-1.5 truncate text-muted-foreground">{styleRow?.shipmentDate || "—"}</span></td>
              <td className={td} rowSpan={span}><input type="number" min={0} className={`${cellInput} text-right font-mono`} value={r.price} disabled={readOnly} onChange={(e) => setQtyRows((rs) => rs.map((x) => x.id === r.id ? { ...x, price: normalizeNonNegative(e.target.value) } : x))} /></td>
              <td className={td} rowSpan={span}><input type="number" min={0} className={`${cellInput} text-right font-mono`} value={r.surplus} disabled={readOnly} onChange={(e) => setQtyRows((rs) => rs.map((x) => x.id === r.id ? { ...x, surplus: normalizeNonNegative(e.target.value) } : x))} /></td>
              <td className={td} rowSpan={span}><input className={cellInput} value={r.lot} disabled={readOnly} onChange={(e) => setQtyRows((rs) => rs.map((x) => x.id === r.id ? { ...x, lot: e.target.value } : x))} /></td>
              {materialGroups.map((g) => materialCell(g, 0))}
              {selectedSizes.map((s) => (
                <td key={s} className={td} rowSpan={span}>
                  {/* EditableGridInput (the shared editable-cell control every other numeric grid
                      in this app already renders through, e.g. bom-tab.tsx) instead of a raw
                      <input type="number"> with parseFloat() forced on every keystroke -- that
                      pattern is what let a fast edit sequence (select-all, delete, retype) produce
                      a DOM value out of sync with what actually gets typed. This keeps the RAW
                      string in qtyRows while editing; num()/round() below already coerce a string
                      or a number identically wherever a size value is actually read. */}
                  <EditableGridInput
                    type="number" align="right" className={cellInput} value={r.sizes[s] ?? ""} disabled={readOnly} nonNegative
                    onChange={(v) => setQtyRows((rs) => rs.map((x) => x.id === r.id ? { ...x, sizes: { ...x.sizes, [s]: v } } : x))}
                  />
                </td>
              ))}
              <td className={td} rowSpan={span}><span className="flex h-6 items-center justify-end px-1.5 font-mono">{rowTotal(r)}</span></td>
              <td className={`${td} text-center`} rowSpan={span}>
                <Button
                  variant="outline" size="sm" className="h-6 px-2 text-[10.5px]"
                  disabled={!r.color.trim()} title={!r.color.trim() ? "Enter a Color for this row first" : `Open Cutting Card for ${r.color}`}
                  onClick={() => onOpenCutting?.(r)}
                >
                  Cutting
                </Button>
              </td>
              <td className={`${td} text-center`} rowSpan={span}><Button variant="ghost" size="icon" className="h-6 w-6" disabled={readOnly} onClick={() => setQtyRows((rs) => rs.filter((x) => x.id !== r.id))}><Trash2 className="h-3 w-3 text-muted-foreground" /></Button></td>
            </tr>
            {/* Further Material Color assignments of THIS Production Color (e.g. F2's 2nd colour) — one per sub-row. */}
            {Array.from({ length: subRows - 1 }, (_, i) => (
              <tr key={`${r.id}:${i + 1}`} data-assignment-row={r.color.trim()} title={`More Material Colors for ${r.color.trim()} (same Production Color)`}>
                {materialGroups.map((g) => materialCell(g, i + 1))}
              </tr>
            ))}
            </Fragment>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="bg-muted/40 font-medium">
            <td className={td} colSpan={7 + materialGroups.length}><span className="flex h-6 items-center px-1.5">Total Lots: {totalLots}</span></td>
            <td className={td} />
            {selectedSizes.map((s) => (
              <td key={s} className={td}>
                <span className="flex h-6 items-center justify-end px-1.5 font-mono">{round(qtyRows.reduce((sum, r) => sum + num(r.sizes[s]), 0), "quantity")}</span>
              </td>
            ))}
            <td className={td}><span className="flex h-6 items-center justify-end px-1.5 font-mono">{grandTotal}</span></td>
            <td className={td} />
            <td className={td} />
          </tr>
        </tfoot>
      </table>
      <Button variant="outline" size="sm" className="m-1.5 h-6 text-[11px]" disabled={readOnly} onClick={() => setQtyRows((rs) => [...rs, blankQtyRow()])}><Plus className="h-3 w-3 mr-1" />Add Color</Button>
    </div>
  );
}

// Color/Size Barcode — read-only, derived from the same per-Color Lot value entered in C/S
// Details (MA_WorkOrderItemVariant.Barcode has one real value per row; the underlying schema
// can't hold a second independent "per-cell" barcode without a new column, so this view shows
// the same value repeated across the same selected sizes rather than inventing a second field).
function LotByColorGrid({ readOnly, qtyRows, setQtyRows, selectedSizes }: {
  readOnly: boolean; qtyRows: QtyRow[]; setQtyRows: (fn: (rs: QtyRow[]) => QtyRow[]) => void; selectedSizes: string[];
}) {
  const th = "border-r border-border/70 bg-slate-700 dark:bg-slate-800 px-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-white h-6 whitespace-nowrap";
  const td = "border-r border-b border-border/50 p-0";
  const cellInput = "h-6 w-full bg-transparent px-1.5 text-[11.5px] outline-none focus:bg-accent/50 focus:rounded-sm disabled:cursor-not-allowed";
  if (!selectedSizes.length) return <p className="text-[11.5px] text-muted-foreground">No sizes selected.</p>;
  return (
    <div className="rounded-md border overflow-x-auto">
      <table className="w-full min-w-[600px] table-fixed border-collapse text-[11.5px]">
        <thead><tr className="bg-slate-700 hover:bg-slate-700 dark:bg-slate-800 dark:hover:bg-slate-800 [&>th]:text-white">
          <th className={th} style={{ width: 160 }}>Color</th>
          <th className={th} style={{ width: 120 }}>Lot</th>
          {selectedSizes.map((s) => <th key={s} className={`${th} text-right`} style={{ width: 80 }}>{s}</th>)}
        </tr></thead>
        <tbody>
          {qtyRows.map((r) => (
            <tr key={r.id}>
              <td className={td}><span className="flex h-6 items-center px-1.5 truncate">{r.color || "—"}</span></td>
              <td className={td}><input className={cellInput} value={r.lot} disabled={readOnly} onChange={(e) => setQtyRows((rs) => rs.map((x) => x.id === r.id ? { ...x, lot: e.target.value } : x))} /></td>
              {selectedSizes.map((s) => (
                <td key={s} className={td}><span className="flex h-6 items-center justify-end px-1.5 font-mono text-muted-foreground">{r.lot || "—"}</span></td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="p-1.5 text-[10.5px] text-muted-foreground">Same Lot value as C/S Details, shown per selected size — MA_WorkOrderItemVariant.Barcode holds one value per Color, not per Color+Size cell.</p>
    </div>
  );
}

function QtySurplusGrid({ readOnly, qtyRows, setQtyRows }: { readOnly: boolean; qtyRows: QtyRow[]; setQtyRows: (fn: (rs: QtyRow[]) => QtyRow[]) => void }) {
  const th = "border-r border-border/70 bg-slate-700 dark:bg-slate-800 px-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-white h-6";
  const td = "border-r border-b border-border/50 p-0";
  const cellInput = "h-6 w-full bg-transparent px-1.5 text-[11.5px] outline-none focus:bg-accent/50 focus:rounded-sm disabled:cursor-not-allowed";
  return (
    <div className="rounded-md border overflow-x-auto">
      <table className="w-full min-w-[400px] table-fixed border-collapse text-[11.5px]">
        <thead><tr className="bg-slate-700 hover:bg-slate-700 dark:bg-slate-800 dark:hover:bg-slate-800 [&>th]:text-white"><th className={th} style={{ width: 200 }}>Color</th><th className={`${th} text-right`} style={{ width: 140 }}>Cutting/Mfg Surplus</th></tr></thead>
        <tbody>
          {qtyRows.map((r) => (
            <tr key={r.id}>
              <td className={td}><span className="flex h-6 items-center px-1.5">{r.color || "—"}</span></td>
              <td className={td}><input type="number" min={0} className={`${cellInput} text-right font-mono`} value={r.surplus} disabled={readOnly} onChange={(e) => setQtyRows((rs) => rs.map((x) => x.id === r.id ? { ...x, surplus: normalizeNonNegative(e.target.value) } : x))} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="p-1.5 text-[10.5px] text-muted-foreground">Stored via MA_WorkOrderItemVariant.AdditionalQuantity (one value per Color, applied across its Size cells).</p>
    </div>
  );
}

// Will Cut Qty — read-only, derived from C/S Details' own per-Color/Size Quantity cells and the
// Detail tab's "Extra Cutting %" (MA_WorkOrder.Quantity2). Every size is rounded UP independently
// (Math.ceil) per the task's own formula/rule — never the row/grand total computed first and
// rounded after — so this grid's own Total column and footer Grand Total are sums of already-
// rounded per-size values, matching exactly what Requirements Calculate consumes server-side
// (fabric-yarn-requirements.service.ts's own willBeCutQty()). Read-only and purely derived: it has
// no backing column of its own (none exists on MA_WorkOrderItemVariant for a per-size cut qty) and
// never overwrites the original Quantity entered on C/S Details.
function WillCutQtyGrid({ qtyRows, selectedSizes, extraCuttingPercent }: {
  qtyRows: QtyRow[]; selectedSizes: string[]; extraCuttingPercent: number;
}) {
  const th = "border-r border-border/70 bg-slate-700 dark:bg-slate-800 px-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-white h-6 whitespace-nowrap";
  const td = "border-r border-b border-border/50 p-0";
  if (!selectedSizes.length) return <p className="text-[11.5px] text-muted-foreground">No sizes selected.</p>;
  const rowCut = (r: QtyRow) => selectedSizes.map((s) => willBeCutQty(num(r.sizes[s]), extraCuttingPercent));
  const rowTotal = (r: QtyRow) => rowCut(r).reduce((s, v) => s + v, 0);
  const grandTotal = qtyRows.reduce((s, r) => s + rowTotal(r), 0);
  return (
    <div className="space-y-1.5">
      <p className="text-[11px] text-muted-foreground">
        Extra Cutting: <span className="font-mono font-medium text-foreground">{extraCuttingPercent}%</span> — WillBeCut = Math.ceil(Qty × (1 + {extraCuttingPercent}/100)), rounded up per size.
      </p>
      <div className="rounded-md border overflow-x-auto">
        <table className="w-full min-w-[900px] table-fixed border-collapse text-[11.5px]">
          <thead><tr className="bg-slate-700 hover:bg-slate-700 dark:bg-slate-800 dark:hover:bg-slate-800 [&>th]:text-white">
            <th className={th} style={{ width: 160 }}>Color</th>
            {selectedSizes.map((s) => <th key={s} className={`${th} text-right`} style={{ width: 80 }}>{s}</th>)}
            <th className={`${th} text-right`} style={{ width: 100 }}>Total</th>
          </tr></thead>
          <tbody>
            {qtyRows.map((r) => {
              const cut = rowCut(r);
              return (
                <tr key={r.id}>
                  <td className={td}><span className="flex h-6 items-center px-1.5 truncate">{r.color || "—"}</span></td>
                  {selectedSizes.map((s, i) => (
                    <td key={s} className={td}><span className="flex h-6 items-center justify-end px-1.5 font-mono">{cut[i]}</span></td>
                  ))}
                  <td className={td}><span className="flex h-6 items-center justify-end px-1.5 font-mono font-medium">{rowTotal(r)}</span></td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="bg-muted/40 font-medium">
              <td className={td} colSpan={selectedSizes.length + 1}><span className="flex h-6 items-center px-1.5">Grand Total (Will Be Cut)</span></td>
              <td className={td}><span className="flex h-6 items-center justify-end px-1.5 font-mono">{grandTotal}</span></td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="text-[10.5px] text-muted-foreground">Derived display only — original Quantity on C/S Details is never overwritten. This is the exact quantity Fabric/Trim/Yarn Requirements Calculate uses.</p>
    </div>
  );
}

