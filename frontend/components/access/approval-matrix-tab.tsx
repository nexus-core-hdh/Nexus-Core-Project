"use client";

// Users & Access Control → Approval Matrix (user decisions 2026-12-28): per screen, whether its documents need
// approval, self-approval, and amount bands — each band a chain of levels, each level approved by any one of its
// roles, in order; the document is approved after the last level. No band = single-step approval (as before).
// Backend: modules/approval/approval-matrix*.ts. First screens: Purchase / Subcontract Orders, Inventory Receipts,
// Bank Receipts.
import { Fragment, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ArrowRight, Check, ChevronDown, GitBranch, Loader2, Plus, Save, Search, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { approvalMatrixApi, type ApprovalMatrixBand, type ApprovalMatrixScreen } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";

type Role = { id: string; name: string; isSystem: boolean };
type Draft = { approvalRequired: boolean; selfApprovalAllowed: boolean; bands: ApprovalMatrixBand[] };

const card = "rounded-xl border bg-card shadow-xs";
const money = (n: number | null | undefined) => (n == null ? "" : Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 }));
const draftOf = (s: ApprovalMatrixScreen): Draft => ({
  approvalRequired: s.approvalRequired, selfApprovalAllowed: s.selfApprovalAllowed,
  bands: s.bands.map((b) => ({ id: b.id, upToAmount: b.upToAmount == null ? null : Number(b.upToAmount), levels: b.levels.map((l) => ({ ...l, roleIds: [...l.roleIds] })) })),
});
const keyOf = (d: Draft) => JSON.stringify({ ...d, bands: d.bands.map((b) => ({ upToAmount: b.upToAmount, levels: b.levels.map((l) => [...l.roleIds].sort()) })) });

/** How a screen's documents are approved, in a few words (list + header). */
function routeLabel(s: { approvalRequired: boolean; bands: ApprovalMatrixBand[] }) {
  if (!s.approvalRequired) return "No approval";
  if (!s.bands.length) return "Single step";
  const most = Math.max(...s.bands.map((b) => b.levels.length));
  return s.bands.length === 1 ? `${most} level${most === 1 ? "" : "s"}` : `${s.bands.length} amount bands · up to ${most} level${most === 1 ? "" : "s"}`;
}

