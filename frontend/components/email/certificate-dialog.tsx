"use client";

import * as React from "react";
import { toast } from "sonner";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { emailAccountsApi, type EmailAccount, type ServerCertificateInfo } from "@/lib/email/api";
import { errorText, fmtDateTime } from "./confirm-dialog";

// The mail server's TLS certificate, and — for a company's own (self-signed) certificate — trusting exactly that
// certificate for this mailbox. Connections stay encrypted and verified: only a certificate with this fingerprint
// is accepted afterwards. Trusting needs a mailbox administrator (email-accounts:update) and an explicit confirmation.

export function CertificateDialog({ account, isAdmin, onClose, onChanged }: {
  account: EmailAccount | null; isAdmin: boolean; onClose: () => void; onChanged: () => void;
}) {
  const [cert, setCert] = React.useState<ServerCertificateInfo | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [confirmed, setConfirmed] = React.useState(false);
  const [alsoOthers, setAlsoOthers] = React.useState(true);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    if (!account) return;
    setCert(null); setError(null); setConfirmed(false); setAlsoOthers(true);
    try { setCert(await emailAccountsApi.certificate(account.id)); } catch (e) { setError(errorText(e)); }
  }, [account]);
  React.useEffect(() => { void load(); }, [load]);

  const trust = async () => {
    if (!account || !cert) return;
    setBusy(true);
    try {
      const others = alsoOthers ? cert.sameServer.filter((o) => !o.trustsThis) : [];
      await emailAccountsApi.trustCertificate(account.id, cert.sha256, others.length > 0);
      const r = await emailAccountsApi.test(account.id);
      if (r.ok) toast.success(`Certificate trusted — the connection works${others.length ? ` (also trusted for ${others.length} more mailbox${others.length > 1 ? "es" : ""})` : ""}`);
      else toast.error(r.result || "Certificate trusted, but the test failed");
      // The other mailboxes are tested too, so their status is current (each signs in with its own password).
      for (const o of others) {
        try { const t = await emailAccountsApi.test(o.id); if (!t.ok) toast.error(`${o.emailAddress}: ${t.result}`); } catch (e) { toast.error(`${o.emailAddress}: ${errorText(e)}`); }
      }
      onChanged();
      onClose();
    } catch (e) { toast.error(errorText(e)); } finally { setBusy(false); }
  };
  const untrust = async () => {
    if (!account) return;
    setBusy(true);
    try { await emailAccountsApi.untrustCertificate(account.id); toast.success("Trust removed"); onChanged(); await load(); }
    catch (e) { toast.error(errorText(e)); } finally { setBusy(false); }
  };

  const changed = !!cert && !!cert.pinnedSha256 && !cert.pinned;
  return (
    <Dialog open={!!account} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="sm:max-w-2xl" data-certificate-dialog>
        <DialogHeader>
          <DialogTitle>Mail server certificate — {account?.smtpHost}:{account?.smtpPort}</DialogTitle>
          <DialogDescription>Read from the server just now. No password and no message were sent.</DialogDescription>
        </DialogHeader>

        {error && <p className="text-sm text-destructive" data-cert-error>{error}</p>}
        {!cert && !error && <p className="text-sm text-muted-foreground">Reading the certificate…</p>}

        {cert && (
          <div className="space-y-3 text-sm">
            {cert.trusted ? (
              <p className="flex items-center gap-2 text-green-700" data-cert-state="public"><ShieldCheck className="size-4" />Issued by a recognized authority for this server name — nothing needs trusting.</p>
            ) : cert.pinned ? (
              <p className="flex items-center gap-2 text-green-700" data-cert-state="pinned"><ShieldCheck className="size-4" />Trusted for this mailbox{account?.tlsPinnedAt ? ` on ${fmtDateTime(account.tlsPinnedAt)}` : ""}. Only this exact certificate is accepted.</p>
            ) : changed ? (
              <p className="flex items-start gap-2 text-destructive" data-cert-state="changed"><ShieldAlert className="mt-0.5 size-4 shrink-0" />The server presents a DIFFERENT certificate than the one trusted for this mailbox. Trust it only if your mail administrator confirms they renewed it.</p>
            ) : (
              <p className="flex items-start gap-2 text-amber-700" data-cert-state="untrusted"><ShieldAlert className="mt-0.5 size-4 shrink-0" />
                {cert.selfSigned ? "This certificate is self-signed (made by the server's owner, not a recognized authority)." : `This certificate is not trusted (${cert.trustError}).`}
                {" "}If this is your company&apos;s own mail server, a mailbox administrator can trust exactly this certificate.</p>
            )}

            <dl className="grid grid-cols-[9rem_1fr] gap-x-3 gap-y-1 rounded-md border p-3">
              <dt className="text-muted-foreground">Issued to</dt><dd data-cert-subject>{cert.subject}</dd>
              <dt className="text-muted-foreground">Issued by</dt><dd>{cert.issuer}</dd>
              {cert.altNames && <><dt className="text-muted-foreground">Names</dt><dd>{cert.altNames}</dd></>}
              <dt className="text-muted-foreground">Valid</dt><dd className={cert.expired ? "text-destructive" : ""}>{fmtDateTime(cert.validFrom)} – {fmtDateTime(cert.validTo)}{cert.expired ? " (expired)" : ""}</dd>
              <dt className="text-muted-foreground">SHA-256</dt><dd className="break-all font-mono text-xs" data-cert-sha>{cert.sha256}</dd>
            </dl>

            {cert.sameServer.some((o) => o.trustsThis) && !cert.pinned && (
              <p className="text-muted-foreground" data-cert-trusted-elsewhere>
                This same certificate is already trusted for {cert.sameServer.filter((o) => o.trustsThis).map((o) => o.emailAddress).join(", ")} on this server.
              </p>
            )}
            {!cert.trusted && !cert.pinned && !cert.expired && isAdmin && cert.sameServer.some((o) => !o.trustsThis) && (
              <label className="flex items-start gap-2">
                <Checkbox checked={alsoOthers} onCheckedChange={(v) => setAlsoOthers(v === true)} data-cert-also-others />
                <span>Also trust it for the other mailboxes on this server: {cert.sameServer.filter((o) => !o.trustsThis).map((o) => o.emailAddress).join(", ")}</span>
              </label>
            )}
            {!cert.trusted && !cert.pinned && !cert.expired && isAdmin && (
              <label className="flex items-start gap-2">
                <Checkbox checked={confirmed} onCheckedChange={(v) => setConfirmed(v === true)} data-cert-confirm />
                <span>I have confirmed with our mail administrator that this is our own mail server&apos;s certificate (compare the SHA-256 above with the one on the server).</span>
              </label>
            )}
            {!cert.trusted && !cert.pinned && !isAdmin && <p className="text-muted-foreground">Ask a mailbox administrator to review and trust it.</p>}
          </div>
        )}

        <DialogFooter>
          {isAdmin && account?.tlsPinSha256 && <Button variant="outline" onClick={untrust} disabled={busy} data-cert-untrust>Remove trust</Button>}
          <Button variant="outline" onClick={onClose} disabled={busy}>Close</Button>
          {cert && !cert.trusted && !cert.pinned && !cert.expired && isAdmin && (
            <Button onClick={trust} disabled={!confirmed || busy} data-cert-trust>{busy ? "Trusting…" : "Trust this certificate"}</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
