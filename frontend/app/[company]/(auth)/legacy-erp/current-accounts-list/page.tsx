"use client";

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
import { legacyErpApi } from "@/lib/nexuscore-api";
import { useServerPaging } from "@/hooks/legacy-erp/use-server-paging";
import { ListPager } from "@/components/legacy-erp/list-pager";
import type { PageRequest } from "@/lib/nexuscore-api";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { navigateOrOpenTab, replaceWorkspaceUrl } from "@/lib/workspace/navigate";
import { useWorkspaceSearchParams } from "@/hooks/use-workspace-search-params";
import { useWorkspaceStore } from "@/lib/store/workspace-store";
import { useWorkspaceLookupStore } from "@/lib/store/workspace-lookup-store";
import { useWorkspaceTabContext } from "@/components/layout/workspace/workspace-tab-context";
import { Search, RefreshCw, Plus, Eye, Pencil, Trash2, Users, SearchX, MousePointerClick, XCircle } from "lucide-react";
import { formatCell } from "@/lib/legacy-erp/humanize";
import { STANDARD_WORKLIST_ID, type Worklist } from "@/lib/legacy-erp/worklist-types";
import { WorklistDesignModal } from "@/components/legacy-erp/worklist-design-modal";
import { WorklistBar } from "@/components/legacy-erp/worklist-bar";
import { useWorklist } from "@/hooks/legacy-erp/use-worklist";
import { WorklistTable, type WorklistTableColumn } from "@/components/legacy-erp/worklist-table";

import { resolveTabKey } from "@/lib/workspace/registry";
// Also doubles as the Current Account lookup for Purchase Order (and any other screen that
// needs it) — this same, unmodified manage screen gains a lookup mode (mode=lookup&
// requestId=&returnTab=), mirroring inventory-cards-list's / yarn-cards-list's own
// established manage-vs-lookup split, instead of building a second Current Account picker.
const CURRENT_ACCOUNTS_LIST_PATH = "/legacy-erp/current-accounts-list";

