"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { ListOrdered, Plus, Save, Trash2 } from "lucide-react";
import { plmApi } from "@/lib/nexuscore-api";
import { useRecordDraft } from "@/hooks/use-record-draft";
import { DraftNotice } from "@/components/forms/draft-notice";
import { draftKey, readUiState, writeUiState } from "@/lib/drafts/record-drafts";
import { STYLE_CARD_ENTITY, styleCardDraftScope } from "./draft-scope";
import { getCurrentUser } from "@/lib/auth";
import { cn } from "@/lib/utils";
import { GridInput, uid, num } from "./grid-input";
import { CopyLineButton, insertCopyAfter } from "@/components/shared/copy-line-button";
import { useGridColumns } from "@/hooks/use-grid-columns";
import { ManageColumnsModal } from "@/components/shared/manage-columns-modal";

import { OptionSelect } from "@/components/ui/option-select";
type StudyLine = { id: string; processCardId: string; sequence: number; standardTime: number; resourceCardId: string; employeeCardId: string; notes: string };

// ---- Column resize/reorder/hide/persist — shared across every grid via useGridColumns,
// same pattern as bom-tab.tsx. storageKey "styleCardStudyGrid" is net-new (this tab never had
// column customization before).
type ColKey = "sequence" | "processCardId" | "standardTime" | "resourceCardId" | "employeeCardId" | "notes";
type ColumnDef = { key: ColKey; label: string; align?: "left" | "right" };
const COLUMNS: ColumnDef[] = [
  { key: "sequence", label: "Seq", align: "right" },
  { key: "processCardId", label: "Process" },
  { key: "standardTime", label: "Standard Time", align: "right" },
  { key: "resourceCardId", label: "Resource" },
  { key: "employeeCardId", label: "Employee" },
  { key: "notes", label: "Notes" },
];
const COLUMN_BY_KEY = new Map(COLUMNS.map((c) => [c.key, c]));
// Process identifies the line and always stays first & visible.
const FIXED_COLS: ColKey[] = ["processCardId"];
const DEFAULT_WIDTHS: Record<ColKey, number> = { sequence: 70, processCardId: 180, standardTime: 130, resourceCardId: 160, employeeCardId: 160, notes: 160 };
const MIN_WIDTHS: Record<ColKey, number> = { sequence: 60, processCardId: 140, standardTime: 100, resourceCardId: 120, employeeCardId: 120, notes: 120 };
const DEL_W = 64; // Copy Line + Delete

// Reused wholesale for Sample Card via the optional `sampleCardId` prop — StudyTemplateCard
// already carries two independent optional tag FKs (styleCardId/productCardId) coexisting on
// one model; sampleCardId is a third, same shape. The template/lines themselves are unchanged.
/** A study template's saved lines in grid shape. */
function linesOf(tpl: any): StudyLine[] {
  return (tpl?.lines || []).map((l: any) => ({
    id: l.id, processCardId: l.processCardId || "", sequence: l.sequence ?? 0, standardTime: num(l.standardTime),
    resourceCardId: l.resourceCardId || "", employeeCardId: l.employeeCardId || "", notes: l.notes || "",
  }));
}

