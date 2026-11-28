// Browser client for the self-hosted AI assistant (backend: nexuscore-backend/src/modules/ai-assistant).
// Same base URL and bearer token as lib/api.ts. The chat endpoint is Server-Sent Events read with
// fetch() (EventSource cannot send the Authorization header), so Stop is an AbortController.
import { API_BASE_URL } from "@/lib/api";

export const AI_ACCEPTED_EXTENSIONS = ["pdf", "docx", "xlsx", "csv", "txt"] as const;
export const AI_ACCEPT_ATTRIBUTE = ".pdf,.docx,.xlsx,.csv,.txt";
export const AI_MAX_FILE_BYTES = 10 * 1024 * 1024;
export const AI_MAX_CHAT_FILES = 3;

export interface AiFileInfo {
  id: string;
  fileName: string;
  mimeType: string;
  kind: string | null;
  createdAt: string;
  sizeBytes?: number;
  pageCount?: number;
  sheetCount?: number;
  chars?: number;
  sourceTruncated?: boolean;
  warnings?: string[];
}

export interface ChatSource {
  files: Array<{ id: string; fileName: string; kind: string | null; pageCount?: number; sheetCount?: number }>;
  charsTotal: number;
  charsUsed: number;
  truncated: boolean;
  warnings: string[];
  /** Present when a long document's summary is made in parts and then combined. */
  chunked?: { parts: number; locations: string[] };
}

/**
 * Live status, exactly as the server reports it (never estimated in the browser):
 *  - prompt: the model server processing the prompt — `processed` of `total` tokens, `cached` of them
 *    reused from its prompt cache (`part`/`parts` during a split summary);
 *  - generating: `tokens` written so far (extraction).
 */
export type AiProgress =
  | { stage: "prompt"; processed: number; total: number; cached: number; part?: number; parts?: number }
  | { stage: "generating"; tokens: number };

/** Real queue position (1 = next) while waiting for the model. */
export interface AiQueued {
  position: number;
  part?: number;
  parts?: number;
}

/** A split summary moved to its next step. */
export interface AiPartStep {
  stage: "notes" | "combining";
  part: number;
  parts: number;
}

export interface ExtractedField {
  key: string;
  label: string;
  type: "string" | "number" | "date" | "enum";
  value: string | number | null;
  rawValue: string | null;
  confidence: "high" | "medium" | "low" | null;
  evidence: string | null;
  page: number | null;
  verified: boolean;
}

export interface ExtractedLineItem {
  description: string | null;
  quantity: number | null;
  unit: string | null;
  unitPrice: number | null;
  amount: number | null;
  evidence: string | null;
  page: number | null;
  verified: boolean;
}

export interface ExtractionResult {
  documentType: string | null;
  fields: ExtractedField[];
  lineItems: ExtractedLineItem[];
  missingFields: string[];
  warnings: string[];
  source: { fileId: string; fileName: string; kind: string | null; pageCount?: number; sheetCount?: number; charsTotal: number; charsUsed: number; truncated: boolean };
  model: string;
  generatedAt: string;
}

/** Bill of Materials extraction (profile "bom"): values exactly as written; null = not stated. */
export interface BomEntry {
  group: string | null;
  placement: string | null;
  materialRef: string | null;
  description: string | null;
  comment: string | null;
  csrAttribute: string | null;
  composition: string | null;
  specification: string | null;
  statedQty: string | null;
  consumption: string | null;
  colors: string | null;
  evidence: string | null;
  page: number | null;
  verified: boolean;
  unverifiedFields: string[];
}

export interface BomExtraction {
  profile: "bom";
  entries: BomEntry[];
  groups: Array<{ name: string; found: number; declared: number | null }>;
  declared: { groups: number | null; entries: number | null };
  complete: boolean;
  warnings: string[];
  source: { fileId: string; fileName: string; kind: string | null; pageCount?: number; pagesUsed: string[]; wholeDocument: boolean; charsTotal: number; charsUsed: number; truncated: boolean };
  model: string;
  generatedAt: string;
}

export interface HistoryTurn {
  role: "user" | "assistant";
  content: string;
}

export class AiAssistantError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = "AiAssistantError";
  }
}

const isAbort = (e: unknown) => e instanceof DOMException && e.name === "AbortError";

