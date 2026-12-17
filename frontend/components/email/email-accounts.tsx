"use client";

import * as React from "react";
import { toast } from "sonner";
import { Mail, Plus, RefreshCw, ShieldCheck, Star, Trash2, Users, Pencil, PlugZap, FileKey } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api } from "@/lib/nexuscore-api";
import { emailAccountsApi, type AccessEntry, type EmailAccount, type EmailAccountInput, type EmailAccountList } from "@/lib/email/api";
import { errorText, fmtDateTime, useConfirm } from "./confirm-dialog";
import { CertificateDialog } from "./certificate-dialog";

// Communication → Email Accounts. SMTP mailboxes the company sends from (Scheduled Reports today). The password goes to
// the server once, is stored encrypted there and never comes back: the form shows only whether one is saved.

const STATUS: Record<EmailAccount["status"], { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  active: { label: "Connected", variant: "default" },
  untested: { label: "Not tested", variant: "secondary" },
  error: { label: "Error", variant: "destructive" },
  "reauth-required": { label: "Sign-in failed", variant: "destructive" },
  disconnected: { label: "Disconnected", variant: "outline" },
};

export function EmailStatusBadge({ status }: { status: EmailAccount["status"] }) {
  const s = STATUS[status] ?? { label: status, variant: "secondary" as const };
  return <Badge variant={s.variant} data-account-status={status}>{s.label}</Badge>;
}

interface FormState {
  displayName: string; emailAddress: string; smtpHost: string; smtpPort: string; smtpSecure: boolean; smtpUsername: string; password: string;
}
/** Well-known providers: SMTP host plus how to get the password they accept. */
const PROVIDERS: Record<string, { name: string; host: string; port: string; help: string }> = {
  "gmail.com": { name: "Gmail", host: "smtp.gmail.com", port: "587", help: "Gmail needs an App Password (Google Account → Security → 2-Step Verification on → App passwords); the normal Gmail password is refused." },
  "googlemail.com": { name: "Gmail", host: "smtp.gmail.com", port: "587", help: "Gmail needs an App Password (Google Account → Security → 2-Step Verification on → App passwords); the normal Gmail password is refused." },
  "outlook.com": { name: "Outlook.com", host: "smtp-mail.outlook.com", port: "587", help: "Outlook.com may need an app password if two-step verification is on." },
  "hotmail.com": { name: "Outlook.com", host: "smtp-mail.outlook.com", port: "587", help: "Outlook.com may need an app password if two-step verification is on." },
  "live.com": { name: "Outlook.com", host: "smtp-mail.outlook.com", port: "587", help: "Outlook.com may need an app password if two-step verification is on." },
  "yahoo.com": { name: "Yahoo Mail", host: "smtp.mail.yahoo.com", port: "587", help: "Yahoo Mail needs an app password (Account security → Generate app password)." },
  "zoho.com": { name: "Zoho Mail", host: "smtp.zoho.com", port: "587", help: "Zoho needs an app-specific password if two-factor sign-in is on." },
};
function providerFor(email: string) {
  const domain = email.trim().toLowerCase().split("@")[1] ?? "";
  return PROVIDERS[domain] ?? null;
}

const EMPTY: FormState = { displayName: "", emailAddress: "", smtpHost: "", smtpPort: "587", smtpSecure: false, smtpUsername: "", password: "" };

