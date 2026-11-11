"use client";

// Finance ERP › General Ledger › Cost Centers — the company's FI_CostCenter rows (CostCenterCode /
// CostCenterName / InUse), through the existing generic Master Lookup endpoints for the
// "cost-center" key (legacy-master-lookup.service.ts: list/create/update/soft-delete, company-scoped,
// `master-data` permissions; deletes refused while any record uses the cost center). FI_CostCenter
// has no Branch / Manager / Budget columns, so the screen shows only what the table holds.
// Opened with ?mode=lookup (from a Cost Center field's search icon, via useMasterLookupField) it is a
// selection screen: Select on an active row hands { id, code, name } back to that field.
import { useEffect, useState } from "react";
import { ColumnDef } from "@tanstack/react-table";
import { GitBranch, MousePointerClick, Pencil, Trash2, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { ModuleHeader } from "@/components/legacy-erp/module-header";
import { DataTable } from "@/components/shared/data-table/data-table";
import { StatusBadge } from "@/components/finance-erp/status-badge";
import { ConfirmDialog } from "@/components/finance-erp/confirm-dialog";
import { FormTextField, FormSelectField } from "@/components/forms/form-field";
import { legacyErpApi } from "@/lib/nexuscore-api";
import { useRouter } from "@/lib/app-navigation";
import { useWorkspaceSearchParams } from "@/hooks/use-workspace-search-params";
import { useWorkspaceStore } from "@/lib/store/workspace-store";
import { useWorkspaceLookupStore } from "@/lib/store/workspace-lookup-store";
import { useWorkspaceTabContext } from "@/components/layout/workspace/workspace-tab-context";
import { replaceWorkspaceUrl } from "@/lib/workspace/navigate";
import { resolveTabKey } from "@/lib/workspace/registry";
import { COST_CENTERS_PATH, COST_CENTER_KEY } from "@/lib/finance-erp/general-ledger/cost-centers";

interface CostCenter { id: number; code: string; name: string; active: boolean }
type Status = "Active" | "Inactive";
interface CostCenterForm { code: string; name: string; status: Status }

const EMPTY: CostCenterForm = { code: "", name: "", status: "Active" };
const toRow = (r: any): CostCenter => ({ id: Number(r.id), code: r.code ?? "", name: r.name ?? "", active: Number(r.active) === 1 || r.active === true });

export default function CostCentersPage() {
  const router = useRouter();
  const params = useWorkspaceSearchParams();
  const lookupMode = params.get("mode") === "lookup";
  const requestId = params.get("requestId") || undefined;
  const returnTab = params.get("returnTab") ? decodeURIComponent(params.get("returnTab")!) : undefined;
  const tabCtx = useWorkspaceTabContext();
  const closeTab = useWorkspaceStore((s) => s.closeTab);
  const activateTab = useWorkspaceStore((s) => s.activateTab);
  const resolveLookup = useWorkspaceLookupStore((s) => s.resolve);

  const [rows, setRows] = useState<CostCenter[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<CostCenterForm>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<CostCenter | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const r: any = await legacyErpApi.masterLookup.list(COST_CENTER_KEY);
      setRows((Array.isArray(r) ? r : []).map(toRow).sort((a, b) => a.code.localeCompare(b.code)));
    } catch (e: any) {
      toast.error(e?.message || "Failed to load cost centers");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, []);

  const openCreate = () => { setEditingId(null); setForm(EMPTY); setDialogOpen(true); };
  const openEdit = (r: CostCenter) => { setEditingId(r.id); setForm({ code: r.code, name: r.name, status: r.active ? "Active" : "Inactive" }); setDialogOpen(true); };

  const save = async () => {
    const code = form.code.trim();
    const name = form.name.trim();
    if (!code) return toast.error("Code is required");
    if (!name) return toast.error("Name is required");
    setSaving(true);
    try {
      if (editingId) {
        await legacyErpApi.masterLookup.update(COST_CENTER_KEY, editingId, { code, name, active: form.status === "Active" });
      } else {
        const created: any = await legacyErpApi.masterLookup.create(COST_CENTER_KEY, { code, name });
        // New rows are created active; an "Inactive" choice is applied right after.
        if (form.status === "Inactive" && created?.id) await legacyErpApi.masterLookup.update(COST_CENTER_KEY, Number(created.id), { code, name, active: false });
      }
      toast.success(editingId ? "Cost center updated" : "Cost center created");
      setDialogOpen(false);
      void load();
    } catch (e: any) {
      toast.error(e?.message || "Failed to save");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (r: CostCenter) => {
    try {
      await legacyErpApi.masterLookup.delete(COST_CENTER_KEY, r.id);
      toast.success("Cost center deleted");
      void load();
    } catch (e: any) {
      toast.error(e?.message || "Failed to delete");
    }
  };

  // --- Selection mode: hand the chosen cost center back to the field that opened this tab ---
  const closeSelf = () => {
    closeTab(tabCtx?.tabKey ?? COST_CENTERS_PATH);
    if (returnTab) {
      const [returnPath] = returnTab.split("?");
      activateTab(resolveTabKey(returnPath, returnTab));
      replaceWorkspaceUrl(router, returnTab);
    } else {
      router.back();
    }
  };
  const select = (r: CostCenter) => {
    if (!lookupMode || !requestId) return;
    if (!r.active) return toast.error("Inactive cost centers cannot be selected");
    resolveLookup(requestId, { id: r.id, code: r.code, name: r.name });
    closeSelf();
  };

  const columns: ColumnDef<CostCenter>[] = [
    { accessorKey: "code", header: "Code", cell: ({ row }) => <span className="font-mono text-xs">{row.original.code}</span> },
    {
      accessorKey: "name", header: "Name",
      // The search box filters this column; it matches the code as well as the name.
      filterFn: (row, _id, value) => {
        const q = String(value ?? "").trim().toLowerCase();
        return !q || row.original.name.toLowerCase().includes(q) || row.original.code.toLowerCase().includes(q);
      },
    },
    { id: "status", accessorFn: (r) => (r.active ? "Active" : "Inactive"), header: "Status", cell: ({ row }) => <StatusBadge status={row.original.active ? "Active" : "Inactive"} /> },
    {
      id: "actions", header: "Actions", enableHiding: false,
      cell: ({ row }) => (
        <div className="flex items-center gap-1">
          {lookupMode && (
            <Button variant="outline" size="sm" className="h-7 px-2 text-xs" disabled={!row.original.active} onClick={() => select(row.original)} title={row.original.active ? "Select" : "Inactive cost centers cannot be selected"}>
              <MousePointerClick className="mr-1 h-3.5 w-3.5" />Select
            </Button>
          )}
          <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => openEdit(row.original)} title="Edit"><Pencil className="h-3.5 w-3.5" /></Button>
          <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => setDeleteTarget(row.original)} title="Delete"><Trash2 className="h-3.5 w-3.5" /></Button>
        </div>
      ),
    },
  ];

  return (
    <div className="mx-auto max-w-[1400px] space-y-5 p-6 lg:p-8">
      <ModuleHeader icon={GitBranch} size="lg" title="Cost Centers" subtitle="Cost centers of this company, used on GL Receipt lines and other ERP documents" />

      {lookupMode && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm" data-testid="cc-lookup-bar">
          <span className="text-muted-foreground">Choose an active cost center with its Select button.</span>
          <Button variant="outline" size="sm" className="ml-auto h-7 px-2 text-xs" onClick={closeSelf}><XCircle className="mr-1 h-3.5 w-3.5" />Close</Button>
        </div>
      )}

      {loading && rows.length === 0 ? (
        <div className="py-10 text-center text-sm text-muted-foreground">Loading cost centers...</div>
      ) : (
        <DataTable columns={columns} data={rows} storageKey="financeCostCentersGrid" searchColumn="name" searchPlaceholder="Search cost centers..." onAddClick={openCreate} addLabel="Add Cost Center" />
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editingId ? "Edit Cost Center" : "Add Cost Center"}</DialogTitle><DialogDescription>Code and Name must be unique.</DialogDescription></DialogHeader>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormTextField label="Code *" value={form.code} onChange={(v) => setForm((f) => ({ ...f, code: v }))} />
            <FormTextField label="Name *" value={form.name} onChange={(v) => setForm((f) => ({ ...f, name: v }))} />
            <FormSelectField label="Status" value={form.status} onChange={(v) => setForm((f) => ({ ...f, status: v as Status }))} options={[{ value: "Active", label: "Active" }, { value: "Inactive", label: "Inactive" }]} />
          </div>
          <DialogFooter><Button variant="ghost" onClick={() => setDialogOpen(false)}>Cancel</Button><Button onClick={save} disabled={saving}>{saving ? "Saving..." : "Save"}</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        description={`Cost center ${deleteTarget?.code ?? ""} will be deleted. A cost center used on any record cannot be deleted — deactivate it instead.`}
        confirmLabel="Delete"
        onConfirm={() => { if (deleteTarget) void remove(deleteTarget); }}
      />
    </div>
  );
}
