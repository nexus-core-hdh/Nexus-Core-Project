"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "@/lib/app-navigation";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { RowContextMenu, RowActionsMenu, type RowAction } from "@/components/legacy-erp/row-actions";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription, EmptyContent } from "@/components/ui/empty";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { plmApi } from "@/lib/nexuscore-api";
import { toast } from "sonner";
import { Search, RefreshCw, Plus, Eye, Pencil, Trash2, Shirt, SearchX } from "lucide-react";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { firstImageAttachment } from "@/lib/stored-file";
import { RecordCardGrid, RecordThumb, RecordViewToggle, useRecordView } from "@/components/shared/record-views";

// A Sample Card's picture: its first Picture (SampleCard.images), else an image among its Documents.
const samplePicture = (row: any) => (firstImageAttachment(row.images) ?? firstImageAttachment(row.attachments))?.url;

// Sample Cards List — the REAL SampleCard master (plmApi.sampleCards, backed by the Prisma
// SampleCard model/table) — Sample Card and Style Card are two separate, independent record
// types (see plm-cards.service.ts's own comment on createStyleCardFromSample). This screen
// previously listed StyleCard records by mistake; fixed to list actual Sample Cards.
type SortKey = "sampleNumber" | "title" | "season";

export default function SampleCardMasterListPage() {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searched, setSearched] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; code: string } | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>("sampleNumber");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [viewMode, setViewMode] = useRecordView("plm-sample-cards");

  const load = async (term?: string) => {
    setLoading(true);
    try {
      const r: any = await plmApi.sampleCards.list({ limit: "200", ...(term ? { search: term } : {}) });
      const list = Array.isArray(r) ? r : (r?.data ?? []);
      setRows(list);
    } catch (e: any) {
      toast.error(e.message || "Failed to load sample cards");
      setRows([]);
    } finally {
      setLoading(false);
      setSearched(!!term);
    }
  };

  useEffect(() => { load(); }, []);

  const doSearch = () => load(search.trim() || undefined);
  const refresh = () => { setSearch(""); load(); };

  const view = (id: string) => navigateOrOpenTab(router, `/plm/sample-cards?id=${id}&mode=view`);
  const update = (id: string) => navigateOrOpenTab(router, `/plm/sample-cards?id=${id}&mode=edit`);
  const createNew = () => navigateOrOpenTab(router, `/plm/sample-cards?mode=create`);

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await plmApi.sampleCards.delete(deleteTarget.id);
      toast.success("Sample card deleted");
      setDeleteTarget(null);
      load(search.trim() || undefined);
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else { setSortKey(key); setSortDir("asc"); }
  };

  const actionsFor = (row: any): RowAction[] => [
    { key: "view", label: "View", icon: Eye, onSelect: () => view(row.id) },
    { key: "update", label: "Update", icon: Pencil, onSelect: () => update(row.id) },
    { key: "delete", label: "Delete", icon: Trash2, onSelect: () => setDeleteTarget({ id: row.id, code: row.sampleNumber }), destructive: true, separatorBefore: true },
  ];

  const sortedRows = useMemo(() => {
    const copy = [...rows];
    copy.sort((a, b) => {
      const cmp = String(a[sortKey] ?? "").localeCompare(String(b[sortKey] ?? ""));
      return sortDir === "asc" ? cmp : -cmp;
    });
    return copy;
  }, [rows, sortKey, sortDir]);

  return (
    <div className="mx-auto max-w-[1600px] space-y-5 p-6 lg:p-8">
      <div className="flex flex-col gap-4 border-b pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex items-center gap-4">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary/15 to-primary/5 ring-1 ring-primary/10">
            <Shirt className="h-5 w-5 text-primary" />
          </div>
          <div>
            <h1 className="text-lg font-semibold leading-tight tracking-tight">Sample Cards</h1>
            <div className="mt-0.5 flex items-center gap-2">
              <p className="text-xs text-muted-foreground">Garment sampling records — independent of Style Cards</p>
              {!loading && (
                <Badge variant="secondary" className="h-5 text-[11px] font-normal">
                  {rows.length} {rows.length === 1 ? "record" : "records"}
                </Badge>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <InputGroup className="h-9 w-72 shrink-0">
            <InputGroupAddon>
              <Search className="h-3.5 w-3.5 text-muted-foreground" />
            </InputGroupAddon>
            <InputGroupInput
              placeholder="Search by Code or Name..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && doSearch()}
              className="text-sm"
            />
          </InputGroup>
          <Button variant="outline" size="sm" onClick={refresh} title="Refresh">
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <RecordViewToggle value={viewMode} onChange={setViewMode} />
          <Button size="sm" onClick={createNew}>
            <Plus className="h-3.5 w-3.5 mr-2" />Create New
          </Button>
        </div>
      </div>

      {viewMode === "card" ? (
        <RecordCardGrid
          loading={loading}
          empty={
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">{searched ? <SearchX /> : <Shirt />}</EmptyMedia>
                <EmptyTitle>{searched ? "Record not found" : "No sample cards yet"}</EmptyTitle>
              </EmptyHeader>
              <EmptyContent><Button size="sm" onClick={createNew}><Plus className="h-3.5 w-3.5 mr-2" />Create New</Button></EmptyContent>
            </Empty>
          }
          items={sortedRows.map((row) => ({
            id: row.id,
            code: row.sampleNumber,
            title: row.title,
            imageUrl: samplePicture(row),
            badge: <Badge variant="secondary" className="h-5 text-[11px] font-normal capitalize shadow-sm">{row.status}</Badge>,
            fields: [
              { label: "Sample Type", value: row.sampleType?.name },
              { label: "Customer Style", value: row.customerStyleNo },
              { label: "Department", value: row.department?.name },
              { label: "Season", value: row.season },
              { label: "Linked Style", value: row.styleCard?.styleNumber },
            ],
            onOpen: () => view(row.id),
            actions: actionsFor(row),
          }))}
        />
      ) : (
      <div className="overflow-hidden rounded-xl border shadow-sm">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="border-b bg-slate-700 hover:bg-slate-700 dark:bg-slate-800 dark:hover:bg-slate-800 [&>th]:text-white">
                <TableHead className="h-10 w-20 text-[11px] font-semibold uppercase tracking-wide text-white">Picture</TableHead>
                <TableHead className="h-10 cursor-pointer text-[11px] font-semibold uppercase tracking-wide text-white" onClick={() => toggleSort("sampleNumber")}>Code</TableHead>
                <TableHead className="h-10 cursor-pointer text-[11px] font-semibold uppercase tracking-wide text-white" onClick={() => toggleSort("title")}>Name</TableHead>
                <TableHead className="h-10 text-[11px] font-semibold uppercase tracking-wide text-white">Sample Type</TableHead>
                <TableHead className="h-10 text-[11px] font-semibold uppercase tracking-wide text-white">Customer Style No</TableHead>
                <TableHead className="h-10 text-[11px] font-semibold uppercase tracking-wide text-white">Department</TableHead>
                <TableHead className="h-10 cursor-pointer text-[11px] font-semibold uppercase tracking-wide text-white" onClick={() => toggleSort("season")}>Season</TableHead>
                <TableHead className="h-10 text-[11px] font-semibold uppercase tracking-wide text-white">Status</TableHead>
                <TableHead className="h-10 text-[11px] font-semibold uppercase tracking-wide text-white">Linked Style</TableHead>
                <TableHead className="h-10 w-14 text-right text-[11px] font-semibold uppercase tracking-wide text-white" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                Array.from({ length: 6 }).map((_, i) => (
                  <TableRow key={i}>{Array.from({ length: 10 }).map((_, j) => <TableCell key={j} className="py-3"><Skeleton className="h-4 w-full" /></TableCell>)}</TableRow>
                ))
              ) : rows.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={10} className="py-12">
                    <Empty>
                      <EmptyHeader>
                        <EmptyMedia variant="icon">{searched ? <SearchX /> : <Shirt />}</EmptyMedia>
                        <EmptyTitle>{searched ? "Record not found" : "No sample cards yet"}</EmptyTitle>
                        <EmptyDescription>
                          {searched ? "You can create a new Sample Card." : 'Click "Create New" to add your first Sample Card.'}
                        </EmptyDescription>
                      </EmptyHeader>
                      <EmptyContent>
                        <Button size="sm" onClick={createNew}><Plus className="h-3.5 w-3.5 mr-2" />Create New</Button>
                      </EmptyContent>
                    </Empty>
                  </TableCell>
                </TableRow>
              ) : sortedRows.map((row) => {
                const rowActions = actionsFor(row);
                return (
                <RowContextMenu key={row.id} actions={rowActions}>
                <TableRow className="group cursor-pointer hover:bg-muted/40" onDoubleClick={() => view(row.id)}>
                  <TableCell className="py-1.5"><RecordThumb url={samplePicture(row)} alt={row.title} /></TableCell>
                  <TableCell className="py-3">
                    <span className="rounded-md bg-muted/60 px-2 py-1 font-mono text-xs">{row.sampleNumber}</span>
                  </TableCell>
                  <TableCell className="py-3">{row.title}</TableCell>
                  <TableCell className="py-3 text-muted-foreground">{row.sampleType?.name || "—"}</TableCell>
                  <TableCell className="py-3">{row.customerStyleNo || <span className="text-muted-foreground">—</span>}</TableCell>
                  <TableCell className="py-3">{row.department?.name || <span className="text-muted-foreground">—</span>}</TableCell>
                  <TableCell className="py-3">{row.season || <span className="text-muted-foreground">—</span>}</TableCell>
                  <TableCell className="py-3">
                    <Badge variant="secondary" className="h-5 text-[11px] font-normal capitalize">{row.status}</Badge>
                  </TableCell>
                  <TableCell className="py-3 text-muted-foreground">{row.styleCard?.styleNumber || "—"}</TableCell>
                  <TableCell className="py-3 text-right">
                    <RowActionsMenu actions={rowActions} className="opacity-60 group-hover:opacity-100 transition-opacity" />
                  </TableCell>
                </TableRow>
                </RowContextMenu>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </div>
      )}

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Sample Card</AlertDialogTitle>
            <AlertDialogDescription>Are you sure you want to delete this record? This does not affect any linked Style Card.</AlertDialogDescription>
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
