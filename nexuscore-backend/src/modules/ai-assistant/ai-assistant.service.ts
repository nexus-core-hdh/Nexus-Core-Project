import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { ExternalLlmService } from './external-llm.service';
import { ExternalProviderId, externalProviderConfig, PROVIDER_LABELS, unavailableReason } from './external-providers.config';
import { aiAssistantConfig } from './ai-assistant.config';
import { AiFileInfo, AiFilesService } from './ai-files.service';
import { LlmError } from './ai-errors';
import { ChatMessage, FinishReason, LlmClientService, LlmProgress } from './llm-client.service';
import {
  buildDocumentBlock,
  ChunkNotes,
  chatMessages,
  chunkNotesMessages,
  documentTag,
  DocumentBlock,
  extractionMessages,
  HistoryTurn,
  planSummaryChunks,
  PromptDocument,
  SUMMARY_INSTRUCTION,
  SummaryPlan,
  synthesisMessages,
} from './prompts';
import { extractionSchema, ExtractionCore, fieldGuide, fieldsFor, InvalidModelOutput, parseModelJson, validateExtraction } from './extraction';
import { BOM_INSTRUCTION, bomPages, bomSchema, BomResult, validateBom } from './extraction-bom';

export interface BomExtractionResult extends BomResult {
  profile: 'bom';
  source: {
    fileId: string;
    fileName: string;
    kind: string | null;
    pageCount?: number;
    /** The pages the BOM was read from ("Bill of Materials" pages), or empty = whole document. */
    pagesUsed: string[];
    wholeDocument: boolean;
    charsTotal: number;
    charsUsed: number;
    truncated: boolean;
  };
  model: string;
  generatedAt: string;
}

export const MAX_CHAT_FILES = 3;
const MAX_HISTORY_CHARS = 16_000;

export interface ChatRequest {
  mode: 'summary' | 'chat';
  message?: string;
  fileIds?: string[];
  history?: HistoryTurn[];
  /** "local" (default) or an administrator-configured external provider (chat and summaries only). */
  provider?: 'local' | ExternalProviderId;
  model?: string;
  /** Required (true) for an external provider: the user confirmed sending this conversation there. */
  externalConsent?: boolean;
}

/** Where a chat request runs: the self-hosted model, or an approved external provider + model. */
export type ChatRoute = { provider: 'local' } | { provider: ExternalProviderId; model: string };

export interface ChatSource {
  files: Array<Pick<AiFileInfo, 'id' | 'fileName' | 'kind' | 'pageCount' | 'sheetCount'>>;
  charsTotal: number;
  charsUsed: number;
  truncated: boolean;
  warnings: string[];
  /** Present when the summary is made in parts and then combined (large documents only). */
  chunked?: { parts: number; locations: string[] };
}

export interface PreparedChat {
  mode: 'summary' | 'chat';
  /** Single-pass prompt (absent for a split summary). */
  messages: ChatMessage[];
  source: ChatSource;
  /** Split-and-combine plan for a large document's summary (local model only). */
  plan?: { plan: SummaryPlan; tag: string };
  route: ChatRoute;
}

/** Live status of a request, from the queue and from llama-server itself (see LlmProgress). */
export interface ChatHooks {
  /** Real queue position (1 = next) while waiting for the model; `part` during a split summary. */
  onQueued?: (position: number, part?: { part: number; parts: number }) => void;
  onProgress?: (p: LlmProgress & { part?: number; parts?: number }) => void;
  /** A split summary moved to its next step: notes for part `part`, or combining all parts. */
  onPart?: (step: { stage: 'notes' | 'combining'; part: number; parts: number }) => void;
}

export interface ExtractionResult extends ExtractionCore {
  source: {
    fileId: string;
    fileName: string;
    kind: string | null;
    pageCount?: number;
    sheetCount?: number;
    charsTotal: number;
    charsUsed: number;
    truncated: boolean;
  };
  model: string;
  generatedAt: string;
}

/** Keeps the most recent turns that fit the history budget (oldest dropped first). */
export function trimHistory(history: HistoryTurn[] | undefined): HistoryTurn[] {
  const kept: HistoryTurn[] = [];
  let total = 0;
  for (const turn of [...(history ?? [])].reverse()) {
    if (!turn?.content?.trim()) continue;
    if (total + turn.content.length > MAX_HISTORY_CHARS) break;
    total += turn.content.length;
    kept.unshift({ role: turn.role, content: turn.content });
  }
  return kept;
}

