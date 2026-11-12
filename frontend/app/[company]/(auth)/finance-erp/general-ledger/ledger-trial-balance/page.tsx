"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, CircleSlash, RefreshCw } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ReportHeader } from "@/components/finance-erp/report-header";
import { FilterField } from "@/components/finance-erp/list-toolbar";
import { DatePicker } from "@/components/ui/date-picker";
import { legacyErpApi } from "@/lib/nexuscore-api";

// Ledger / Trial Balance — the real general ledger (legacyErpApi.accounting → gl-balance.service.ts):
// POSTED vouchers only (drafts are counted separately and never in a balance), company-scoped,
// voucher-date ranges (no fiscal-period configuration exists: with a start date, the opening
// balance is everything posted before it). Amounts arrive as exact decimal text and are only
// formatted here. The Reconciliation tab runs accounting-reconciliation.service.ts.

const num = (v: unknown) => Number(v ?? 0);
const money = (v: unknown) => {
  const n = num(v);
  return n === 0 ? "—" : n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 });
};
const net = (v: unknown) => {
  const n = num(v);
  return n === 0 ? "—" : `${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })} ${n > 0 ? "Dr" : "Cr"}`;
};
const STATUS_ICON: Record<string, React.ReactNode> = {
  ok: <CheckCircle2 className="h-4 w-4 text-emerald-600" />,
  fail: <AlertTriangle className="h-4 w-4 text-red-600" />,
  warning: <AlertTriangle className="h-4 w-4 text-amber-600" />,
  "not-supported": <CircleSlash className="h-4 w-4 text-muted-foreground" />,
  unavailable: <CircleSlash className="h-4 w-4 text-muted-foreground" />,
};

