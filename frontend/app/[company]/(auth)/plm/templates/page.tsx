"use client";

// PLM Templates — the list of the company's saved templates, laid out exactly like the Current Accounts list
// (legacy-erp/current-accounts-list): icon + title + record-count badge, "Search by No or Name...", Refresh and
// "+ Create New" on the right, then the shared WorklistTable + ListPager grid (sortable, resizable, horizontally
// scrolling columns, rows per page, "Showing x–y of n").
//
// Data: GET plm/templates (plmApi.templates.list) — the server scopes it to the signed-in user's company and
// branch (plm-definitions.service.ts listTemplates); nothing is hardcoded here. The API returns the whole
// (small) list, so search / sort / paging run on it in the browser, through the same paging state and
// footer the server-paged lists use.
//
// Opening a row or "+ Create New" opens the existing template form (/plm/templates/editor) in its own
// workspace tab; the form tells this list to reload after every Save / Duplicate / Delete.
import { cloneElement, isValidElement, useEffect, useMemo, useState } from "react";
import { useRouter } from "@/lib/app-navigation";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Badge } from "@/components/ui/badge";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription, EmptyContent } from "@/components/ui/empty";
import { RowContextMenu, RowActionsMenu, type RowAction } from "@/components/legacy-erp/row-actions";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { plmApi } from "@/lib/nexuscore-api";
import { useServerPaging, type ServerPaging } from "@/hooks/legacy-erp/use-server-paging";
import { ListPager } from "@/components/legacy-erp/list-pager";
import { WorklistTable, type WorklistTableColumn } from "@/components/legacy-erp/worklist-table";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { Search, RefreshCw, Plus, Pencil, Trash2, LayoutTemplate, SearchX, AlertTriangle } from "lucide-react";
import { PLM_TEMPLATES_CHANGED_EVENT, notifyTemplatesChanged, templateEditorHref } from "./_lib/template-events";

type SortKey = "code" | "name" | "description";
type Template = { id: string; code?: string | null; name?: string | null; description?: string | null };

const text = (v: unknown) => String(v ?? "").toLowerCase();