const sourceOf = (block: DocumentBlock | null, files: AiFileInfo[]): ChatSource => ({
  files: files.map((f) => ({ id: f.id, fileName: f.fileName, kind: f.kind, pageCount: f.pageCount, sheetCount: f.sheetCount })),
  charsTotal: block?.charsTotal ?? 0,
  charsUsed: block?.charsUsed ?? 0,
  truncated: block?.truncated ?? false,
  warnings: files.flatMap((f) => (f.warnings ?? []).map((w) => `${f.fileName}: ${w}`)),
});

@Injectable()
export class AiAssistantService {
  private readonly logger = new Logger('[NexusCore] AiAssistant');

  constructor(
    private readonly files: AiFilesService,
    private readonly llm: LlmClientService,
    private readonly external: ExternalLlmService,
  ) {}

  /**
   * Validates where a chat request may run, BEFORE anything is read or sent (plain HTTP errors):
   * the local model by default; an external provider only when the administrator configured it and
   * approved the model, and only with the user's explicit consent to send the conversation there.
   * Never falls back from one provider to another.
   */
  resolveRoute(req: Pick<ChatRequest, 'provider' | 'model' | 'externalConsent'>): ChatRoute {
    const provider = req.provider ?? 'local';
    if (provider === 'local') {
      if (req.model && req.model !== aiAssistantConfig().model) throw new BadRequestException('This model is not available.');
      return { provider: 'local' };
    }
    const pc = externalProviderConfig(provider);
    if (unavailableReason(pc)) throw new BadRequestException(`${PROVIDER_LABELS[provider]} is not configured on this server.`);
    if (!req.model || !pc.models.includes(req.model)) throw new BadRequestException(`This ${PROVIDER_LABELS[provider]} model is not approved on this server.`);
    if (req.externalConsent !== true) {
      throw new ForbiddenException(`Confirm sending this conversation to ${PROVIDER_LABELS[provider]} before using it.`);
    }
    return { provider, model: req.model };
  }

  /** Owner-checks the files, reads their text and builds the prompt. Throws HttpExceptions. */
  async prepareChat(userId: string, req: ChatRequest, signal?: AbortSignal): Promise<PreparedChat> {
    const fileIds = [...new Set(req.fileIds ?? [])];
    if (fileIds.length > MAX_CHAT_FILES) throw new BadRequestException(`At most ${MAX_CHAT_FILES} files can be used at once.`);
    const message = (req.message ?? '').trim();
    if (req.mode === 'summary' && !fileIds.length) throw new BadRequestException('Attach a document to summarise.');
    if (req.mode === 'chat' && !message) throw new BadRequestException('Type a message.');
    const route = this.resolveRoute(req);

    const cfg = aiAssistantConfig();
    const loaded: Array<Awaited<ReturnType<AiFilesService['loadDocument']>>> = [];
    for (const id of fileIds) loaded.push(await this.files.loadDocument(userId, id, signal));
    const docs: PromptDocument[] = loaded.map((l) => ({ id: l.file.id, fileName: l.file.fileName, doc: l.doc }));
    const files = loaded.map((l) => l.file);
    const totalChars = docs.reduce((n, d) => n + d.doc.text.length, 0);

    // A summary of a document over the single-pass budget is made in parts, then combined
    // (bounded: at most summaryMaxChunks parts + 1 combining call). Chat and extraction never split.
    // (External providers take the document in one pass: the split exists for the local CPU's limits.)
    if (route.provider === 'local' && req.mode === 'summary' && totalChars > cfg.summarySinglePassChars) {
      const plan = planSummaryChunks(docs, cfg.summaryChunkChars, cfg.summaryMaxChunks);
      return {
        mode: 'summary',
        route,
        messages: [],
        plan: { plan, tag: documentTag(fileIds, 'summary-parts') },
        source: {
          ...sourceOf(null, files),
          charsTotal: plan.charsTotal,
          charsUsed: plan.charsCovered,
          truncated: plan.truncated,
          chunked: { parts: plan.chunks.length, locations: plan.chunks.map((c) => `${c.fileName}: ${c.location}`) },
        },
      };
    }

    const block = docs.length ? buildDocumentBlock(docs, cfg.maxInputChars) : null;
    const userMessage = req.mode === 'summary' ? (message ? `${SUMMARY_INSTRUCTION}\nThe user also asked: ${message}` : SUMMARY_INSTRUCTION) : message;
    return {
      mode: req.mode,
      route,
      messages: chatMessages({ block, history: trimHistory(req.history), userMessage }),
      source: sourceOf(block, files),
    };
  }

