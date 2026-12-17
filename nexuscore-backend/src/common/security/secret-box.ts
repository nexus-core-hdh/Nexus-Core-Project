import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

// Encryption at rest for stored credentials (email account passwords / provider tokens).
// AES-256-GCM with the server key NEXUSCORE_SECRETS_KEY (32 bytes, base64 or 64 hex characters).
// Stored form: "v1:<iv>:<tag>:<ciphertext>" (base64 parts). The key never leaves the server and a
// decrypted value is never returned to a client or written to a log. Without a valid key nothing can
// be stored or read: the caller gets a clear configuration error instead of a plaintext fallback.

export class SecretKeyMissingError extends Error {
  constructor() {
    super('Credential encryption is not configured on the server (NEXUSCORE_SECRETS_KEY: 32 bytes, base64 or hex).');
  }
}

function keyFrom(raw: string | undefined): Buffer | null {
  const v = (raw ?? '').trim();
  if (!v) return null;
  const key = /^[0-9a-f]{64}$/i.test(v) ? Buffer.from(v, 'hex') : Buffer.from(v, 'base64');
  return key.length === 32 ? key : null;
}

/** Whether a valid NEXUSCORE_SECRETS_KEY is configured. */
export function secretsConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!keyFrom(env.NEXUSCORE_SECRETS_KEY);
}

export function sealSecret(value: unknown, env: NodeJS.ProcessEnv = process.env): string {
  const key = keyFrom(env.NEXUSCORE_SECRETS_KEY);
  if (!key) throw new SecretKeyMissingError();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join(':');
}

export function openSecret<T = unknown>(sealed: string, env: NodeJS.ProcessEnv = process.env): T {
  const key = keyFrom(env.NEXUSCORE_SECRETS_KEY);
  if (!key) throw new SecretKeyMissingError();
  const [v, iv, tag, body] = String(sealed ?? '').split(':');
  if (v !== 'v1' || !iv || !tag || !body) throw new Error('Stored credential is not in a readable format');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  // A wrong key or a tampered value fails authentication here (GCM) instead of returning garbage.
  const text = Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8');
  return JSON.parse(text) as T;
}