function AccountForm({ open, account, onClose, onSaved }: { open: boolean; account: EmailAccount | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = React.useState<FormState>(EMPTY);
  const [saving, setSaving] = React.useState(false);
  React.useEffect(() => {
    if (!open) return;
    setF(account ? {
      displayName: account.displayName, emailAddress: account.emailAddress, smtpHost: account.smtpHost ?? "",
      smtpPort: String(account.smtpPort ?? 587), smtpSecure: account.smtpSecure, smtpUsername: account.smtpUsername ?? "", password: "",
    } : EMPTY);
  }, [open, account]);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((x) => ({ ...x, [k]: v }));
  const provider = providerFor(f.emailAddress);
  const hostIsEmail = f.smtpHost.includes("@");
  const useProvider = () => provider && setF((x) => ({ ...x, smtpHost: provider.host, smtpPort: provider.port, smtpSecure: false }));

  const save = async () => {
    const body: EmailAccountInput = {
      displayName: f.displayName.trim(), emailAddress: f.emailAddress.trim(), smtpHost: f.smtpHost.trim(),
      smtpPort: Number(f.smtpPort), smtpSecure: f.smtpSecure, smtpUsername: f.smtpUsername.trim() || f.emailAddress.trim(),
    };
    if (f.password) body.password = f.password;
    setSaving(true);
    try {
      if (account) await emailAccountsApi.update(account.id, body);
      else await emailAccountsApi.create({ ...body, password: f.password });
      toast.success(account ? "Email account saved — test the connection again" : "Email account added — test the connection before using it");
      onSaved();
      onClose();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent className="sm:max-w-lg" data-account-form>
        <DialogHeader>
          <DialogTitle>{account ? "Edit email account" : "Add email account (SMTP)"}</DialogTitle>
          <DialogDescription>
            Gmail, Microsoft 365 and Zoho sign-in is not available yet: connect them through their SMTP server with an app password.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2 space-y-1"><Label htmlFor="ea-name">Display name</Label>
            <Input id="ea-name" value={f.displayName} onChange={(e) => set("displayName", e.target.value)} placeholder="Reports" /></div>
          <div className="col-span-2 space-y-1"><Label htmlFor="ea-email">Email address</Label>
            <Input id="ea-email" type="email" value={f.emailAddress} onChange={(e) => set("emailAddress", e.target.value)} placeholder="reports@yourcompany.com" /></div>
          <div className="space-y-1"><Label htmlFor="ea-host">SMTP server</Label>
            <Input id="ea-host" value={f.smtpHost} onChange={(e) => set("smtpHost", e.target.value)} placeholder={provider?.host ?? "smtp.yourcompany.com"}
              aria-invalid={hostIsEmail || undefined} className={hostIsEmail ? "border-destructive" : undefined} /></div>
          <div className="space-y-1"><Label htmlFor="ea-port">Port</Label>
            <Input id="ea-port" inputMode="numeric" value={f.smtpPort} onChange={(e) => set("smtpPort", e.target.value.replace(/\D/g, ""))} /></div>
          {hostIsEmail && (
            <p className="col-span-2 -mt-1 text-xs text-destructive" data-host-error>
              SMTP server is the mail server&apos;s host name (e.g. {provider?.host ?? "smtp.yourcompany.com"}), not an email address.
            </p>
          )}
          {provider && (
            <div className="col-span-2 rounded-md border bg-muted/40 p-2 text-xs" data-provider-hint>
              <div className="flex items-center justify-between gap-2">
                <span><b>{provider.name}</b>: server {provider.host}, port {provider.port} (STARTTLS).</span>
                {(f.smtpHost.trim().toLowerCase() !== provider.host || f.smtpPort !== provider.port || f.smtpSecure) && (
                  <Button type="button" size="sm" variant="outline" className="h-7" onClick={useProvider} data-use-provider>Use these settings</Button>
                )}
              </div>
              <p className="mt-1 text-muted-foreground">{provider.help}</p>
            </div>
          )}
          <div className="col-span-2 flex items-center gap-2">
            <Switch id="ea-secure" checked={f.smtpSecure} onCheckedChange={(v) => { set("smtpSecure", v); if (v && f.smtpPort === "587") set("smtpPort", "465"); if (!v && f.smtpPort === "465") set("smtpPort", "587"); }} />
            <Label htmlFor="ea-secure">Use SSL/TLS from the start (port 465). Off = STARTTLS (port 587).</Label>
          </div>
          <div className="space-y-1"><Label htmlFor="ea-user">User name</Label>
            <Input id="ea-user" value={f.smtpUsername} onChange={(e) => set("smtpUsername", e.target.value)} placeholder="Same as email address" autoComplete="off" /></div>
          <div className="space-y-1"><Label htmlFor="ea-pass">Password</Label>
            <Input id="ea-pass" type="password" value={f.password} onChange={(e) => set("password", e.target.value)} autoComplete="new-password"
              placeholder={account?.hasCredential ? "Saved — leave empty to keep" : "App password"} /></div>
        </div>
        <p className="text-xs text-muted-foreground">The password is encrypted on the server and never shown again.</p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={saving || hostIsEmail} data-account-save>{saving ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Person = { id: string; name: string; email?: string };
type Role = { id: string; name: string };

function AccessDialog({ account, onClose }: { account: EmailAccount | null; onClose: () => void }) {
  const [rows, setRows] = React.useState<AccessEntry[]>([]);
  const [users, setUsers] = React.useState<Person[]>([]);
  const [roles, setRoles] = React.useState<Role[]>([]);
  const [who, setWho] = React.useState("");
  const [rights, setRights] = React.useState({ canRead: false, canSend: true, canManage: false });
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!account) return;
    setWho("");
    emailAccountsApi.access(account.id).then(setRows).catch((e) => toast.error(errorText(e)));
    api.get<any>("/users").then((u) => {
      const list = Array.isArray(u) ? u : u?.users ?? u?.data ?? u?.rows ?? [];
      setUsers(list.map((x: any) => ({ id: String(x.id), name: x.name || x.email, email: x.email })));
    }).catch(() => setUsers([]));
    api.get<any>("/roles").then((r) => setRoles((Array.isArray(r) ? r : r?.data ?? []).map((x: any) => ({ id: String(x.id), name: x.name })))).catch(() => setRoles([]));
  }, [account]);

  const grant = async () => {
    if (!account || !who) return;
    const [kind, id] = who.split(":");
    setBusy(true);
    try {
      setRows(await emailAccountsApi.setAccess(account.id, { userId: kind === "u" ? id : null, roleId: kind === "r" ? id : null, ...rights }));
      setWho("");
      toast.success("Access saved");
    } catch (e) { toast.error(errorText(e)); } finally { setBusy(false); }
  };
  const remove = async (x: AccessEntry) => {
    if (!account) return;
    try { setRows(await emailAccountsApi.removeAccess(account.id, x.id)); } catch (e) { toast.error(errorText(e)); }
  };

  return (
    <Dialog open={!!account} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-2xl" data-access-dialog>
        <DialogHeader>
          <DialogTitle>Who can use {account?.emailAddress}</DialogTitle>
          <DialogDescription>Send = may pick this mailbox as the sender of a Scheduled Report. Manage = may edit, test and share it.</DialogDescription>
        </DialogHeader>
        <Table>
          <TableHeader><TableRow><TableHead>User / role</TableHead><TableHead>Read</TableHead><TableHead>Send</TableHead><TableHead>Manage</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>
            {rows.length === 0 && <TableRow><TableCell colSpan={5} className="text-muted-foreground">Only email administrators can use this mailbox.</TableCell></TableRow>}
            {rows.map((x) => (
              <TableRow key={x.id} data-access-row>
                <TableCell>{x.roleId ? <span>Role: {x.roleName}</span> : <span>{x.userName} <span className="text-muted-foreground text-xs">{x.userEmail}</span></span>}</TableCell>
                <TableCell>{x.canRead ? "✓" : ""}</TableCell><TableCell>{x.canSend ? "✓" : ""}</TableCell><TableCell>{x.canManage ? "✓" : ""}</TableCell>
                <TableCell className="text-right"><Button size="sm" variant="ghost" onClick={() => remove(x)} aria-label="Remove access" title="Remove access"><Trash2 className="size-4" /></Button></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <div className="flex flex-wrap items-end gap-3 border-t pt-3">
          <div className="min-w-56 flex-1 space-y-1">
            <Label>Grant to</Label>
            <NativeSelect value={who} onChange={(e) => setWho(e.target.value)} data-access-who>
              <option value="">Choose a user or role…</option>
              {roles.length > 0 && <optgroup label="Roles">{roles.map((r) => <option key={r.id} value={`r:${r.id}`}>{r.name}</option>)}</optgroup>}
              {users.length > 0 && <optgroup label="Users">{users.map((u) => <option key={u.id} value={`u:${u.id}`}>{u.name}{u.email && u.email !== u.name ? ` (${u.email})` : ""}</option>)}</optgroup>}
            </NativeSelect>
          </div>
          {(["canRead", "canSend", "canManage"] as const).map((k) => (
            <label key={k} className="flex items-center gap-1 text-sm">
              <Checkbox checked={rights[k]} onCheckedChange={(v) => setRights((r) => ({ ...r, [k]: v === true }))} />
              {k === "canRead" ? "Read" : k === "canSend" ? "Send" : "Manage"}
            </label>
          ))}
          <Button onClick={grant} disabled={!who || busy} data-access-grant>Grant</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function EmailAccounts() {
  const [data, setData] = React.useState<EmailAccountList | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [showDisconnected, setShowDisconnected] = React.useState(false);
  const [editing, setEditing] = React.useState<{ open: boolean; account: EmailAccount | null }>({ open: false, account: null });
  const [sharing, setSharing] = React.useState<EmailAccount | null>(null);
  const [testing, setTesting] = React.useState<string | null>(null);
  const [certOf, setCertOf] = React.useState<EmailAccount | null>(null);
  const { ask, dialog } = useConfirm();

  const load = React.useCallback(async () => {
    try { setData(await emailAccountsApi.list(showDisconnected)); setError(null); } catch (e) { setError(errorText(e)); }
  }, [showDisconnected]);
  React.useEffect(() => { void load(); }, [load]);

  const test = async (a: EmailAccount) => {
    setTesting(a.id);
    try {
      const r = await emailAccountsApi.test(a.id);
      if (r.ok) toast.success(r.result || "Connection works");
      else if (r.certificate) toast.warning("The mail server uses a certificate that is not trusted yet — review it below.");
      else toast.error(r.result || "Connection failed");
      await load();
      // A certificate problem: show the certificate right away (an administrator can trust the company's own one there).
      if (!r.ok && r.certificate) setCertOf(r.account);
    } catch (e) { toast.error(errorText(e)); } finally { setTesting(null); }
  };

  const accounts = data?.accounts ?? [];
  return (
    <div className="space-y-4 p-4" data-email-accounts>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">Email Accounts</h1>
          <p className="text-sm text-muted-foreground">Company mailboxes NexusCore sends from. Scheduled Reports use them.</p>
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 text-sm"><Switch checked={showDisconnected} onCheckedChange={setShowDisconnected} /> Show disconnected</label>
          <Button variant="outline" size="sm" onClick={load}><RefreshCw className="size-4" /></Button>
          {data?.rights.create && (
            <Button size="sm" onClick={() => setEditing({ open: true, account: null })} disabled={!data.encryptionReady} data-add-account>
              <Plus className="size-4" /> Add account
            </Button>
          )}
        </div>
      </div>

      {error && <Card><CardContent className="py-6 text-sm text-destructive" data-load-error>{error}</CardContent></Card>}
      {data && !data.encryptionReady && (
        <Card className="border-amber-400"><CardContent className="py-4 text-sm" data-encryption-missing>
          Mailbox passwords cannot be stored yet: the server has no encryption key (NEXUSCORE_SECRETS_KEY). Ask your administrator to set it.
        </CardContent></Card>
      )}

      {data && accounts.length === 0 && !error && (
        <Card><CardHeader><CardTitle className="flex items-center gap-2"><Mail className="size-5" /> No email accounts yet</CardTitle>
          <CardDescription>{data.rights.create ? "Add the company mailbox reports should come from." : "An email administrator has not shared a mailbox with you."}</CardDescription></CardHeader></Card>
      )}

      {accounts.length > 0 && (
        <Card><CardContent className="p-0">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Mailbox</TableHead><TableHead>Server</TableHead><TableHead>Status</TableHead><TableHead>Last test</TableHead><TableHead className="text-right">Actions</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {accounts.map((a) => {
                const live = a.status !== "disconnected";
                return (
                  <TableRow key={a.id} data-account-row={a.emailAddress}>
                    <TableCell>
                      <div className="flex items-center gap-2 font-medium">{a.displayName}{a.isDefault && <Badge variant="outline" className="gap-1"><Star className="size-3" />Default</Badge>}{a.tlsPinSha256 && <Badge variant="outline" className="gap-1" title={`Own certificate trusted: ${a.tlsPinSubject ?? ""}`} data-account-pinned><ShieldCheck className="size-3" />Own certificate</Badge>}</div>
                      <div className="text-xs text-muted-foreground">{a.emailAddress}</div>
                    </TableCell>
                    <TableCell className="text-sm">{a.smtpHost}:{a.smtpPort} <span className="text-xs text-muted-foreground">{a.smtpSecure ? "SSL/TLS" : "STARTTLS"}</span></TableCell>
                    <TableCell>
                      <EmailStatusBadge status={a.status} />
                      {a.lastError && (a.status === "error" || a.status === "reauth-required") && <div className="mt-1 max-w-md whitespace-normal break-words text-xs text-destructive" data-account-error>{a.lastError}</div>}
                    </TableCell>
                    <TableCell className="text-sm">{a.lastTestAt ? <>{fmtDateTime(a.lastTestAt)} {a.lastTestOk ? <ShieldCheck className="inline size-4 text-green-600" /> : null}</> : "Never"}</TableCell>
                    <TableCell className="text-right">
                      {live && (
                        <div className="flex justify-end gap-1">
                          {a.my.manage && <Button size="sm" variant="outline" onClick={() => test(a)} disabled={testing === a.id} data-test-account>
                            <PlugZap className="size-4" />{testing === a.id ? "Testing…" : "Test"}</Button>}
                          {a.my.manage && <Button size="sm" variant="ghost" onClick={() => setEditing({ open: true, account: a })} aria-label="Edit" title="Edit"><Pencil className="size-4" /></Button>}
                          {a.my.manage && <Button size="sm" variant="ghost" onClick={() => setCertOf(a)} aria-label="Certificate" title="Certificate" data-cert-account><FileKey className="size-4" /></Button>}
                          {a.my.manage && <Button size="sm" variant="ghost" onClick={() => setSharing(a)} aria-label="Access" title="Access" data-share-account><Users className="size-4" /></Button>}
                          {data?.rights.admin && !a.isDefault && (
                            <Button size="sm" variant="ghost" aria-label="Make default" title="Make default" onClick={() => ask({
                              title: "Make this the default mailbox?", action: "Make default",
                              description: `${a.emailAddress} will be pre-selected as the sender of new Scheduled Reports. Existing schedules keep their sender.`,
                              run: async () => { try { await emailAccountsApi.setDefault(a.id); await load(); } catch (e) { toast.error(errorText(e)); } },
                            })}><Star className="size-4" /></Button>
                          )}
                          {data?.rights.remove && (
                            <Button size="sm" variant="ghost" aria-label="Disconnect" title="Disconnect" data-disconnect-account onClick={() => ask({
                              title: `Disconnect ${a.emailAddress}?`, action: "Disconnect", destructive: true,
                              description: "The saved password is deleted and nothing can be sent from this mailbox. Its send history is kept. It is refused while active or paused Scheduled Reports still use it — move them to another mailbox first.",
                              run: async () => { try { await emailAccountsApi.disconnect(a.id); toast.success("Disconnected"); await load(); } catch (e) { toast.error(errorText(e)); } },
                            })}><Trash2 className="size-4" /></Button>
                          )}
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent></Card>
      )}

      <AccountForm open={editing.open} account={editing.account} onClose={() => setEditing({ open: false, account: null })} onSaved={load} />
      <AccessDialog account={sharing} onClose={() => setSharing(null)} />
      <CertificateDialog account={certOf} isAdmin={!!data?.rights.admin} onClose={() => setCertOf(null)} onChanged={load} />
      {dialog}
    </div>
  );
}