function RolePicker({ roles, value, onChange, disabled, label }: { roles: Role[]; value: string[]; onChange: (ids: string[]) => void; disabled: boolean; label: string }) {
  const [q, setQ] = useState("");
  const name = (id: string) => roles.find((r) => r.id === id)?.name ?? "removed role";
  const shown = roles.filter((r) => !q.trim() || r.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {value.map((id) => (
        <span key={id} className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/5 px-2 py-0.5 text-xs" data-approver={name(id)}>
          {name(id)}
          {!disabled && <button type="button" className="rounded-full hover:bg-black/10" aria-label={`Remove ${name(id)} from ${label}`} onClick={() => onChange(value.filter((x) => x !== id))}><X className="h-3 w-3" /></button>}
        </span>
      ))}
      {!value.length && <span className="text-xs text-destructive">Choose who approves</span>}
      {!disabled && (
        <Popover>
          <PopoverTrigger asChild>
            <button type="button" className="inline-flex items-center gap-1 rounded-full border border-dashed px-2 py-0.5 text-xs text-muted-foreground hover:border-primary hover:text-primary" aria-label={`Add approver to ${label}`}>
              <Plus className="h-3 w-3" />Role<ChevronDown className="h-3 w-3" />
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-64 p-2" align="start">
            <Input className="mb-2 h-8 text-xs" placeholder="Search roles…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search approver roles" />
            <div className="max-h-56 overflow-auto">
              {shown.map((r) => {
                const on = value.includes(r.id);
                return (
                  <button key={r.id} type="button" className={cn("flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-muted", on && "font-medium")}
                    onClick={() => onChange(on ? value.filter((x) => x !== r.id) : [...value, r.id])} data-role-option={r.name}>
                    <span className={cn("flex h-4 w-4 items-center justify-center rounded border", on && "border-primary bg-primary text-primary-foreground")}>{on && <Check className="h-3 w-3" />}</span>
                    {r.name}{r.isSystem && <span className="text-[10px] text-violet-600">system</span>}
                  </button>
                );
              })}
              {!shown.length && <p className="px-2 py-3 text-center text-xs text-muted-foreground">No role matches.</p>}
            </div>
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}

export function ApprovalMatrixTab({ canManage }: { canManage: boolean }) {
  const [screens, setScreens] = useState<ApprovalMatrixScreen[] | null>(null);
  const [roles, setRoles] = useState<Role[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [probe, setProbe] = useState("");

  useEffect(() => {
    approvalMatrixApi.list().then((r) => {
      setScreens(r.screens); setRoles(r.roles);
      const first = r.screens[0];
      if (first) { setSel(first.screenKey); setDraft(draftOf(first)); }
    }).catch((e: any) => toast.error(e?.message ?? "Couldn't load the Approval Matrix"));
  }, []);

  const screen = screens?.find((s) => s.screenKey === sel) ?? null;
  const dirty = !!screen && !!draft && keyOf(draft) !== keyOf(draftOf(screen));
  const readOnly = !canManage;
  const pick = (s: ApprovalMatrixScreen) => {
    if (s.screenKey === sel) return;
    if (dirty && !window.confirm("Discard the unsaved changes of this screen?")) return;
    setSel(s.screenKey); setDraft(draftOf(s)); setProbe("");
  };
  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const setBand = (i: number, b: ApprovalMatrixBand) => setDraft((d) => (d ? { ...d, bands: d.bands.map((x, j) => (j === i ? b : x)) } : d));
  const firstLevel = (): ApprovalMatrixBand["levels"] => [{ level: 1, roleIds: [] }];

  /** Adds a band before the open-ended last one, starting where the previous band ends. */
  const addBand = () => setDraft((d) => {
    if (!d) return d;
    if (!d.bands.length) return { ...d, approvalRequired: true, bands: [{ upToAmount: null, levels: firstLevel() }] };
    const limits = d.bands.map((b) => b.upToAmount).filter((x): x is number => x != null);
    const upTo = limits.length ? Math.max(...limits) * 2 : 100000;
    const last = d.bands[d.bands.length - 1];
    const copy = last.levels.map((l) => ({ ...l, roleIds: [...l.roleIds] }));
    return { ...d, bands: [...d.bands.slice(0, -1), { upToAmount: upTo, levels: copy }, { ...last, upToAmount: null }] };
  });
  const removeBand = (i: number) => setDraft((d) => {
    if (!d) return d;
    const bands = d.bands.filter((_, j) => j !== i);
    if (bands.length) bands[bands.length - 1] = { ...bands[bands.length - 1], upToAmount: null };
    return { ...d, bands };
  });

  const problems = useMemo(() => {
    if (!draft) return [];
    const out: string[] = [];
    let prev = 0;
    draft.bands.forEach((b, i) => {
      const last = i === draft.bands.length - 1;
      if (!last) {
        if (b.upToAmount == null || !(b.upToAmount > 0)) out.push(`Band ${i + 1}: enter the amount it goes up to`);
        else if (b.upToAmount <= prev) out.push(`Band ${i + 1}: "up to" must be more than ${money(prev)}`);
        else prev = b.upToAmount;
      }
      b.levels.forEach((l, j) => { if (!l.roleIds.length) out.push(`Band ${i + 1}, level ${j + 1}: choose who approves it`); });
    });
    return out;
  }, [draft]);

  const save = async () => {
    if (!screen || !draft || busy) return;
    if (problems.length) { toast.error(problems[0]); return; }
    setBusy(true);
    try {
      const s = await approvalMatrixApi.save({
        screenKey: screen.screenKey, approvalRequired: draft.approvalRequired, selfApprovalAllowed: draft.selfApprovalAllowed,
        bands: draft.bands.map((b) => ({ id: b.id, upToAmount: b.upToAmount, levels: b.levels.map((l, j) => ({ level: j + 1, roleIds: l.roleIds })) })),
      });
      setScreens((all) => all?.map((x) => (x.screenKey === s.screenKey ? s : x)) ?? all);
      setDraft(draftOf(s));
      toast.success(`${screen.screenName}: approval saved`);
    } catch (e: any) { toast.error(e?.message ?? "Couldn't save"); } finally { setBusy(false); }
  };

  if (!screens) return <Skeleton className="h-96 w-full rounded-xl" />;
  const q = search.trim().toLowerCase();
  const groups = [...new Set(screens.map((s) => s.group))];
  const roleName = (id: string) => roles.find((r) => r.id === id)?.name ?? "removed role";
  const probeAmount = probe.trim() === "" ? null : Number(probe.replace(/,/g, ""));
  const probeBand = draft && draft.bands.length && probeAmount != null && Number.isFinite(probeAmount)
    ? draft.bands.find((b) => b.upToAmount == null || probeAmount <= b.upToAmount) ?? draft.bands[draft.bands.length - 1] : null;

  return (
    <div className="grid gap-4 xl:grid-cols-[300px_minmax(0,1fr)]" data-approval-matrix>
      {/* ── screens ── */}
      <section className={cn(card, "flex flex-col p-3 xl:max-h-[calc(100vh-280px)]")}>
        <h2 className="mb-2 text-[15px] font-semibold">Screens with approval</h2>
        <div className="relative mb-2">
          <Search className="absolute left-2 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input className="h-9 pl-7" placeholder="Search screens…" value={search} aria-label="Search approval screens" onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="-mx-1 min-h-0 flex-1 space-y-3 overflow-auto px-1">
          {groups.map((g) => {
            const items = screens.filter((s) => s.group === g && (!q || s.screenName.toLowerCase().includes(q)));
            if (!items.length) return null;
            return (
              <div key={g}>
                <p className="mb-1 px-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{g}</p>
                <div className="space-y-1">
                  {items.map((s) => (
                    <button key={s.screenKey} type="button" onClick={() => pick(s)} aria-current={s.screenKey === sel} data-approval-screen={s.screenName}
                      className={cn("flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left", s.screenKey === sel ? "border-primary/40 bg-primary/[0.07] ring-1 ring-primary/20" : "border-transparent hover:bg-muted/60")}>
                      <span className={cn("h-2 w-2 shrink-0 rounded-full", s.approvalRequired ? (s.bands.length ? "bg-emerald-500" : "bg-blue-500") : "bg-muted-foreground/30")} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{s.screenName}</span>
                        <span className="block truncate text-[11px] text-muted-foreground">{routeLabel(s)}</span>
                      </span>
                      {s.pending > 0 && <span className="rounded-full bg-amber-100 px-1.5 text-[10px] font-medium text-amber-700 dark:bg-amber-950 dark:text-amber-300" title="Documents waiting for approval">{s.pending} pending</span>}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* ── the screen's approval ── */}
      {screen && draft && (
        <section className={cn(card, "flex min-w-0 flex-col")}>
          <div className="flex flex-wrap items-start gap-3 border-b p-4">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"><GitBranch className="h-5 w-5" /></span>
            <div className="min-w-0 flex-1">
              <h2 className="text-lg font-semibold leading-tight" data-approval-title>{screen.screenName}</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">{screen.group} · {routeLabel(draft)}{screen.pending ? ` · ${screen.pending} waiting for approval` : ""}</p>
            </div>
            {dirty && <span className="self-center text-xs font-medium text-amber-600">● Unsaved changes</span>}
            {!readOnly && <Button size="sm" variant="outline" disabled={!dirty || busy} onClick={() => setDraft(draftOf(screen))}>Discard</Button>}
            {!readOnly && (
              <Button size="sm" disabled={!dirty || busy} onClick={() => void save()}>
                {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1 h-3.5 w-3.5" />}Save Changes
              </Button>
            )}
          </div>

          <div className="space-y-4 p-4">
            <div className="grid gap-3 md:grid-cols-2">
              <label className="flex items-start justify-between gap-3 rounded-lg border p-3">
                <span><span className="block text-sm font-medium">Approval required</span><span className="text-xs text-muted-foreground">Saved documents wait for approval before they count.</span></span>
                <Switch checked={draft.approvalRequired} disabled={readOnly} aria-label="Approval required"
                  onCheckedChange={(v) => set(v ? { approvalRequired: true } : { approvalRequired: false, bands: [] })} />
              </label>
              <label className="flex items-start justify-between gap-3 rounded-lg border p-3">
                <span><span className="block text-sm font-medium">Allow self-approval</span><span className="text-xs text-muted-foreground">The person who submitted may also approve it.</span></span>
                <Switch checked={draft.selfApprovalAllowed} disabled={readOnly || !draft.approvalRequired} aria-label="Allow self-approval" onCheckedChange={(v) => set({ selfApprovalAllowed: v })} />
              </label>
            </div>

            {draft.approvalRequired && (
              <div>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">Approval levels by amount</h3>
                  {!readOnly && draft.bands.length > 0 && <Button size="sm" variant="outline" onClick={addBand}><Plus className="mr-1 h-3.5 w-3.5" />Add amount band</Button>}
                </div>
                {!draft.bands.length ? (
                  <div className="rounded-lg border border-dashed p-6 text-center" data-no-levels>
                    <p className="text-sm">Single step: anyone with <b>Approve</b> on this screen approves it at once.</p>
                    <p className="mt-1 text-xs text-muted-foreground">Set up levels to send documents to chosen roles in order — e.g. Store Manager, then Finance Manager.</p>
                    {!readOnly && <Button size="sm" className="mt-3" onClick={addBand}><Plus className="mr-1 h-3.5 w-3.5" />Set up levels</Button>}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {draft.bands.map((b, i) => {
                      const from = i === 0 ? 0 : draft.bands[i - 1].upToAmount ?? 0;
                      const last = i === draft.bands.length - 1;
                      return (
                        <div key={i} className="rounded-lg border" data-band={i + 1}>
                          <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-3 py-2 text-sm">
                            <span className="font-semibold">{draft.bands.length > 1 ? `Band ${i + 1}` : "Every amount"}</span>
                            {draft.bands.length > 1 && (
                              last ? <span className="text-muted-foreground">above {money(from)}</span> : (
                                <span className="flex items-center gap-1.5 text-muted-foreground">{i === 0 ? "up to" : `above ${money(from)}, up to`}
                                  <Input className="h-8 w-36 bg-background text-right tabular-nums" inputMode="decimal" value={b.upToAmount ?? ""} disabled={readOnly} aria-label={`Band ${i + 1} up to`}
                                    onChange={(e) => { const v = e.target.value.replace(/,/g, ""); setBand(i, { ...b, upToAmount: v === "" ? null : Number(v) }); }} />
                                </span>
                              )
                            )}
                            <span className="ml-auto text-xs text-muted-foreground">{b.levels.length} level{b.levels.length === 1 ? "" : "s"}</span>
                            {!readOnly && draft.bands.length > 1 && (
                              <button type="button" className="rounded p-1 text-muted-foreground hover:text-destructive" aria-label={`Remove band ${i + 1}`} onClick={() => removeBand(i)}><Trash2 className="h-3.5 w-3.5" /></button>
                            )}
                          </div>
                          <div className="flex flex-wrap items-stretch gap-2 p-3">
                            {b.levels.map((l, j) => (
                              <Fragment key={j}>
                                {j > 0 && <ArrowRight className="h-4 w-4 shrink-0 self-center text-muted-foreground" />}
                                <div className="min-w-[200px] flex-1 rounded-lg border bg-background p-2.5" data-level={`${i + 1}.${j + 1}`}>
                                  <div className="mb-1.5 flex items-center gap-2">
                                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground">{j + 1}</span>
                                    <span className="text-xs font-semibold">Level {j + 1}</span>
                                    {j === b.levels.length - 1 && <span className="text-[10px] text-muted-foreground">final</span>}
                                    {!readOnly && b.levels.length > 1 && (
                                      <button type="button" className="ml-auto rounded p-0.5 text-muted-foreground hover:text-destructive" aria-label={`Remove band ${i + 1} level ${j + 1}`}
                                        onClick={() => setBand(i, { ...b, levels: b.levels.filter((_, k) => k !== j) })}><X className="h-3.5 w-3.5" /></button>
                                    )}
                                  </div>
                                  <RolePicker roles={roles} value={l.roleIds} disabled={readOnly} label={`band ${i + 1} level ${j + 1}`}
                                    onChange={(ids) => setBand(i, { ...b, levels: b.levels.map((x, k) => (k === j ? { ...x, roleIds: ids } : x)) })} />
                                </div>
                              </Fragment>
                            ))}
                            {!readOnly && b.levels.length < 5 && (
                              <button type="button" className="flex min-w-[110px] items-center justify-center gap-1 rounded-lg border border-dashed text-xs text-muted-foreground hover:border-primary hover:text-primary"
                                aria-label={`Add level to band ${i + 1}`} onClick={() => setBand(i, { ...b, levels: [...b.levels, { level: b.levels.length + 1, roleIds: [] }] })}>
                                <Plus className="h-3.5 w-3.5" />Add level
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    {!readOnly && (
                      <button type="button" className="text-xs text-destructive hover:underline" onClick={() => set({ bands: [] })}>Remove all levels (back to single step)</button>
                    )}
                  </div>
                )}
                {problems.length > 0 && <ul className="mt-2 list-disc pl-5 text-xs text-destructive" data-problems>{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
              </div>
            )}

            {draft.approvalRequired && draft.bands.length > 0 && (
              <div className="rounded-lg border bg-muted/30 p-3" data-route-preview>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-medium">Try an amount:</span>
                  <Input className="h-8 w-36 bg-background text-right tabular-nums" inputMode="decimal" placeholder="e.g. 750000" value={probe} aria-label="Try an amount" onChange={(e) => setProbe(e.target.value)} />
                  {probeBand && (
                    <span className="flex flex-wrap items-center gap-1.5" data-route>
                      {probeBand.levels.map((l, j) => (
                        <Fragment key={j}>
                          {j > 0 && <ArrowRight className="h-3 w-3 text-muted-foreground" />}
                          <span className="rounded bg-background px-1.5 py-0.5 ring-1 ring-border">L{j + 1}: {l.roleIds.map(roleName).join(" or ") || "—"}</span>
                        </Fragment>
                      ))}
                      <ArrowRight className="h-3 w-3 text-muted-foreground" /><span className="font-medium text-emerald-700 dark:text-emerald-400">Approved</span>
                    </span>
                  )}
                </div>
              </div>
            )}

            <ul className="list-disc space-y-0.5 pl-5 text-[11px] text-muted-foreground">
              <li>Each level is approved by any one person holding one of its roles; the next level opens after it. The document is approved after the last level.</li>
              <li>One person never approves two levels of the same document. The system role (Admin) may approve any level.</li>
              <li>Reject at any level sends the document back to its owner; once resubmitted it starts at level 1 again.</li>
              <li>A change here applies to documents submitted from now on — documents already waiting keep the levels they started with.</li>
            </ul>
          </div>
        </section>
      )}
    </div>
  );
}