export function StudyTab({ styleCardId, sampleCardId, card }: { styleCardId?: string; sampleCardId?: string; card: any; onReloadCard: () => void }) {
  const [templates, setTemplates] = useState<any[]>([]);
  const [templatesLoaded, setTemplatesLoaded] = useState(false);
  // The selected template is remembered per Style Card for this session (not unsaved data).
  const rememberSelection = !sampleCardId && !!styleCardId;
  const [selectedId, setSelectedId] = useState<string>(() => (rememberSelection ? readUiState(STYLE_CARD_ENTITY, styleCardId!, "study-template") : null) || "");
  const [lines, setLines] = useState<StudyLine[]>([]);
  useEffect(() => {
    if (rememberSelection && selectedId) writeUiState(STYLE_CARD_ENTITY, styleCardId!, "study-template", selectedId);
  }, [rememberSelection, styleCardId, selectedId]);
  // Unsaved lines are kept per Style Card AND template while the user is elsewhere (lib/drafts/record-drafts.ts);
  // a reload never overwrites them. Sample Card mode: no draft, as before.
  const scope = useMemo(
    () => (selectedId ? styleCardDraftScope(styleCardId, `study:${selectedId}`, !sampleCardId) : null),
    [styleCardId, sampleCardId, selectedId],
  );
  const server = useMemo(() => {
    if (!selectedId || !templatesLoaded) return null;
    return { key: scope ? draftKey(scope) : "", value: linesOf(templates.find((t) => t.id === selectedId)) };
  }, [scope, selectedId, templates, templatesLoaded]);
  const draft = useRecordDraft(scope, server, lines, setLines);
  const [processCards, setProcessCards] = useState<any[]>([]);
  const [resources, setResources] = useState<any[]>([]);
  const [employees, setEmployees] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");

  const load = async () => {
    setLoading(true);
    try {
      const [tpls, pc, rc, ec] = await Promise.all([
        plmApi.studyTemplates.list(sampleCardId ? { sampleCardId } : { styleCardId }),
        plmApi.processCards.list().catch(() => ({ data: [] })),
        plmApi.resources.list().catch(() => ({ data: [] })),
        plmApi.employees.list().catch(() => ({ data: [] })),
      ]);
      const list = Array.isArray(tpls) ? tpls : (tpls as any)?.data || [];
      setTemplates(list);
      setTemplatesLoaded(true);
      setProcessCards(Array.isArray(pc) ? pc : (pc as any)?.data || []);
      setResources(Array.isArray(rc) ? rc : (rc as any)?.data || []);
      setEmployees(Array.isArray(ec) ? ec : (ec as any)?.data || []);
      // Keep the selected (or remembered) template while it exists, else the first one.
      setSelectedId((cur) => (cur && list.some((t: any) => t.id === cur) ? cur : list[0]?.id ?? ""));
    } catch (e: any) {
      toast.error(e.message || "Failed to load study templates");
    } finally {
      setLoading(false);
    }
  };

  // The lines shown come from the selected template (or its unsaved draft) — see useRecordDraft above.
  const selectTemplate = (id: string) => setSelectedId(id);

  useEffect(() => { load(); }, [styleCardId, sampleCardId]);

  const createTemplate = async () => {
    if (!newName.trim()) return toast.error("Name required");
    setCreating(true);
    try {
      const user = getCurrentUser();
      const tpl: any = await plmApi.studyTemplates.create(
        sampleCardId ? { name: newName, sampleCardId, branchId: user?.branchId } : { name: newName, styleCardId, branchId: user?.branchId },
      );
      toast.success("Study template created");
      setNewName("");
      await load();
      selectTemplate(tpl.id);
    } catch (e: any) {
      toast.error(e.message || "Failed to create template");
    } finally {
      setCreating(false);
    }
  };

  const update = (id: string, patch: Partial<StudyLine>) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  const addLine = () => setLines((ls) => [...ls, { id: uid(), processCardId: "", sequence: ls.length + 1, standardTime: 0, resourceCardId: "", employeeCardId: "", notes: "" }]);
  const removeLine = (id: string) => setLines((ls) => ls.filter((l) => l.id !== id));
  // Copy Line: the line's values as a new line. Fresh client id — save() recreates every line under the
  // id it sends, so the copy must never reuse the original's.
  const copyLine = (id: string) => setLines((ls) => { const i = ls.findIndex((l) => l.id === id); return i < 0 ? ls : insertCopyAfter(ls, i, { ...ls[i], id: uid() }); });

  const save = async () => {
    if (!selectedId) return;
    const savedValue = lines; // what this save writes — edits made while it runs stay a draft
    setSaving(true);
    try {
      await plmApi.studyTemplates.upsertLines(selectedId, lines);
      toast.success("Study lines saved");
      draft.markSaved(savedValue);
      load();
    } catch (e: any) {
      toast.error(e.message || "Failed to save lines");
    } finally {
      setSaving(false);
    }
  };

  const gridColumnDefs = useMemo(
    () => COLUMNS.map((c) => ({ key: c.key, label: c.label, defaultWidth: DEFAULT_WIDTHS[c.key], minWidth: MIN_WIDTHS[c.key] })),
    [],
  );
  const gridColumns = useGridColumns<ColKey>({
    storageKey: sampleCardId ? "sampleCardStudyGrid" : "styleCardStudyGrid",
    columns: gridColumnDefs,
    fixedColumns: FIXED_COLS,
  });
  const displayColumnDefs = useMemo(
    () => gridColumns.displayColumnDefs.map((c) => COLUMN_BY_KEY.get(c.key)!),
    [gridColumns.displayColumnDefs],
  );
  const colWidths = gridColumns.colWidths;
  const startResize = gridColumns.startResize;
  const resetColumnWidth = gridColumns.resetWidth;
  const totalTableWidth = gridColumns.totalWidth(DEL_W);

  const renderCell = (l: StudyLine, key: ColKey) => {
    switch (key) {
      case "sequence":
        return <GridInput type="number" align="right" value={l.sequence} onChange={(v) => update(l.id, { sequence: parseInt(v) || 0 })} />;
      case "processCardId":
        return (
          <OptionSelect value={l.processCardId} onChange={(e) => update(l.id, { processCardId: e.target.value })} className="h-7 w-full text-xs bg-transparent outline-none rounded focus:bg-accent/50">
            <option value="">Select process</option>
            {processCards.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </OptionSelect>
        );
      case "standardTime":
        return <GridInput type="number" align="right" value={l.standardTime} onChange={(v) => update(l.id, { standardTime: parseFloat(v) || 0 })} />;
      case "resourceCardId":
        return (
          <OptionSelect value={l.resourceCardId} onChange={(e) => update(l.id, { resourceCardId: e.target.value })} className="h-7 w-full text-xs bg-transparent outline-none rounded focus:bg-accent/50">
            <option value="">—</option>
            {resources.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </OptionSelect>
        );
      case "employeeCardId":
        return (
          <OptionSelect value={l.employeeCardId} onChange={(e) => update(l.id, { employeeCardId: e.target.value })} className="h-7 w-full text-xs bg-transparent outline-none rounded focus:bg-accent/50">
            <option value="">—</option>
            {employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </OptionSelect>
        );
      case "notes":
        return <GridInput value={l.notes} onChange={(v) => update(l.id, { notes: v })} />;
      default:
        return null;
    }
  };

  if (loading) return <p className="text-sm text-muted-foreground py-8 text-center">Loading...</p>;

  return (
    <div className="space-y-3">
      <div className="rounded-md border p-3 flex items-end gap-3">
        {templates.length > 0 && (
          <div className="flex-1 space-y-1">
            <label className="text-xs text-muted-foreground">Study Template</label>
            <Select value={selectedId} onValueChange={(v) => selectTemplate(v)}>
              <SelectTrigger className="h-8 text-sm max-w-md"><SelectValue placeholder="Select template" /></SelectTrigger>
              <SelectContent>{templates.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        )}
        <div className="flex-1 space-y-1">
          <label className="text-xs text-muted-foreground">{templates.length ? "New Template Name" : "Create Study Template"}</label>
          <div className="flex gap-1.5">
            <Input className="h-8 text-sm" placeholder="e.g. Sewing Study" value={newName} onChange={(e) => setNewName(e.target.value)} />
            <Button variant="outline" size="sm" className="h-8 shrink-0" onClick={createTemplate} disabled={creating}><Plus className="h-3.5 w-3.5 mr-1" />Create</Button>
          </div>
        </div>
      </div>

      {selectedId && (
        <div>
          <div className="flex items-center justify-end gap-2 mb-1.5">
            {scope && <DraftNotice draft={draft} />}
            <Button variant="outline" size="sm" className="h-7 px-2.5 text-[13px]" onClick={gridColumns.manageColumns.openModal}>
              <ListOrdered className="h-3.5 w-3.5 mr-1" />Manage Columns
            </Button>
            <Button size="sm" onClick={save} disabled={saving}><Save className="h-4 w-4 mr-1" />{saving ? "Saving..." : "Save"}</Button>
          </div>
          <div className="rounded-md border overflow-x-auto">
            <Table className="table-fixed" style={{ width: totalTableWidth, minWidth: "100%" }}>
              <colgroup>
                {displayColumnDefs.map((col) => <col key={col.key} style={{ width: colWidths[col.key] }} />)}
                <col style={{ width: DEL_W }} />
              </colgroup>
              <TableHeader>
                <TableRow className="bg-slate-700 hover:bg-slate-700 dark:bg-slate-800 dark:hover:bg-slate-800 [&>th]:text-white [&>th]:border-r [&>th]:text-[11px] [&>th]:h-8 [&>th]:whitespace-nowrap">
                  {displayColumnDefs.map((col) => {
                    const fixed = FIXED_COLS.includes(col.key);
                    return (
                      <TableHead
                        key={col.key}
                        className={cn("relative p-0", gridColumns.dragOverColumn === col.key && "bg-primary/15")}
                        onDragOver={gridColumns.getHeaderDragProps(col.key).onDragOver}
                        onDrop={gridColumns.getHeaderDragProps(col.key).onDrop}
                      >
                        <span
                          title={col.label}
                          draggable={!fixed}
                          onDragStart={gridColumns.getHeaderDragProps(col.key).onDragStart}
                          onDragEnd={gridColumns.getHeaderDragProps(col.key).onDragEnd}
                          className={cn(
                            "flex h-8 w-full min-w-0 items-center truncate px-2",
                            col.align === "right" ? "justify-end" : "justify-start",
                            !fixed && "cursor-grab active:cursor-grabbing",
                          )}
                        >
                          {col.label}
                        </span>
                        <div
                          className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize hover:bg-white/40"
                          onMouseDown={startResize(col.key)}
                          onDoubleClick={() => resetColumnWidth(col.key)}
                          title="Drag to resize · double-click to reset width"
                          aria-hidden="true"
                        />
                      </TableHead>
                    );
                  })}
                  <TableHead className="w-16"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {lines.map((l) => (
                  <TableRow key={l.id} className="[&>td]:border-r [&>td]:p-0">
                    {displayColumnDefs.map((col) => (
                      <TableCell key={col.key} className={col.key === "processCardId" || col.key === "resourceCardId" || col.key === "employeeCardId" ? "p-1" : undefined}>
                        {renderCell(l, col.key)}
                      </TableCell>
                    ))}
                    <TableCell className="p-0 text-center"><div className="flex items-center justify-center"><CopyLineButton onCopy={() => copyLine(l.id)} /><Button variant="ghost" size="icon" className="h-7 w-7" title="Delete" aria-label="Delete line" onClick={() => removeLine(l.id)}><Trash2 className="h-3.5 w-3.5 text-muted-foreground" /></Button></div></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <Button variant="outline" size="sm" className="mt-1.5 h-7 text-xs" onClick={addLine}><Plus className="h-3.5 w-3.5 mr-1" />Add Row</Button>
        </div>
      )}

      <ManageColumnsModal
        state={gridColumns.manageColumns}
        fixedColumns={FIXED_COLS}
        columns={gridColumnDefs}
        description="Show, hide and reorder columns. Process is required and always stays first."
      />
    </div>
  );
}
