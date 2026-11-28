import { HttpException, Injectable, Logger, PayloadTooLargeException, ServiceUnavailableException, UnprocessableEntityException, UnsupportedMediaTypeException } from '@nestjs/common';
import * as path from 'path';
import { Worker } from 'worker_threads';
import { aiAssistantConfig } from './ai-assistant.config';
import { ConcurrencyGate, GateFullError } from './concurrency-gate';
import { AiDocumentKind, DEFAULT_EXTRACT_LIMITS, ExtractedDocument, ExtractFailure, ExtractFailureCode, ExtractLimits } from './document-text.extract';

// Same extension as this file: .js after `nest build`, .ts under ts-node (tests). The worker is
// started through a tiny eval bootstrap so a .ts entry also loads when the parent runs with
// `-r ts-node/register` (workers inherit the parent's execArgv).
const WORKER_ENTRY = path.join(__dirname, `document-text.worker${path.extname(__filename)}`);
const BOOTSTRAP = `require(require('worker_threads').workerData.entry);`;

export function extractFailureToHttp(code: ExtractFailureCode, message: string): HttpException {
  switch (code) {
    case 'unsupported':
      return new UnsupportedMediaTypeException(message);
    case 'too_large':
      return new PayloadTooLargeException(message);
    default:
      return new UnprocessableEntityException(message);
  }
}

/**
 * Runs text extraction in a short-lived worker thread per document: own heap limit
 * (AI_EXTRACT_WORKER_MEMORY_MB), terminated after AI_EXTRACT_TIMEOUT_MS or when the request is
 * cancelled, and at most AI_EXTRACT_MAX_CONCURRENCY at once (others wait briefly or get 503).
 */
@Injectable()
export class DocumentTextService {
  private readonly logger = new Logger('[NexusCore] AiDocumentText');
  private readonly gate = new ConcurrencyGate(
    () => aiAssistantConfig().extractMaxConcurrency,
    () => aiAssistantConfig().extractMaxConcurrency * 4,
  );

  async extract(kind: AiDocumentKind, bytes: Buffer, signal?: AbortSignal): Promise<ExtractedDocument> {
    const cfg = aiAssistantConfig();
    const limits: ExtractLimits = { ...DEFAULT_EXTRACT_LIMITS, maxPages: cfg.extractMaxPages };
    try {
      return await this.gate.run(() => this.runWorker(kind, bytes, limits, cfg.extractTimeoutMs, cfg.extractWorkerMemoryMb, signal), signal);
    } catch (e) {
      if (e instanceof ExtractFailure) throw extractFailureToHttp(e.code, e.message);
      if (e instanceof GateFullError) throw new ServiceUnavailableException('The server is busy reading other documents. Please try again in a moment.');
      if (e instanceof HttpException) throw e;
      this.logger.warn(`extraction failed (${kind}): ${(e as Error)?.name ?? 'Error'}`);
      throw new UnprocessableEntityException('The file could not be read. It may be damaged.');
    }
  }

  private runWorker(kind: AiDocumentKind, bytes: Buffer, limits: ExtractLimits, timeoutMs: number, memoryMb: number, signal?: AbortSignal): Promise<ExtractedDocument> {
    return new Promise((resolve, reject) => {
      // Cancelled while waiting for a slot: never start the worker.
      if (signal?.aborted) return reject(new ExtractFailure('timeout', 'The request was cancelled.'));
      // Copy into a fresh buffer that is transferred (not shared) to the worker.
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const worker = new Worker(BOOTSTRAP, {
        eval: true,
        workerData: { entry: WORKER_ENTRY, kind, bytes: copy, limits },
        transferList: [copy.buffer],
        resourceLimits: { maxOldGenerationSizeMb: memoryMb, maxYoungGenerationSizeMb: Math.min(64, memoryMb), stackSizeMb: 4 },
        stdout: true,
        stderr: true,
      });
      // Library console output is discarded (it could echo document fragments into the logs).
      worker.stdout?.resume();
      worker.stderr?.resume();
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        void worker.terminate();
        fn();
      };
      const timer = setTimeout(
        () => finish(() => reject(new ExtractFailure('timeout', 'The document took too long to read. Try a smaller file.'))),
        timeoutMs,
      );
      const onAbort = () => finish(() => reject(new ExtractFailure('timeout', 'The request was cancelled.')));
      signal?.addEventListener('abort', onAbort, { once: true });
      worker.on('message', (msg: any) =>
        finish(() => (msg?.ok ? resolve(msg.result as ExtractedDocument) : reject(new ExtractFailure(msg?.code ?? 'corrupt', msg?.message ?? 'The file could not be read.')))),
      );
      worker.on('error', (err: any) =>
        finish(() =>
          reject(
            err?.code === 'ERR_WORKER_OUT_OF_MEMORY'
              ? new ExtractFailure('too_large', 'The document is too large to read.')
              : new ExtractFailure('corrupt', 'The file could not be read. It may be damaged.'),
          ),
        ),
      );
      worker.on('exit', () => finish(() => reject(new ExtractFailure('corrupt', 'The file could not be read. It may be damaged.'))));
    });
  }
}
