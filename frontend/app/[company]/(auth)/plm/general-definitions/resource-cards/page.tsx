"use client";

// Resource Cards — list of the legacy resource master (MA_Resource, chosen by the user 2026-12-01), laid out
// like the Current Accounts list: icon + title + count badge, "Search by code or explanation...", Refresh and
// "+ Create New", then the shared WorklistTable + ListPager (server-side search / sort / paging, horizontal
// scroll, row selection). A row (click / Enter) opens its card in its own workspace tab
// (/plm/general-definitions/resource-cards/card?id=…); "+ Create New" opens a blank card. The card announces
// every save / delete, and this list reloads. Replaces the earlier dialog screen on the PLM ResourceCard model.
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
import { legacyErpApi, type PageRequest } from "@/lib/nexuscore-api";
import { useServerPaging } from "@/hooks/legacy-erp/use-server-paging";
import { ListPager } from "@/components/legacy-erp/list-pager";
import { WorklistTable, type WorklistTableColumn } from "@/components/legacy-erp/worklist-table";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { Search, RefreshCw, Plus, Pencil, Trash2, Cpu, SearchX, AlertTriangle } from "lucide-react";
import { RESOURCE_CARDS_CHANGED_EVENT, notifyResourceCardsChanged, resourceCardHref } from "./_lib/resource-card-events";

type Row = {
  id: number; code: string; explanation: string | null; resourceTypeName: string | null; employeeCode?: string | null; employeeName?: string | null;
  departmentCode?: string | null; departmentName?: string | null; inUse: boolean; readOnly?: boolean;
  employeeCardCode?: string | null; employeeCardName?: string | null; departmentCardCode?: string | null; departmentCardName?: string | null;
};

const dash = <span className="text-muted-foreground">—</span>;