const fmt = (n: any) => Number(n ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Supplier/customer ledger amounts (account.service.ts list): null when the party has no posted
// entries (ledgerStatus "none") or the ledger isn't installed ("unavailable") — shown as such, never 0.00.
const LEDGER_NOTE: Record<string, string> = { none: "No posted transactions", unavailable: "Supplier/customer ledger not installed" };
const ledgerCell = (row: any, v: any, cls = "") =>
  row.ledgerStatus && row.ledgerStatus !== "posted"
    ? <span className="text-xs text-muted-foreground" title={LEDGER_NOTE[row.ledgerStatus] ?? ""}>—</span>
    : <span className={cn("font-mono", cls)}>{fmt(v)}</span>;
const balanceTone = (n: any) => {
  const v = Number(n ?? 0);
  if (v < 0) return "text-red-600 dark:text-red-400";
  if (v > 0) return "text-emerald-600 dark:text-emerald-400";
  return "text-muted-foreground";
};

type SortKey = "code" | "name" | "specialCode" | "debit" | "credit" | "balance" | "balanceTrial";

export default function CurrentAccountListPage() {
  const router = useRouter();

  const params = useWorkspaceSearchParams();
  const mode = params.get("mode") === "lookup" ? "lookup" : "manage";
  const requestId = params.get("requestId") || undefined;
  const returnTab = params.get("returnTab") ? decodeURIComponent(params.get("returnTab")!) : undefined;
  const tabCtx = useWorkspaceTabContext();
  const closeTab = useWorkspaceStore((s) => s.closeTab);
  const activateTab = useWorkspaceStore((s) => s.activateTab);
  const resolveLookup = useWorkspaceLookupStore((s) => s.resolve);
  const [selectedRowKey, setSelectedRowKey] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searched, setSearched] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ id: number; code: string } | null>(null);
  // Server-side paging + sorting: the API searches/sorts the whole table, then returns one page.
  const paging = useServerPaging({ defaultSortBy: "code", defaultSortDir: "asc" });
  const wl = useWorklist({ storageKey: "currentAccountsListWorklists" });

  const load = async (term?: string, worklistOverride?: Worklist | null, req: PageRequest = paging.request) => {
    setLoading(true);
    try {
      const worklist = worklistOverride !== undefined ? worklistOverride : wl.activeWorklist;
      const r: any = worklist
        ? await legacyErpApi.worklistFields.resolve("current-account-list", worklist.fields.map((f) => ({ source: f.source, key: f.key })), term, { page: req.page, pageSize: req.pageSize })
        : await legacyErpApi.accounts.list(term, req);
      const list = paging.take(r);
      setRows(worklist ? wl.normalizeRows(list) : list);
    } catch (e: any) {
      toast.error(e.message || "Failed to load current accounts");
      setRows([]);
    } finally {
      setLoading(false);
      setSearched(!!term);
    }
  };

  useEffect(() => { load(); }, []);
  paging.reloadRef.current = () => load(search.trim() || undefined);

  const doSearch = () => load(search.trim() || undefined, undefined, paging.firstPage());
  const refresh = () => { setSearch(""); load(undefined, undefined, paging.firstPage()); };

  const onWorklistChange = (id: string) => {
    const worklist = id === STANDARD_WORKLIST_ID ? null : wl.worklists.find((w) => w.id === id) ?? null;
    wl.setActiveWorklistId(id);
    load(search.trim() || undefined, worklist, paging.firstPage());
  };

  const handleSaveWorklists = async (next: Worklist[]) => {
    const { activeWorklist } = await wl.saveWorklists(next);
    load(search.trim() || undefined, activeWorklist, paging.firstPage());
  };

  const activeColumns = wl.activeWorklist ? wl.columnsFor([]) : null;

  const view = (id: number) => navigateOrOpenTab(router, `/legacy-erp/current-accounts?id=${id}&mode=view`);
  const update = (id: number) => navigateOrOpenTab(router, `/legacy-erp/current-accounts?id=${id}&mode=edit`);
  const createNew = () => navigateOrOpenTab(router, `/legacy-erp/current-accounts?mode=create`);

  // --- Lookup mode: return the selected account to whichever field opened this tab (e.g.
  // Purchase Order's Current Account field) — mirrors inventory-cards-list's returnAndClose.
  const returnAndClose = (row: any) => {
    if (mode !== "lookup" || !requestId) return;
    resolveLookup(requestId, { id: row.id, code: row.code, name: row.name });
    closeSelf();
  };

  const closeSelf = () => {
    closeTab(tabCtx?.tabKey ?? CURRENT_ACCOUNTS_LIST_PATH);
    if (returnTab) {
      const [returnPath] = returnTab.split("?");
      activateTab(resolveTabKey(returnPath, returnTab));
      replaceWorkspaceUrl(router, returnTab);
    } else {
      router.back();
    }
  };

  const handleRowKeyDown = (e: React.KeyboardEvent, row: any, index: number) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = sortedRows[index + 1];
      if (next) setSelectedRowKey(String(next.id));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prev = sortedRows[index - 1];
      if (prev) setSelectedRowKey(String(prev.id));
    } else if (e.key === "Enter" && mode === "lookup") {
      e.preventDefault();
      returnAndClose(row);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await legacyErpApi.accounts.delete(deleteTarget.id);
      toast.success("Current account deleted");
      setDeleteTarget(null);
      load(search.trim() || undefined);
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  // Purely presentational: sorts the already-fetched page of rows client-side.
  // Does not call the API again or change what "search" returns.
  // Rows arrive already sorted by the server (sorting a single page client-side would misorder
  // the list as a whole).
  const sortedRows = rows;

  const columns: WorklistTableColumn<any>[] = useMemo(() => {
    if (activeColumns) {
      return activeColumns.map((c) => ({
        key: c,
        label: wl.columnLabel(c),
        render: (row: any) => formatCell(row[c]),
      }));
    }
    return [
      {
        key: "code", label: "Code", sortable: true,
        render: (row: any) => <span className="rounded-md bg-muted/60 px-2 py-1 font-mono text-xs">{row.code}</span>,
      },
      { key: "name", label: "Name", sortable: true, render: (row: any) => <span className="font-medium">{row.name}</span> },
      { key: "specialCode", label: "Special Code", sortable: true, render: (row: any) => row.specialCode || <span className="text-muted-foreground">—</span> },
      { key: "debit", label: "Debit", sortable: true, align: "right", render: (row: any) => ledgerCell(row, row.debit) },
      { key: "credit", label: "Credit", sortable: true, align: "right", render: (row: any) => ledgerCell(row, row.credit) },
      {
        key: "balance", label: "Balance", sortable: true, align: "right",
        render: (row: any) => ledgerCell(row, row.balance, cn("font-semibold", balanceTone(row.balance))),
      },
      {
        // No documented definition of BT exists — left blank rather than invented.
        key: "balanceTrial", label: "Balance Trial (BT)", sortable: false, align: "right",
        render: () => <span className="text-xs text-muted-foreground" title="BT has no defined meaning yet">—</span>,
      },
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeColumns]);

  const getRowActions = (row: any): RowAction[] => [
    { key: "view", label: "View", icon: Eye, onSelect: () => view(row.id) },
    { key: "update", label: "Update", icon: Pencil, onSelect: () => update(row.id) },
    { key: "delete", label: "Delete", icon: Trash2, onSelect: () => setDeleteTarget({ id: row.id, code: row.code }), destructive: true, separatorBefore: true },
  ];

  const wrapAccountRow = (row: any, el: React.ReactNode) => {
    if (!isValidElement(el)) return el;
    const index = sortedRows.indexOf(row);
    const withNav = cloneElement(el as React.ReactElement<any>, {
      tabIndex: 0,
      onFocus: () => setSelectedRowKey(String(row.id)),
      onKeyDown: (e: React.KeyboardEvent) => handleRowKeyDown(e, row, index),
      className: cn((el as React.ReactElement<any>).props.className, selectedRowKey === String(row.id) && "bg-selected hover:bg-selected-hover"),
    });
    return mode === "lookup" ? withNav : <RowContextMenu key={row.id} actions={getRowActions(row)}>{withNav}</RowContextMenu>;
  };

  return (
    <div className="mx-auto max-w-[1600px] space-y-5 p-6 lg:p-8">
      <div className="flex flex-col gap-4 border-b pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex items-center gap-4">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary/15 to-primary/5 ring-1 ring-primary/10">
            <Users className="h-5 w-5 text-primary" />
          </div>
          <div>
            <h1 className="text-lg font-semibold leading-tight tracking-tight">Current Accounts</h1>
            <div className="mt-0.5 flex items-center gap-2">
              <p className="text-xs text-muted-foreground">
                {mode === "lookup" ? "Double-click or press Enter to select a Current Account" : "Customer & supplier ledger master"}
              </p>
              {!loading && (
                <Badge variant="secondary" className="h-5 text-[11px] font-normal">
                  {paging.total.toLocaleString()} {paging.total === 1 ? "record" : "records"}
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
              placeholder="Search by code or name..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && doSearch()}
              className="text-sm"
            />
          </InputGroup>
          <Button variant="outline" size="sm" onClick={refresh} title="Refresh">
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>
          {mode !== "lookup" && (
            <>
              <div className="hidden h-6 w-px bg-border sm:block" />
              <Button size="sm" onClick={createNew}>
                <Plus className="h-3.5 w-3.5 mr-2" />Create New
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border shadow-sm">
        <WorklistTable
          columns={columns}
          rows={sortedRows}
          storageKey="currentAccountsList"
          getRowKey={(row) => row.id}
          loading={loading}
          sortKey={paging.sortBy}
          sortDir={paging.sortDir}
          onSort={(key) => paging.toggleSort(key)}
          onRowDoubleClick={(row) => (mode === "lookup" ? returnAndClose(row) : view(row.id))}
          wrapRow={wrapAccountRow}
          renderRowActions={(row) => (
            mode === "lookup" ? (
              <Button size="sm" className="h-8" onClick={(e) => { e.stopPropagation(); returnAndClose(row); }}>
                <MousePointerClick className="h-3.5 w-3.5 mr-1.5" />Select
              </Button>
            ) : (
              <RowActionsMenu actions={getRowActions(row)} className="opacity-60 group-hover:opacity-100 transition-opacity" />
            )
          )}
          emptyState={
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">{searched ? <SearchX /> : <Users />}</EmptyMedia>
                <EmptyTitle>{searched ? "Record not found" : "No current accounts yet"}</EmptyTitle>
                <EmptyDescription>
                  {searched ? "You can create a new Current Account." : 'Click "Create New" to add your first Current Account.'}
                </EmptyDescription>
              </EmptyHeader>
              {!searched && mode !== "lookup" && (
                <EmptyContent>
                  <Button size="sm" onClick={createNew}><Plus className="h-3.5 w-3.5 mr-2" />Create New</Button>
                </EmptyContent>
              )}
            </Empty>
          }
        />
        <ListPager paging={paging} loading={loading} />
      </div>

      <WorklistBar
        worklists={wl.worklists}
        activeWorklistId={wl.activeWorklistId}
        onActiveWorklistChange={onWorklistChange}
        onDesignOpen={() => wl.setDesignOpen(true)}
      />

      <WorklistDesignModal
        open={wl.designOpen}
        onOpenChange={wl.setDesignOpen}
        worklists={wl.worklists}
        activeWorklistId={wl.activeWorklistId}
        activeTableSource="current-account"
        primaryScope="current-account-list"
        gridLabel="the Current Accounts List grid"
        onSave={handleSaveWorklists}
      />

      {mode === "lookup" && (
        <div className="flex items-center justify-end gap-2 border-t pt-4">
          <Button variant="outline" size="sm" onClick={closeSelf}><XCircle className="h-3.5 w-3.5 mr-2" />Close</Button>
        </div>
      )}

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Current Account</AlertDialogTitle>
            <AlertDialogDescription>Are you sure you want to delete this record?</AlertDialogDescription>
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