export default function LedgerTrialBalancePage() {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [tb, setTb] = useState<any | null>(null);
  const [accountId, setAccountId] = useState<string>("");
  const [ledger, setLedger] = useState<any | null>(null);
  const [recon, setRecon] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const range = { from: from || undefined, to: to || undefined };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [t, r] = await Promise.all([legacyErpApi.accounting.trialBalance(range), legacyErpApi.accounting.reconciliation(range)]);
      setTb(t);
      setRecon(r);
      setAccountId((cur) => cur || (t?.rows?.[0] ? String(t.rows[0].accountId) : ""));
    } catch (e: any) {
      setError(e?.message || "Could not load the general ledger");
    } finally {
      setLoading(false);
    }
  }, [from, to]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!accountId) { setLedger(null); return; }
    let live = true;
    legacyErpApi.accounting.accountLedger(Number(accountId), range)
      .then((l: any) => live && setLedger(l))
      .catch(() => live && setLedger(null));
    return () => { live = false; };
  }, [accountId, from, to]); // eslint-disable-line react-hooks/exhaustive-deps

  const period = from || to ? `${from || "…"} – ${to || "…"}` : "All posted vouchers";

  return (
    <div className="mx-auto max-w-[1500px] space-y-5 p-6 lg:p-8">
      <ReportHeader title="Ledger / Trial Balance" period={period} />

      <div className="flex flex-wrap items-end gap-4">
        <FilterField label="From (voucher date)"><DatePicker value={from} onValueChange={(v: string) => setFrom(v)} /></FilterField>
        <FilterField label="To"><DatePicker value={to} onValueChange={(v: string) => setTo(v)} /></FilterField>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}><RefreshCw className="mr-1 h-3.5 w-3.5" />Refresh</Button>
        {tb && (
          <div className="ml-auto flex flex-wrap items-center gap-2 text-xs">
            <Badge variant={tb.balanced ? "secondary" : "destructive"} data-testid="tb-balanced">{tb.balanced ? "Posted debits = credits" : "Posted debits ≠ credits"}</Badge>
            {tb.draftVouchers > 0 && <Badge variant="outline" className="border-amber-500 text-amber-700">{tb.draftVouchers} draft voucher(s) not included</Badge>}
            {tb.exceptionVouchers > 0 && <Badge variant="destructive">{tb.exceptionVouchers} unbalanced locked voucher(s) excluded</Badge>}
          </div>
        )}
      </div>

      {error && <p className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/30">{error}</p>}

      <Tabs defaultValue="trial-balance">
        <TabsList>
          <TabsTrigger value="trial-balance">Trial Balance</TabsTrigger>
          <TabsTrigger value="ledger">Account Ledger</TabsTrigger>
          <TabsTrigger value="reconciliation">Reconciliation</TabsTrigger>
        </TabsList>

        <TabsContent value="trial-balance" className="mt-4">
          {loading && !tb ? <Skeleton className="h-48 w-full" /> : (
            <div className="overflow-x-auto rounded-xl border">
              <Table data-testid="trial-balance">
                <TableHeader>
                  <TableRow>
                    <TableHead>Account</TableHead>
                    <TableHead className="text-right">Opening</TableHead>
                    <TableHead className="text-right">Debit</TableHead>
                    <TableHead className="text-right">Credit</TableHead>
                    <TableHead className="text-right">Closing</TableHead>
                    <TableHead className="text-right">Unposted (drafts)</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(tb?.rows ?? []).length === 0 ? (
                    <TableRow><TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">No posted vouchers in this period.</TableCell></TableRow>
                  ) : tb.rows.map((r: any) => (
                    <TableRow key={r.accountId} className="cursor-pointer" onClick={() => setAccountId(String(r.accountId))}>
                      <TableCell><span className="font-mono text-xs">{r.accountCode}</span> <span>{r.accountName}</span></TableCell>
                      <TableCell className="text-right tabular-nums">{net(r.opening)}</TableCell>
                      <TableCell className="text-right tabular-nums">{money(r.debit)}</TableCell>
                      <TableCell className="text-right tabular-nums">{money(r.credit)}</TableCell>
                      <TableCell className="text-right font-medium tabular-nums">{net(r.closing)}</TableCell>
                      <TableCell className="text-right text-xs tabular-nums text-amber-700">
                        {num(r.draftDebit) || num(r.draftCredit) ? `Dr ${money(r.draftDebit)} · Cr ${money(r.draftCredit)}` : ""}
                      </TableCell>
                    </TableRow>
                  ))}
                  {tb && (
                    <TableRow className="bg-muted/50 font-semibold">
                      <TableCell>Total</TableCell>
                      <TableCell className="text-right tabular-nums">{net(tb.totals.opening)}</TableCell>
                      <TableCell className="text-right tabular-nums">{money(tb.totals.debit)}</TableCell>
                      <TableCell className="text-right tabular-nums">{money(tb.totals.credit)}</TableCell>
                      <TableCell className="text-right tabular-nums">Dr {money(tb.totals.closingDebit)} · Cr {money(tb.totals.closingCredit)}</TableCell>
                      <TableCell />
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>

        <TabsContent value="ledger" className="mt-4 space-y-3">
          <FilterField label="Account">
            <Select value={accountId} onValueChange={setAccountId}>
              <SelectTrigger className="h-9 w-[360px] text-sm"><SelectValue placeholder="Choose an account" /></SelectTrigger>
              <SelectContent>
                {(tb?.rows ?? []).map((r: any) => <SelectItem key={r.accountId} value={String(r.accountId)}>{r.accountCode} — {r.accountName}</SelectItem>)}
              </SelectContent>
            </Select>
          </FilterField>
          {ledger && (
            <div className="overflow-x-auto rounded-xl border">
              <Table data-testid="account-ledger">
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead><TableHead>Voucher</TableHead><TableHead>Document</TableHead><TableHead>Explanation</TableHead>
                    <TableHead className="text-right">Debit</TableHead><TableHead className="text-right">Credit</TableHead><TableHead className="text-right">Balance</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow className="bg-muted/40"><TableCell colSpan={6}>Opening balance</TableCell><TableCell className="text-right tabular-nums">{net(ledger.opening)}</TableCell></TableRow>
                  {ledger.lines.map((l: any) => (
                    <TableRow key={l.lineId}>
                      <TableCell className="whitespace-nowrap">{l.date}</TableCell>
                      <TableCell className="font-mono text-xs">{l.voucherNo}</TableCell>
                      <TableCell>{l.documentNo}</TableCell>
                      <TableCell className="max-w-[420px] truncate">{l.explanation}</TableCell>
                      <TableCell className="text-right tabular-nums">{money(l.debit)}</TableCell>
                      <TableCell className="text-right tabular-nums">{money(l.credit)}</TableCell>
                      <TableCell className="text-right tabular-nums">{net(l.balance)}</TableCell>
                    </TableRow>
                  ))}
                  <TableRow className="bg-muted/50 font-semibold">
                    <TableCell colSpan={4}>Closing balance</TableCell>
                    <TableCell className="text-right tabular-nums">{money(ledger.totalDebit)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(ledger.totalCredit)}</TableCell>
                    <TableCell className="text-right tabular-nums">{net(ledger.closing)}</TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>

        <TabsContent value="reconciliation" className="mt-4 space-y-2" data-testid="reconciliation">
          {recon && !recon.subledgerInstalled && (
            <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-950/30">
              The supplier/customer ledger isn&apos;t installed in this database yet — its checks are shown as unavailable.
            </p>
          )}
          {(recon?.checks ?? []).map((c: any) => (
            <details key={c.key} className="rounded-lg border bg-card px-3 py-2" open={c.status === "fail"}>
              <summary className="flex cursor-pointer items-center gap-2 text-sm">
                {STATUS_ICON[c.status]}<span className="font-medium">{c.label}</span>
                <Badge variant="outline" className="ml-auto text-[10px] uppercase">{c.status}</Badge>
              </summary>
              <p className="mt-1 text-xs text-muted-foreground">{c.detail}</p>
              {c.items?.length ? (
                <pre className="mt-2 max-h-60 overflow-auto rounded bg-muted/40 p-2 text-[11px]">{JSON.stringify(c.items, null, 2)}</pre>
              ) : null}
            </details>
          ))}
        </TabsContent>
      </Tabs>
    </div>
  );
}