export default function ResourceCardsListPage() {
  const router = useRouter();
  const [rows, setRows] = useState<Row[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [searched, setSearched] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Row | null>(null);
  const paging = useServerPaging({ defaultSortBy: "code", defaultSortDir: "asc" });

  // Server-side search / sort / paging. A failed request is an error with Retry — never an empty list.
  const load = async (term?: string, req: PageRequest = paging.request) => {
    setStatus("loading");
    setError("");
    try {
      const r: any = await legacyErpApi.resourceCards.list(term, req);
      setRows(paging.take(r));
      setStatus("ready");
    } catch (e: any) {
      setRows([]);
      setError(e?.message || "Request failed");
      setStatus("error");
    } finally {
      setSearched(!!term);
    }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  paging.reloadRef.current = () => void load(search.trim() || undefined);
  // A card (another tab) was saved or deleted → reload with the current search / page.
  useEffect(() => {
    const onChanged = () => paging.reloadRef.current?.();
    window.addEventListener(RESOURCE_CARDS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(RESOURCE_CARDS_CHANGED_EVENT, onChanged);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const doSearch = () => void load(search.trim() || undefined, paging.firstPage());
  const refresh = () => { setSearch(""); void load(undefined, paging.firstPage()); };
  const createNew = () => navigateOrOpenTab(router, resourceCardHref());
  const open = (row: Row) => navigateOrOpenTab(router, resourceCardHref(row.id));

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await legacyErpApi.resourceCards.delete(deleteTarget.id);
      toast.success("Resource card deleted");
      setDeleteTarget(null);
      notifyResourceCardsChanged();
    } catch (e: any) {
      toast.error(e?.message || "Failed to delete");
    }
  };

  const columns: WorklistTableColumn<Row>[] = useMemo(() => [
    { key: "code", label: "Code", sortable: true, defaultWidth: 150, render: (r) => <span className="rounded-md bg-muted/60 px-2 py-1 font-mono text-xs">{r.code}</span> },
    { key: "explanation", label: "Resource Explanation", sortable: true, defaultWidth: 280, render: (r) => <span className="font-medium">{r.explanation}</span> },
    { key: "resourceType", label: "Resource Type", sortable: true, defaultWidth: 140, render: (r) => r.resourceTypeName || dash },
    // Employee / Department Cards; an older legacy link is shown when that is all a row has.
    { key: "employee", label: "Employee", sortable: true, defaultWidth: 220, render: (r) => (r.employeeCardCode ? `${r.employeeCardCode} — ${r.employeeCardName ?? ""}` : r.employeeCode ? `${r.employeeCode} — ${r.employeeName ?? ""}` : dash) },
    { key: "department", label: "Department", sortable: true, defaultWidth: 220, render: (r) => (r.departmentCardCode ? `${r.departmentCardCode} — ${r.departmentCardName ?? ""}` : r.departmentCode ? `${r.departmentCode} — ${r.departmentName ?? ""}` : dash) },
    { key: "inUse", label: "In Use", sortable: true, align: "center", defaultWidth: 90, render: (r) => (r.inUse ? <Badge variant="secondary" className="text-[11px]">Yes</Badge> : <span className="text-xs text-muted-foreground">No</span>) },
  ], []);

  const actions = (row: Row): RowAction[] => [
    { key: "open", label: "Open", icon: Pencil, onSelect: () => open(row) },
    { key: "delete", label: "Delete", icon: Trash2, onSelect: () => setDeleteTarget(row), destructive: true, separatorBefore: true, disabled: row.readOnly },
  ];
  const wrapRow = (row: Row, el: React.ReactNode) => {
    if (!isValidElement(el)) return el;
    const i = rows.indexOf(row);
    const withNav = cloneElement(el as React.ReactElement<any>, {
      tabIndex: 0,
      "data-resource-id": row.id,
      onFocus: () => setSelected(row.id),
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const next = rows[i + (e.key === "ArrowDown" ? 1 : -1)];
          if (next) setSelected(next.id);
        } else if (e.key === "Enter") { e.preventDefault(); open(row); }
      },
      className: cn((el as React.ReactElement<any>).props.className, "cursor-pointer", selected === row.id && "bg-selected hover:bg-selected-hover"),
    });
    return <RowContextMenu key={row.id} actions={actions(row)}>{withNav}</RowContextMenu>;
  };

  const emptyState = status === "error" ? (
    <Empty data-list-state="error">
      <EmptyHeader>
        <EmptyMedia variant="icon"><AlertTriangle className="text-destructive" /></EmptyMedia>
        <EmptyTitle>Couldn&apos;t load resource cards</EmptyTitle>
        <EmptyDescription role="alert">{error}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent><Button size="sm" variant="outline" onClick={() => paging.reloadRef.current?.()}><RefreshCw className="h-3.5 w-3.5 mr-2" />Retry</Button></EmptyContent>
    </Empty>
  ) : searched ? (
    <Empty data-list-state="no-match">
      <EmptyHeader>
        <EmptyMedia variant="icon"><SearchX /></EmptyMedia>
        <EmptyTitle>Record not found</EmptyTitle>
        <EmptyDescription>No resource card matches that code or explanation.</EmptyDescription>
      </EmptyHeader>
    </Empty>
  ) : (
    <Empty data-list-state="empty">
      <EmptyHeader>
        <EmptyMedia variant="icon"><Cpu /></EmptyMedia>
        <EmptyTitle>No resource cards yet</EmptyTitle>
        <EmptyDescription>Click &quot;Create New&quot; to add your first Resource Card.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent><Button size="sm" onClick={createNew}><Plus className="h-3.5 w-3.5 mr-2" />Create New</Button></EmptyContent>
    </Empty>
  );

  return (
    <div className="mx-auto max-w-[1600px] space-y-5 p-6 lg:p-8" data-resource-cards-list data-list-status={status}>
      <div className="flex flex-col gap-4 border-b pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex items-center gap-4">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary/15 to-primary/5 ring-1 ring-primary/10">
            <Cpu className="h-5 w-5 text-primary" />
          </div>
          <div>
            <h1 className="text-lg font-semibold leading-tight tracking-tight">Resource Cards</h1>
            <div className="mt-0.5 flex items-center gap-2">
              <p className="text-xs text-muted-foreground">Employees, vehicles and machines used for planning</p>
              {status === "ready" && (
                <Badge variant="secondary" className="h-5 text-[11px] font-normal" data-record-count={paging.total}>
                  {paging.total.toLocaleString()} {paging.total === 1 ? "record" : "records"}
                </Badge>
              )}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <InputGroup className="h-9 w-72 shrink-0">
            <InputGroupAddon><Search className="h-3.5 w-3.5 text-muted-foreground" /></InputGroupAddon>
            <InputGroupInput placeholder="Search by code or explanation..." aria-label="Search resource cards" value={search}
              onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.key === "Enter" && doSearch()} className="text-sm" />
          </InputGroup>
          <Button variant="outline" size="sm" onClick={refresh} title="Refresh" aria-label="Refresh"><RefreshCw className="h-3.5 w-3.5" /></Button>
          <div className="hidden h-6 w-px bg-border sm:block" />
          <Button size="sm" onClick={createNew}><Plus className="h-3.5 w-3.5 mr-2" />Create New</Button>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border shadow-sm">
        <WorklistTable
          columns={columns}
          rows={rows}
          storageKey="resourceCardsList"
          getRowKey={(r) => r.id}
          loading={status === "loading"}
          sortKey={paging.sortBy}
          sortDir={paging.sortDir}
          onSort={(k) => paging.toggleSort(k)}
          onRowClick={(r) => open(r)}
          wrapRow={wrapRow}
          renderRowActions={(r) => <span onClick={(e) => e.stopPropagation()}><RowActionsMenu actions={actions(r)} className="opacity-60 group-hover:opacity-100 transition-opacity" /></span>}
          emptyState={emptyState}
        />
        <ListPager paging={paging} loading={status === "loading"} />
      </div>

      <AlertDialog open={!!deleteTarget} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Resource Card</AlertDialogTitle>
            <AlertDialogDescription>Delete resource {deleteTarget?.code} — {deleteTarget?.explanation}? A resource still used elsewhere can&apos;t be deleted.</AlertDialogDescription>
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
