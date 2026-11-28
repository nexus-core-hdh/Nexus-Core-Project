// External AI providers for AI Chat V2 (OpenAI, Anthropic, Google) — SERVER-SIDE configuration only.
// Read on each use (like ai-assistant.config.ts), so tests and admins can change process.env.
//
//  - Credentials: AI_OPENAI_API_KEY, AI_ANTHROPIC_API_KEY, AI_GOOGLE_API_KEY. Deliberately NOT the
//    providers' default names (OPENAI_API_KEY, ANTHROPIC_API_KEY, ...): those are also read by other
//    tools on a developer's machine — e.g. an ANTHROPIC_API_KEY in a shell switches Claude Code itself
//    to API-key billing.
//  - Models: only administrator-approved model ids, comma-separated in AI_<PROVIDER>_MODELS. There is
//    no built-in default list: a provider with a key but no approved model is "not configured".
//  - Optional AI_<PROVIDER>_BASE_URL (a company proxy / gateway; also used by tests).
//  - Optional AI_<PROVIDER>_MAX_OUTPUT_TOKENS (per-provider output cap; defaults to the local budgets).
// Nothing here is ever sent to the browser except provider names, model ids and availability reasons
// (see publicProviders) — never a key, never a base URL.

export type ExternalProviderId = 'openai' | 'anthropic' | 'google';
export const EXTERNAL_PROVIDERS: ExternalProviderId[] = ['openai', 'anthropic', 'google'];
export const PROVIDER_LABELS: Record<ExternalProviderId | 'local', string> = {
  local: 'Qwen3 4B (self-hosted)',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google',
};

export interface ExternalProviderConfig {
  id: ExternalProviderId;
  /** undefined when unset OR still a template placeholder (see isPlaceholder). */
  apiKey: string | undefined;
  /** True when AI_<P>_API_KEY is set but is a template placeholder, not a credential. */
  apiKeyPlaceholder: boolean;
  baseUrl: string | undefined;
  /** Approved model ids — valid format, placeholders removed. */
  models: string[];
  /** How many entries of AI_<P>_MODELS were dropped (placeholder or invalid format). */
  rejectedModels: number;
  maxOutputTokens: number | undefined;
}

const env = (name: string) => {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : undefined;
};

const MODEL_ID = /^[A-Za-z0-9._:/-]{1,100}$/;

/**
 * Template text left in .env instead of a real value ("YOUR_OPENAI_API_KEY", "<api-key>",
 * "changeme", "sk-...", "xxxx"). Real provider keys and model ids are never ALL_CAPS_WITH_UNDERSCORES
 * (keys are mixed-case random strings; model ids are lower-case, e.g. "gpt-…", "claude-…", "gemini-…"),
 * so such values are treated as "not configured" instead of being offered to users and failing with
 * 401/404 at request time.
 */
export function isPlaceholder(value: string): boolean {
  const v = value.trim();
  if (/(^|[^a-z])(your|placeholder|change[_-]?me|replace[_-]?me|insert|paste|example)([^a-z]|$)/i.test(v)) return true;
  if (/[<>]|\.\.\.|^x{3,}$|^[*•]+$/i.test(v)) return true;
  return /^[A-Z0-9_]+$/.test(v) && /[A-Z]/.test(v) && v.includes('_');
}

export function externalProviderConfig(id: ExternalProviderId): ExternalProviderConfig {
  const P = id.toUpperCase();
  const max = Number(env(`AI_${P}_MAX_OUTPUT_TOKENS`));
  const rawKey = env(`AI_${P}_API_KEY`);
  const apiKeyPlaceholder = !!rawKey && isPlaceholder(rawKey);
  const listed = (env(`AI_${P}_MODELS`) ?? '')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
  const models = listed.filter((m) => MODEL_ID.test(m) && !isPlaceholder(m));
  return {
    id,
    apiKey: apiKeyPlaceholder ? undefined : rawKey,
    apiKeyPlaceholder,
    baseUrl: env(`AI_${P}_BASE_URL`),
    models,
    rejectedModels: listed.length - models.length,
    maxOutputTokens: Number.isFinite(max) && max >= 64 ? Math.floor(max) : undefined,
  };
}

/** Why a provider cannot be used (null = usable). Fixed strings naming the setting, never a value. */
export function unavailableReason(c: ExternalProviderConfig): string | null {
  const P = c.id.toUpperCase();
  if (c.apiKeyPlaceholder) return `Not configured: AI_${P}_API_KEY on the server still contains a placeholder, not a real API key.`;
  if (!c.apiKey) return `Not configured: the administrator has not set AI_${P}_API_KEY on the server.`;
  if (!c.models.length) {
    return c.rejectedModels
      ? `Not configured: AI_${P}_MODELS on the server contains only placeholder or invalid model ids.`
      : `Not configured: no approved models (AI_${P}_MODELS) on the server.`;
  }
  return null;
}

export interface PublicProvider {
  id: ExternalProviderId | 'local';
  label: string;
  kind: 'local' | 'external';
  available: boolean;
  reason: string | null;
  models: Array<{ id: string; label: string }>;
  /** Shown to the user: where the data goes and who pays. */
  billing: string;
}

/** What the browser may know: names, approved model ids, availability — no keys, no URLs. */
export function publicProviders(localModel: string): PublicProvider[] {
  const local: PublicProvider = {
    id: 'local',
    label: PROVIDER_LABELS.local,
    kind: 'local',
    available: true,
    reason: null,
    models: [{ id: localModel, label: PROVIDER_LABELS.local }],
    billing: 'Runs on the company server. No external API cost; documents stay on the company server.',
  };
  return [
    local,
    ...EXTERNAL_PROVIDERS.map((id): PublicProvider => {
      const c = externalProviderConfig(id);
      const reason = unavailableReason(c);
      return {
        id,
        label: PROVIDER_LABELS[id],
        kind: 'external',
        available: !reason,
        reason,
        models: reason ? [] : c.models.map((m) => ({ id: m, label: m })),
        billing: `External service: messages and documents are sent to ${PROVIDER_LABELS[id]} and usage is billed to the organization's ${PROVIDER_LABELS[id]} API account.`,
      };
    }),
  ];
}