  /**
   * Streams the reply text. Single pass for chat and normal summaries (follow-up answers get the
   * smaller LLM_CHAT_MAX_TOKENS budget). A split summary first writes notes for each part (not shown
   * to the user), then streams one combining answer; any failure fails the whole summary — an
   * incomplete set of parts is never presented as a summary.
   */
  async *streamChat(prepared: PreparedChat, signal?: AbortSignal, hooks: ChatHooks = {}): AsyncGenerator<string, FinishReason> {
    const cfg = aiAssistantConfig();
    if (prepared.route.provider !== 'local') {
      return yield* this.external.streamChat(prepared.route.provider, prepared.route.model, prepared.messages, {
        maxTokens: prepared.mode === 'chat' ? cfg.chatMaxTokens : cfg.summaryMaxTokens,
        signal,
        onQueued: hooks.onQueued ? (position) => hooks.onQueued!(position) : undefined,
      });
    }
    if (!prepared.plan) {
      return yield* this.llm.streamChat(prepared.messages, {
        maxTokens: prepared.mode === 'chat' ? cfg.chatMaxTokens : cfg.summaryMaxTokens,
        temperature: 0.3,
        signal,
        onProgress: hooks.onProgress,
        onQueued: hooks.onQueued ? (position) => hooks.onQueued!(position) : undefined,
      });
    }

    const { plan, tag } = prepared.plan;
    const parts = plan.chunks.length;
    const notes: ChunkNotes[] = [];
    for (const chunk of plan.chunks) {
      const step = { part: chunk.part, parts };
      hooks.onPart?.({ stage: 'notes', ...step });
      let text = '';
      const gen = this.llm.streamChat(chunkNotesMessages(chunk, tag), {
        maxTokens: cfg.summaryChunkMaxTokens,
        temperature: 0.2,
        signal,
        onProgress: (p) => hooks.onProgress?.({ ...p, ...step }),
        onQueued: (position) => hooks.onQueued?.(position, step),
      });
      let finish: FinishReason = 'unknown';
      for (;;) {
        const next = await gen.next();
        if (next.done) {
          finish = next.value;
          break;
        }
        text += next.value;
      }
      notes.push({ chunk, notes: text, cut: finish === 'length' });
    }

    hooks.onPart?.({ stage: 'combining', part: parts, parts });
    const coverage = plan.truncated
      ? `Coverage: the parts above contain ${plan.charsCovered.toLocaleString('en-US')} of the ${plan.charsTotal.toLocaleString('en-US')} characters of the documents; the rest was not read because of the length limit. Say so at the start of the summary.`
      : null;
    return yield* this.llm.streamChat(synthesisMessages(notes, tag, coverage), {
      maxTokens: cfg.summaryMaxTokens,
      temperature: 0.3,
      signal,
      onProgress: hooks.onProgress,
      onQueued: hooks.onQueued ? (position) => hooks.onQueued!(position) : undefined,
    });
  }

