import { BadRequestException, Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { AllowAuthenticated } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { uploadMaxBytes } from '../../common/security/file-safety';
import { AiAssistantService } from './ai-assistant.service';
import { AiFilesService } from './ai-files.service';
import { LlmClientService, LlmProgress } from './llm-client.service';
import { llmHttpException, toLlmError, userMessage } from './ai-errors';
import { ChatStreamDto, ExtractDto } from './dto/ai-assistant.dto';
import { fieldsFor } from './extraction';
import { publicProviders } from './external-providers.config';
import { aiAssistantConfig } from './ai-assistant.config';

const MINUTE = 60_000;
const HEARTBEAT_MS = 15_000;

/** Aborts when the client disconnects before the response finished (Stop button, closed tab). */
function abortOnDisconnect(res: Response): AbortController {
  const ctl = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) ctl.abort();
  });
  return ctl;
}

/**
 * Starts a Server-Sent Events response (written directly so the global response envelope does not
 * buffer it): headers, a keep-alive comment every HEARTBEAT_MS, back-pressure aware writes. Nothing
 * is written once the client has gone (abort) or the stream has ended.
 */
function openSse(res: Response, abort: AbortController) {
  res.status(200);
  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    // Nginx: do not buffer this response (IIS ARR needs responseBufferLimit=0 — see docs).
    'X-Accel-Buffering': 'no',
    'X-Content-Type-Options': 'nosniff',
  });
  res.flushHeaders();
  const send = async (event: string, data: unknown) => {
    if (res.writableEnded || abort.signal.aborted) return;
    const ok = res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    if (!ok) await new Promise<void>((resolve) => { res.once('drain', resolve); res.once('close', resolve); });
  };
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(': keep-alive\n\n');
  }, HEARTBEAT_MS);
  const end = () => {
    clearInterval(heartbeat);
    if (!res.writableEnded) res.end();
  };
  return { send, end };
}

// AI Chat V2 (Phase 1): document upload, streamed summaries/answers and structured extraction,
// backed by a self-hosted llama.cpp `llama-server`. Any signed-in user may use it
// (@AllowAuthenticated, same convention as /upload/single); every file operation is restricted to
// the file's owner (AiFilesService). Per-user rate limits (AppThrottlerGuard keys by user id).
// Nothing here writes to ERP business records.
@ApiTags('AI Assistant')
@Controller('ai-assistant')
export class AiAssistantController {
  constructor(
    private readonly ai: AiAssistantService,
    private readonly files: AiFilesService,
    private readonly llm: LlmClientService,
  ) {}

  @AllowAuthenticated()
  @Throttle({ default: { limit: 30, ttl: MINUTE } })
  @Get('health')
  health() {
    return this.llm.health();
  }

  /**
   * The model choices for the AI Chat V2 selector: the self-hosted model and each external provider
   * with its administrator-approved models — or why it is unavailable. Never a key or a URL.
   */
  @AllowAuthenticated()
  @Throttle({ default: { limit: 30, ttl: MINUTE } })
  @Get('models')
  models() {
    return { providers: publicProviders(aiAssistantConfig().model) };
  }