function authHeader(): Record<string, string> {
  const token = typeof window !== "undefined" ? localStorage.getItem("auth_token") : null;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function messageFor(status: number, serverMessage?: string): string {
  if (status === 401) return "Your session has expired. Please sign in again.";
  if (status === 429) return "Too many requests. Please wait a minute and try again.";
  if (status === 0) return "Cannot reach the server. Check your connection and try again.";
  if (serverMessage) return serverMessage;
  if (status === 404) return "The file was not found. It may have been deleted.";
  return "Something went wrong. Please try again.";
}

async function errorFrom(res: Response): Promise<AiAssistantError> {
  let message: string | undefined;
  try {
    const body = await res.json();
    message = Array.isArray(body?.message) ? body.message.join(" ") : body?.message;
  } catch {
    /* not JSON */
  }
  return new AiAssistantError(messageFor(res.status, message), res.status);
}

async function request(path: string, init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}/ai-assistant${path}`, { cache: "no-store", ...init, headers: { ...authHeader(), ...(init.headers ?? {}) } });
  } catch (e) {
    if (isAbort(e)) throw e;
    throw new AiAssistantError(messageFor(0), 0);
  }
  if (!res.ok) throw await errorFrom(res);
  return res;
}

const unwrap = async <T>(res: Response): Promise<T> => {
  const body = await res.json();
  return (body && typeof body === "object" && "success" in body ? body.data : body) as T;
};

/** Client-side pre-check (the server validates again): returns an error message or null. */
export function checkAiFile(file: { name: string; size: number }): string | null {
  const ext = file.name.includes(".") ? file.name.split(".").pop()!.toLowerCase() : "";
  if (!(AI_ACCEPTED_EXTENSIONS as readonly string[]).includes(ext)) {
    return "Not supported. Use PDF (with selectable text), Word (.docx), Excel (.xlsx), CSV or TXT.";
  }
  if (file.size > AI_MAX_FILE_BYTES) return "File is larger than 10 MB.";
  if (file.size === 0) return "File is empty.";
  return null;
}

export async function uploadAiFile(file: File, signal?: AbortSignal): Promise<AiFileInfo> {
  const fd = new FormData();
  fd.append("file", file);
  return unwrap<AiFileInfo>(await request("/files", { method: "POST", body: fd, signal }));
}

export async function deleteAiFile(id: string): Promise<void> {
  await request(`/files/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function extractAiData(fileId: string, signal?: AbortSignal): Promise<ExtractionResult> {
  return unwrap<ExtractionResult>(
    await request("/extract", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fileId }), signal })
  );
}

/** A model choice for the selector, as the server reports it (never a key or URL). */
export interface AiProvider {
  id: "local" | "openai" | "anthropic" | "google";
  label: string;
  kind: "local" | "external";
  available: boolean;
  reason: string | null;
  models: Array<{ id: string; label: string }>;
  billing: string;
}

/** The self-hosted model and every external provider with its approved models (or why it is unavailable). */
export async function getAiModels(signal?: AbortSignal): Promise<AiProvider[]> {
  const body = await unwrap<{ providers: AiProvider[] }>(await request("/models", { method: "GET", signal }));
  return Array.isArray(body?.providers) ? body.providers : [];
}

/** Where a chat request runs; external providers need the user's consent for the conversation. */
export interface AiModelChoice {
  provider: AiProvider["id"];
  model: string;
}

export async function getAiHealth(signal?: AbortSignal): Promise<{ available: boolean; model: string; busy: boolean }> {
  return unwrap(await request("/health", { method: "GET", signal }));
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

/** Server progress event -> AiProgress, only when its numbers are really there (else ignored). */
function progressOf(d: any): AiProgress | null {
  if (d?.stage === "prompt" && isNum(d.processed) && isNum(d.total) && isNum(d.cached)) {
    return { stage: "prompt", processed: d.processed, total: d.total, cached: d.cached, ...(isNum(d.part) && isNum(d.parts) ? { part: d.part, parts: d.parts } : {}) };
  }
  if (d?.stage === "generating" && isNum(d.tokens)) return { stage: "generating", tokens: d.tokens };
  return null;
}

const INTERRUPTED = "The connection was interrupted. Please try again.";

/**
 * Reads a Server-Sent Events response, calling onEvent(event, data) for every event whose data is
 * valid JSON (keep-alive comments and malformed events are skipped). A broken connection becomes
 * "The connection was interrupted"; Stop (abort) and AiAssistantErrors thrown by onEvent pass through.
 */
async function readEvents(res: Response, onEvent: (event: string, data: any) => void): Promise<void> {
  if (!res.body) throw new AiAssistantError(messageFor(500), 500);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sep: number;
      while ((sep = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        if (!block.trim() || block.startsWith(":")) continue; // keep-alive comment
        const event = /^event: (.*)$/m.exec(block)?.[1] ?? "message";
        const raw = /^data: (.*)$/m.exec(block)?.[1];
        if (!raw) continue;
        let data: any;
        try {
          data = JSON.parse(raw);
        } catch {
          continue;
        }
        onEvent(event, data);
      }
    }
  } catch (e) {
    if (isAbort(e) || e instanceof AiAssistantError) throw e;
    throw new AiAssistantError(INTERRUPTED, 0);
  } finally {
    reader.releaseLock();
  }
}