export default function PlmTemplatesListPage() {
  const router = useRouter();
  const [all, setAll] = useState<Template[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [selectedRowKey, setSelectedRowKey] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Template | null>(null);
  const paging = useServerPaging({ defaultSortBy: "code", defaultSortDir: "asc" });

  // A failed request is an error state (with Retry) — never shown as an empty list.
  const load = async () => {
    setStatus("loading");
    setError("");
    try {
      const r: any = await plmApi.templates.list({});
      setAll(Array.isArray(r) ? r : r?.data || []);
      setStatus("ready");
    } catch (e: any) {
      setAll([]);
      setError(e?.message || "Request failed");
      setStatus("error");
    }
  };

  useEffect(() => { void load(); }, []);
  // The template form (another tab) saved / duplicated / deleted a template → show it now.
  useEffect(() => {
    const onChanged = () => { void load(); };
    window.addEventListener(PLM_TEMPLATES_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(PLM_TEMPLATES_CHANGED_EVENT, onChanged);
  }, []);

  const term = search.trim().toLowerCase();
  const matching = useMemo(() => {
    const list = term ? all.filter((t) => text(t.code).includes(term) || text(t.name).includes(term)) : all;
    const key = (paging.sortBy as SortKey) || "code";
    const dir = paging.sortDir === "desc" ? -1 : 1;
    return [...list].sort((a, b) => dir * text(a[key]).localeCompare(text(b[key]), undefined, { numeric: true }));
  }, [all, term, paging.sortBy, paging.sortDir]);

  // The shared pager, fed from the list in hand (same footer and page sizes as Current Accounts).
  const pageCount = Math.max(1, Math.ceil(matching.length / paging.pageSize));
  const page = Math.min(paging.page, pageCount);
  const pager: ServerPaging = { ...paging, page, total: matching.length, pageCount };
  const rows = matching.slice((page - 1) * paging.pageSize, page * paging.pageSize);

  const onSearchChange = (v: string) => { setSearch(v); paging.firstPage(); };
  const refresh = () => { setSearch(""); paging.firstPage(); void load(); };

  const createNew = () => navigateOrOpenTab(router, templateEditorHref());
  const open = (row: Template) => navigateOrOpenTab(router, templateEditorHref(row.id));

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await plmApi.templates.delete(deleteTarget.id);
      toast.success("Template deleted");
      setDeleteTarget(null);
      notifyTemplatesChanged();
    } catch (e: any) {
      toast.error(e?.message || "Failed to delete");
    }
  };

  const columns: WorklistTableColumn<Template>[] = useMemo(() => [
    {
      key: "code", label: "No", sortable: true, defaultWidth: 200,
      render: (row) => row.code
        ? <span className="rounded-md bg-muted/60 px-2 py-1 font-mono text-xs">{row.code}</span>
        : <span className="text-xs text-muted-foreground">(no code)</span>,
    },
    { key: "name", label: "Name", sortable: true, defaultWidth: 320, render: (row) => <span className="font-medium">{row.name}</span> },
    { key: "description", label: "Description", sortable: true, defaultWidth: 480, render: (row) => row.description || <span className="text-muted-foreground">—</span> },
  ], []);

  const getRowActions = (row: Template): RowAction[] => [
    { key: "open", label: "Open", icon: Pencil, onSelect: () => open(row) },
    { key: "delete", label: "Delete", icon: Trash2, onSelect: () => setDeleteTarget(row), destructive: true, separatorBefore: true },
  ];

  const wrapRow = (row: Template, el: React.ReactNode) => {
    if (!isValidElement(el)) return el;
    const index = rows.indexOf(row);
    const withNav = cloneElement(el as React.ReactElement<any>, {
      tabIndex: 0,
      "data-template-id": row.id,
      onFocus: () => setSelectedRowKey(row.id),
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const next = rows[index + (e.key === "ArrowDown" ? 1 : -1)];
          if (next) setSelectedRowKey(next.id);
        } else if (e.key === "Enter") {
          e.preventDefault();
          open(row);
        }
      },
      className: cn((el as React.ReactElement<any>).props.className, "cursor-pointer", selectedRowKey === row.id && "bg-selected hover:bg-selected-hover"),
    });
    return <RowContextMenu key={row.id} actions={getRowActions(row)}>{withNav}</RowContextMenu>;
  };

  const emptyState = status === "error" ? (
    <Empty data-list-state="error">
      <EmptyHeader>
        <EmptyMedia variant="icon"><AlertTriangle className="text-destructive" /></EmptyMedia>
        <EmptyTitle>Couldn&apos;t load saved templates</EmptyTitle>
        <EmptyDescription role="alert">{error}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button size="sm" variant="outline" onClick={() => void load()}><RefreshCw className="h-3.5 w-3.5 mr-2" />Retry</Button>
      </EmptyContent>
    </Empty>
  ) : term && all.length ? (
    <Empty data-list-state="no-match">
      <EmptyHeader>
        <EmptyMedia variant="icon"><SearchX /></EmptyMedia>
        <EmptyTitle>No template matches &quot;{search.trim()}&quot;</EmptyTitle>
        <EmptyDescription>Search looks at the template No and Name.</EmptyDescription>
      </EmptyHeader>
    </Empty>
  ) : (
    <Empty data-list-state="empty">
      <EmptyHeader>
        <EmptyMedia variant="icon"><LayoutTemplate /></EmptyMedia>
        <EmptyTitle>No templates saved yet</EmptyTitle>
        <EmptyDescription>Click &quot;Create New&quot; to add your first PLM Template.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button size="sm" onClick={createNew}><Plus className="h-3.5 w-3.5 mr-2" />Create New</Button>
      </EmptyContent>
    </Empty>
  );

  return (
    <div className="mx-auto max-w-[1600px] space-y-5 p-6 lg:p-8" data-plm-templates-list data-list-status={status}>
      <div className="flex flex-col gap-4 border-b pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex items-center gap-4">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary/15 to-primary/5 ring-1 ring-primary/10">
            <LayoutTemplate className="h-5 w-5 text-primary" />
          </div>
          <div>
            <h1 className="text-lg font-semibold leading-tight tracking-tight">PLM Templates</h1>
            <div className="mt-0.5 flex items-center gap-2">
              <p className="text-xs text-muted-foreground">Sample development templates and their Detail activities</p>
              {status === "ready" && (
                <Badge variant="secondary" className="h-5 text-[11px] font-normal" data-template-count={all.length}>
                  {all.length.toLocaleString()} {all.length === 1 ? "template" : "templates"}
                </Badge>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <InputGroup className="h-9 w-72 shrink-0">
            <InputGroupAddon>
              <Search className="h-3.5 w-3.5 text-muted-foreground" />
            </InputGroupAddon>
            <InputGroupInput
              placeholder="Search by No or Name..."
              aria-label="Search templates"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              className="text-sm"
            />
          </InputGroup>
          <Button variant="outline" size="sm" onClick={refresh} title="Refresh" aria-label="Refresh">
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>
          <div className="hidden h-6 w-px bg-border sm:block" />
          <Button size="sm" onClick={createNew}>
            <Plus className="h-3.5 w-3.5 mr-2" />Create New
          </Button>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border shadow-sm">
        <WorklistTable
          columns={columns}
          rows={rows}
          storageKey="plmTemplatesList"
          getRowKey={(row) => row.id}
          loading={status === "loading"}
          sortKey={paging.sortBy}
          sortDir={paging.sortDir}
          onSort={(key) => paging.toggleSort(key)}
          onRowClick={(row) => open(row)}
          wrapRow={wrapRow}
          renderRowActions={(row) => (
            <span onClick={(e) => e.stopPropagation()}>
              <RowActionsMenu actions={getRowActions(row)} className="opacity-60 group-hover:opacity-100 transition-opacity" />
            </span>
          )}
          emptyState={emptyState}
        />
        <ListPager paging={pager} loading={status === "loading"} />
      </div>

      <AlertDialog open={!!deleteTarget} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete PLM Template</AlertDialogTitle>
            <AlertDialogDescription>Delete template {deleteTarget?.code || deleteTarget?.name} and its Detail rows?</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>No</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={confirmDelete}>Yes</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
