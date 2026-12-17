-- Email Accounts: a mailbox administrator may trust ONE specific TLS certificate of a mail server whose certificate
-- is not issued by a recognized authority (e.g. a company's own self-signed certificate). Connections to that account
-- then accept exactly this certificate (same SHA-256 fingerprint) and nothing else; TLS stays on and verified.
-- Additive only: nullable columns, no existing value changes. Rollback: drop these six columns.
ALTER TABLE "EmailAccount"
  ADD COLUMN IF NOT EXISTS "tlsPinSha256"    VARCHAR(100),
  ADD COLUMN IF NOT EXISTS "tlsPinCert"      TEXT,          -- the certificate (PEM, public — not a secret)
  ADD COLUMN IF NOT EXISTS "tlsPinSubject"   VARCHAR(300),
  ADD COLUMN IF NOT EXISTS "tlsPinExpiresAt" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "tlsPinnedBy"     TEXT,
  ADD COLUMN IF NOT EXISTS "tlsPinnedAt"     TIMESTAMPTZ;
