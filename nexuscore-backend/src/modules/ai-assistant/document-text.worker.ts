// Worker-thread entry for document text extraction (started by DocumentTextService). Receives the
// file bytes and limits via workerData, posts back either the extracted text or a failure code.
// Failure messages are the fixed, user-safe strings from document-text.extract.ts; unexpected
// errors are reduced to "corrupt" so library internals never reach the API response.
import { parentPort, workerData } from 'worker_threads';
import { extractDocumentText, ExtractFailure } from './document-text.extract';

async function main() {
  const { kind, bytes, limits } = workerData as { kind: any; bytes: Uint8Array; limits: any };
  try {
    const result = await extractDocumentText(kind, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), limits);
    parentPort!.postMessage({ ok: true, result });
  } catch (e) {
    if (e instanceof ExtractFailure) parentPort!.postMessage({ ok: false, code: e.code, message: e.message });
    else parentPort!.postMessage({ ok: false, code: 'corrupt', message: 'The file could not be read. It may be damaged.' });
  }
}

void main();