  @AllowAuthenticated()
  @Throttle({ default: { limit: 10, ttl: MINUTE } })
  @Post('files')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: uploadMaxBytes(), files: 1, fields: 0 } }))
  async upload(@UploadedFile() file: any, @CurrentUser('id') userId: string, @Res({ passthrough: true }) res: Response) {
    if (!file) throw new BadRequestException('file is required');
    return this.files.upload(file, userId, abortOnDisconnect(res).signal);
  }

  @AllowAuthenticated()
  @Get('files')
  list(@CurrentUser('id') userId: string) {
    return this.files.list(userId);
  }

  @AllowAuthenticated()
  @Get('files/:id')
  get(@Param('id', new ParseUUIDPipe()) id: string, @CurrentUser('id') userId: string) {
    return this.files.get(userId, id);
  }

  @AllowAuthenticated()
  @Throttle({ default: { limit: 30, ttl: MINUTE } })
  @Delete('files/:id')
  remove(@Param('id', new ParseUUIDPipe()) id: string, @CurrentUser('id') userId: string) {
    return this.files.remove(userId, id);
  }

  @AllowAuthenticated()
  @Throttle({ default: { limit: 10, ttl: MINUTE } })
  @Post('extract')
  async extract(@Body() dto: ExtractDto, @CurrentUser('id') userId: string, @Res({ passthrough: true }) res: Response) {
    try {
      const signal = abortOnDisconnect(res).signal;
      return dto.profile === 'bom' ? await this.ai.extractBom(userId, dto.fileId, signal) : await this.ai.extract(userId, dto.fileId, dto.fields, signal);
    } catch (e) {
      throw llmHttpException(e);
    }
  }

  /**
   * Server-Sent Events (text/event-stream). Validation, ownership and text-extraction errors are
   * ordinary HTTP errors (sent before the stream starts). Once streaming, events are:
   *   meta     {source}                 — files used, truncation, warnings, split-summary parts
   *   queued   {position, part?, parts?} — waiting for the model; real queue position (1 = next)
   *   progress {stage:'prompt', processed, total, cached, part?, parts?} — exactly as llama-server
   *            reports its prompt processing (tokens processed / total / reused from its cache)
   *   part     {stage:'notes'|'combining', part, parts} — split summary steps
   *   delta    {text}                   — reply text, incrementally
   *   done     {finishReason}
   *   error    {code, message}          — safe, fixed message
   */
  @AllowAuthenticated()
  @Throttle({ default: { limit: 20, ttl: MINUTE } })
  @Post('chat/stream')
  async chatStream(@Body() dto: ChatStreamDto, @CurrentUser('id') userId: string, @Res() res: Response) {
    const abort = abortOnDisconnect(res);
    const prepared = await this.ai.prepareChat(userId, dto, abort.signal);
    const { send, end } = openSse(res, abort);

    try {
      await send('meta', { source: prepared.source });
      const stream = this.ai.streamChat(prepared, abort.signal, {
        onQueued: (position, part) => void send('queued', { position, ...(part ?? {}) }),
        onProgress: (p) => void send('progress', p),
        onPart: (step) => void send('part', step),
      });
      let finishReason = 'unknown';
      for (;;) {
        const next = await stream.next();
        if (next.done) {
          finishReason = next.value;
          break;
        }
        await send('delta', { text: next.value });
        if (abort.signal.aborted) {
          await stream.return('stop');
          break;
        }
      }
      await send('done', { finishReason });
    } catch (e) {
      const err = toLlmError(e);
      if (err.code !== 'aborted') await send('error', { code: err.code, message: userMessage(err) });
    } finally {
      end();
    }
  }

  /**
   * Structured extraction as Server-Sent Events, so a long extraction is never a silent request.
   * Ownership, text reading and field validation happen BEFORE the stream starts (ordinary HTTP
   * errors, exactly as POST /extract). Once streaming, events are:
   *   queued   {position}
   *   progress {stage:'prompt', processed, total, cached} | {stage:'generating', tokens}
   *   result   {extraction}   — the ONLY completion event: validated, evidence-checked result
   *   error    {code, message}
   * A stream that ends without `result` is incomplete: nothing partial is ever sent as a result.
   */
  @AllowAuthenticated()
  @Throttle({ default: { limit: 10, ttl: MINUTE } })
  @Post('extract/stream')
  async extractStream(@Body() dto: ExtractDto, @CurrentUser('id') userId: string, @Res() res: Response) {
    const abort = abortOnDisconnect(res);
    if (!fieldsFor(dto.fields).length) throw new BadRequestException('Choose at least one field to extract.');
    await this.files.loadDocument(userId, dto.fileId, abort.signal); // owner check + text (cached for the call below)
    const { send, end } = openSse(res, abort);
    let lastGenerating = 0;
    const hooks = {
      onQueued: (position: number) => void send('queued', { position }),
      onProgress: (p: LlmProgress) => {
        // Token counts arrive per token; one update per second is plenty for a status line.
        if (p.stage === 'generating') {
          if (Date.now() - lastGenerating < 1000) return;
          lastGenerating = Date.now();
        }
        void send('progress', p);
      },
    };
    try {
      const extraction =
        dto.profile === 'bom'
          ? await this.ai.extractBom(userId, dto.fileId, abort.signal, hooks)
          : await this.ai.extract(userId, dto.fileId, dto.fields, abort.signal, hooks);
      await send('result', { extraction });
    } catch (e) {
      const err = toLlmError(e);
      if (err.code !== 'aborted') await send('error', { code: err.code, message: userMessage(err) });
    } finally {
      end();
    }
  }
}