interface StatusHandlers {
  onQueued?: (q: AiQueued) => void;
  onProgress?: (p: AiProgress) => void;
}

/**
 * Streams a chat/summary reply. Calls onDelta for every text fragment as it arrives; onQueued /
 * onProgress / onPart with the server's real status. Resolves with the finish reason; rejects with
 * AiAssistantError (or an AbortError after Stop).
 */
export async function streamAiChat(
  body: {
    mode: "summary" | "chat";
    message?: string;
    fileIds?: string[];
    history?: HistoryTurn[];
    provider?: AiModelChoice["provider"];
    model?: string;
    externalConsent?: boolean;
  },
  handlers: StatusHandlers & {
    onMeta?: (source: ChatSource) => void;
    onDelta: (text: string) => void;
    onPart?: (step: AiPartStep) => void;
    signal?: AbortSignal;
  }
): Promise<{ finishReason: string }> {
  const res = await request("/chat/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(body),
    signal: handlers.signal,
  });
  let finishReason = "unknown";
  await readEvents(res, (event, data) => {
    if (event === "meta") handlers.onMeta?.(data.source);
    else if (event === "delta" && typeof data.text === "string") handlers.onDelta(data.text);
    else if (event === "queued" && isNum(data.position)) handlers.onQueued?.(data);
    else if (event === "progress") {
      const p = progressOf(data);
      if (p) handlers.onProgress?.(p);
    } else if (event === "part" && (data.stage === "notes" || data.stage === "combining") && isNum(data.part) && isNum(data.parts)) handlers.onPart?.(data);
    else if (event === "done") finishReason = data.finishReason ?? finishReason;
    else if (event === "error") throw new AiAssistantError(data.message || messageFor(500), 502, data.code);
  });
  return { finishReason };
}

/**
 * Structured extraction, streamed: reports the server's real queue / progress status while it runs
 * and resolves ONLY with the server's final `result` event (validated and evidence-checked on the
 * server). A stream that ends without a result, an `error` event or a malformed result rejects —
 * an incomplete extraction is never returned.
 */
export async function streamAiExtract(fileId: string, handlers?: StatusHandlers & { signal?: AbortSignal; profile?: "standard" }): Promise<ExtractionResult>;
export async function streamAiExtract(fileId: string, handlers: StatusHandlers & { signal?: AbortSignal; profile: "bom" }): Promise<BomExtraction>;
export async function streamAiExtract(
  fileId: string,
  handlers: StatusHandlers & { signal?: AbortSignal; profile?: "standard" | "bom" } = {}
): Promise<ExtractionResult | BomExtraction> {
  const res = await request("/extract/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(handlers.profile === "bom" ? { fileId, profile: "bom" } : { fileId }),
    signal: handlers.signal,
  });
  let result: ExtractionResult | BomExtraction | null = null;
  const reading = readEvents(res, (event, data) => {
    if (event === "queued" && isNum(data.position)) handlers.onQueued?.(data);
    else if (event === "progress") {
      const p = progressOf(data);
      if (p) handlers.onProgress?.(p);
    } else if (event === "error") throw new AiAssistantError(data.message || messageFor(500), 502, data.code);
    else if (event === "result") {
      const r = data?.extraction;
      const valid =
        handlers.profile === "bom"
          ? r?.profile === "bom" && Array.isArray(r.entries) && Array.isArray(r.groups) && Array.isArray(r.warnings) && !!r.source
          : !!r && Array.isArray(r.fields) && Array.isArray(r.lineItems) && !!r.source;
      if (!valid) throw new AiAssistantError("The extraction result could not be read. Please try again.", 502, "bad_response");
      result = r as ExtractionResult | BomExtraction;
    }
  });
  try {
    await reading;
  } catch (e) {
    // The complete result had already arrived; a connection drop after it loses nothing.
    if (!(result && e instanceof AiAssistantError && e.status === 0)) throw e;
  }
  if (!result) throw new AiAssistantError("The extraction did not complete, so no data is shown. Please try again.", 0, "incomplete");
  return result;
}