  /**
   * Schema-constrained extraction from one owned document, validated and evidence-checked on the
   * backend. One retry when the model output is not valid JSON; then a safe 502.
   */
  async extract(
    userId: string,
    fileId: string,
    fieldKeys: string[] | undefined,
    signal?: AbortSignal,
    hooks: Pick<ChatHooks, 'onQueued' | 'onProgress'> = {},
  ): Promise<ExtractionResult> {
    const cfg = aiAssistantConfig();
    const { file, doc } = await this.files.loadDocument(userId, fileId, signal);
    const fields = fieldsFor(fieldKeys);
    if (!fields.length) throw new BadRequestException('Choose at least one field to extract.');
    // Same document block (and tag) as a summary or chat about this one file -> shared prompt prefix.
    const block = buildDocumentBlock([{ id: file.id, fileName: file.fileName, doc }], cfg.maxInputChars);
    const messages = extractionMessages(block, fieldGuide(fields));
    const schema = extractionSchema(fields);

    let core: ExtractionCore | null = null;
    for (let attempt = 1; attempt <= 2 && !core; attempt++) {
      // Output cut at LLM_EXTRACT_MAX_TOKENS throws "too_long" (not retried: it would be cut again).
      const { content } = await this.llm.completeJson(messages, {
        schema,
        schemaName: 'document_extraction',
        maxTokens: cfg.extractMaxTokens,
        temperature: 0,
        signal,
        timeoutMs: cfg.llmExtractTimeoutMs,
        onProgress: hooks.onProgress,
        onQueued: hooks.onQueued ? (position) => hooks.onQueued!(position) : undefined,
      });
      try {
        core = validateExtraction(parseModelJson(content), fields, doc);
      } catch (e) {
        if (!(e instanceof InvalidModelOutput)) throw e;
        this.logger.warn(`extraction attempt ${attempt}: invalid model output (${e.message})`);
      }
    }
    if (!core) throw new LlmError('bad_response', 'invalid extraction JSON');

    const warnings = [...core.warnings];
    if (block.truncated) warnings.unshift('Only part of the document was read (length limit), so some values may be missing.');
    for (const w of file.warnings ?? []) warnings.push(w);
    return {
      ...core,
      warnings,
      source: {
        fileId: file.id,
        fileName: file.fileName,
        kind: file.kind,
        pageCount: file.pageCount,
        sheetCount: file.sheetCount,
        charsTotal: block.charsTotal,
        charsUsed: block.charsUsed,
        truncated: block.truncated,
      },
      model: cfg.model,
      generatedAt: new Date().toISOString(),
    };
  }

  /**
   * Bill of Materials extraction (see extraction-bom.ts): reads the document's "Bill of Materials"
   * pages (reported in source.pagesUsed; the whole document when none is labelled), schema-constrained
   * output, every value checked against the document text, completeness checked against the document's
   * own declared counts. Same retry / too_long / ceiling rules as extract(). Never saved anywhere.
   */
  async extractBom(
    userId: string,
    fileId: string,
    signal?: AbortSignal,
    hooks: Pick<ChatHooks, 'onQueued' | 'onProgress'> = {},
  ): Promise<BomExtractionResult> {
    const cfg = aiAssistantConfig();
    const { file, doc } = await this.files.loadDocument(userId, fileId, signal);
    const scope = bomPages(doc);
    const block = buildDocumentBlock([{ id: file.id, fileName: file.fileName, doc: scope.doc }], cfg.maxInputChars);
    const messages: ChatMessage[] = chatMessages({ block, history: [], userMessage: BOM_INSTRUCTION });

    let result: BomResult | null = null;
    for (let attempt = 1; attempt <= 2 && !result; attempt++) {
      const { content } = await this.llm.completeJson(messages, {
        schema: bomSchema(),
        schemaName: 'bill_of_materials',
        maxTokens: cfg.extractMaxTokens,
        temperature: 0,
        signal,
        timeoutMs: cfg.llmExtractTimeoutMs,
        onProgress: hooks.onProgress,
        onQueued: hooks.onQueued ? (position) => hooks.onQueued!(position) : undefined,
      });
      try {
        result = validateBom(parseModelJson(content), scope.doc);
      } catch (e) {
        if (!(e instanceof InvalidModelOutput)) throw e;
        this.logger.warn(`BOM extraction attempt ${attempt}: invalid model output (${e.message})`);
      }
    }
    if (!result) throw new LlmError('bad_response', 'invalid BOM JSON');

    const warnings = [...result.warnings];
    if (block.truncated) warnings.unshift('Only part of the BOM pages could be read (length limit), so entries may be missing.');
    for (const w of file.warnings ?? []) warnings.push(w);
    return {
      ...result,
      complete: result.complete && !block.truncated,
      warnings,
      profile: 'bom',
      source: {
        fileId: file.id,
        fileName: file.fileName,
        kind: file.kind,
        pageCount: file.pageCount,
        pagesUsed: scope.pages,
        wholeDocument: scope.wholeDocument,
        charsTotal: doc.text.length,
        charsUsed: block.charsUsed,
        truncated: block.truncated,
      },
      model: cfg.model,
      generatedAt: new Date().toISOString(),
    };
  }
}
