# AI Chat V2 — self-hosted model runtime (Phase 1)

AI Chat V2 (`/apps/ai-chat-v2`) uses an open-source model on your own machine or server, run by
llama.cpp's `llama-server`. No paid AI service is used and documents never leave the server.
Ollama is not used. AI Chat V1 is unchanged.

```
browser ──/api/v1/ai-assistant/*──▶ NestJS API ──http://127.0.0.1:8081 (API key)──▶ llama-server ──▶ GGUF model
                                    (auth, ownership, limits,
                                     text extraction, validation)
```

## What Phase 1 does

| Feature | Notes |
| --- | --- |
| Upload | PDF with a text layer, DOCX, XLSX, CSV and TXT, up to 10 MB. The file type is checked against the file's content. Files are stored in the existing `UploadedFile` table with a server-side AI marker. |
| Summarise / ask | The reply streams to the chat as Server-Sent Events. Stop cancels the generation. |
| Extract data | A fixed field set (document number, dates, parties, amounts, terms, contacts, line items). The model's output is forced to match a JSON schema, then re-validated on the backend (see the extraction checks below). Results are never saved into ERP records. |
| Ownership | Only the uploader can read, use or delete an AI document. This includes `GET /api/v1/upload/:id`. Other users get 404. AI routes can never touch ordinary attachments. |
| Retention | AI documents never expire. The owner deletes them in the chat: the X on a document chip. |
| Not in Phase 1 | OCR and scanned PDFs or images; `.doc`, `.xls`, `.ppt`, `.pptx`; saved chat history; filling ERP forms. |

On extraction, the backend:
- parses each value into its type;
- verifies every value's quoted evidence against the document text;
- lowers unverified values to "low" confidence;
- computes the missing fields itself;
- never invents a value.

## Pinned artifacts (verified 2026-11-21)

| Artifact | Source | SHA-256 | Licence |
| --- | --- | --- | --- |
| `llama-b12359-bin-win-cpu-x64.zip` (llama.cpp v1.0.0 = build b12359, commit `b1b770d90`) | `https://github.com/ggml-org/llama.cpp/releases/download/b12359/llama-b12359-bin-win-cpu-x64.zip` (official ggml-org release, built by GitHub Actions) | `837c1655e87df3b66989f4be33a792a1399c785bf259038dc75c900096683e69` (matches GitHub's asset digest) | MIT |
| `Qwen3-4B-Instruct-2507-Q4_K_M.gguf` (2,497,281,120 bytes) | `https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/a06e946bb6b655725eafa393f4a9745d460374c9/Qwen3-4B-Instruct-2507-Q4_K_M.gguf` (community GGUF conversion by Unsloth; declares base model `Qwen/Qwen3-4B-Instruct-2507`) | `3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597` (matches the Hugging Face LFS hash at that commit) | Apache-2.0 |
| Model licence text | `https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507/resolve/cdbee75f17c01a7cc42f958dc650907174af0554/LICENSE` | — | Apache-2.0 |

Qwen does not publish an official GGUF of this model; only safetensors and FP8 versions exist. The
Unsloth file is a community conversion, so it is pinned to an exact commit and hash.

Other builds of the same release:
- **Linux x64, CPU:** `llama-b12359-bin-ubuntu-x64.tar.gz`, SHA-256
  `0bc1f091e8916102b6d8f2cf944233a620e90a0f856c72d0ce41150c65c2e72e`.
- **Windows Vulkan:** `llama-b12359-bin-win-vulkan-x64.zip`, SHA-256
  `e8d18c6e4210cca87e7307c2ea78363ac8d158e4e1397358ec96ab70b53a0d5e`.

CUDA builds are also published for servers with NVIDIA GPUs; take their hashes from the release's
GitHub asset digests.

**Never commit binaries, model files or the API key.** Keep them outside the repository. On the
development PC they are in `%USERPROFILE%\nexus-ai\`.

## Running locally (development PC)

### One-time setup

Put the runtime, model and key file at the default locations:

| What | Default path |
| --- | --- |
| Runtime (unzipped) | `%USERPROFILE%\nexus-ai\llama-b12359\llama-server.exe` |
| Model | `%USERPROFILE%\nexus-ai\models\qwen3-4b-instruct-2507\Qwen3-4B-Instruct-2507-Q4_K_M.gguf` |
| API key | `%USERPROFILE%\nexus-ai\llama-api-key.txt` (one random line) |

Use the artifacts and hashes in the table above. Nothing is downloaded automatically. You can
create the key file with:

```powershell
node -e "require('fs').writeFileSync(require('os').homedir()+'/nexus-ai/llama-api-key.txt', require('crypto').randomBytes(32).toString('base64url'))"
```

No `.env` change is needed for these defaults.

### Daily use

1. Run `npm run dev` at the repository root, as usual.
2. Once the backend is listening, `npm run dev` also starts the model (`[dev-model] …` lines in the
   console) and then the frontend.
3. The model loads in the background in about 30 s. AI Chat answers 503 until then; everything else
   works immediately.
4. Open **Apps → AI Chat V2**.

`npm run dev:model` starts (or reuses) only the model. Use it after you've stopped the model, or
when you run the backend with `npm run dev:backend`, which does not start the model.

### How the model start works (`scripts/dev-model-core.mjs`)

1. **Disabled cases.** Nothing happens when `LLM_AUTOSTART=false`. Nothing ever happens when
   `NODE_ENV=production`, whether set in the environment or the backend `.env`. It also refuses an
   `LLM_BASE_URL` that isn't on this machine.
2. **Reuse.** If `<LLM_BASE_URL>/health` already answers like llama-server (ready, or still
   loading), that server is reused. No duplicate is started, and `npm run dev` never stops it.
3. **Port conflict.** If another program owns the port, you get a clear "port … is already in use"
   message and nothing is started.
4. **File check.** The executable, model and key file must exist. Each missing one is named.
5. **Start.** `llama-server` starts as a child process, bound to `127.0.0.1` on the configured port,
   with the key given as `--api-key-file`. The key value never appears in arguments or logs.
6. **Output.** The runtime's output goes to `%USERPROFILE%\nexus-ai\llama-server.log`.
7. **Readiness.** It waits for `/health` = 200, up to `LLM_STARTUP_TIMEOUT_MS` (default 180 s).
   - On timeout, or if the process exits early, the launcher stops the process it started and
     prints the exit code and the runtime's last output lines.
   - If the runtime reports a bind error, the message also says the port is probably in use.
8. **API key for the backend.** When `LLM_API_KEY` isn't set, `npm run dev` gives the backend
   `LLM_API_KEY_FILE` (the path). The backend then reads the key from the same file as llama-server.
   `LLM_API_KEY`, if set, still takes priority.
9. **Crashes are not restarted.** If the model stops after it was ready, the console says so. AI
   Chat then answers 503, and the hint tells you to run `npm run dev:model`.

### Shutdown

- **Ctrl+C**, closing the console, or Ctrl+Break stops the backend, the frontend, and the model only
  if this `npm run dev` started it. It uses `taskkill /pid <its pid> /T /F` on that one pid. A
  reused server is left running.
- **A hard kill of the launcher** (Task Manager, `taskkill` on node) can't be intercepted, so the
  model keeps running as an orphan. The next `npm run dev` finds it healthy and reuses it, so no
  duplicate starts. To stop it: `Stop-Process -Name llama-server`.

### Settings

All are optional. They're read from the environment, then from `nexuscore-backend/.env`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `LLM_AUTOSTART` | `true` | `false`/`0`/`off` disables starting the model in development |
| `LLM_BASE_URL` | `http://127.0.0.1:8081` | Host and port of the model; also used by the backend |
| `LLM_SERVER_EXE` | see the table above | Path to `llama-server.exe` |
| `LLM_MODEL_PATH` | see the table above | Path to the GGUF model |
| `LLM_API_KEY_FILE` | `%USERPROFILE%\nexus-ai\llama-api-key.txt` | Key file for llama-server and the backend |
| `LLM_API_KEY` | (unset) | Key given directly to the backend; takes priority over the file |
| `LLM_CTX_SIZE` | `16384` | llama-server `-c` |
| `LLM_MAX_CONCURRENCY` | `1` | Also used as llama-server `-np` |
| `LLM_STARTUP_TIMEOUT_MS` | `180000` | Readiness wait |
| `LLM_SERVER_LOG` | `%USERPROFILE%\nexus-ai\llama-server.log` | Runtime output |

### Troubleshooting

| Message | Fix |
| --- | --- |
| `[dev-model] cannot start the local model — missing: …` | Put the named file at that path, or set the matching variable. |
| `port 8081 is already in use by another program` | Stop that program or change `LLM_BASE_URL`. |
| `did not become ready within …s` | Check `llama-server.log`. Slow disks or low memory slow the model load; raise `LLM_STARTUP_TIMEOUT_MS`. |
| `exited during startup (code …)` | The runtime's last output is printed below it. Usually a damaged or incompatible model file, or too little memory for `LLM_CTX_SIZE`. |
| AI Chat says "(Development: … not running (connection refused))" | The model isn't running. Run `npm run dev:model`. |
| AI Chat says "(Development: … rejected the API key …)" | `LLM_API_KEY` and the key file differ. Clear `LLM_API_KEY`, or make them equal, then restart the backend. |

**Measured on the development PC.** Intel i5-1135G7, 16 GB RAM, CPU only, no GPU:
- **Summary of a 2-page PO:** first word after about 11–16 s, full reply in about 1 minute.
- **Extraction (16 fields + line items):** about 2.5 minutes.
- **Runtime memory:** about 4–5 GB.
- **Longer documents:** take longer; input is capped at `LLM_MAX_INPUT_CHARS` and truncation is
  shown to the user.

## Tests

| Command | Covers |
| --- | --- |
| `npm run test:ai-assistant` (backend) | No database or model needed: a fake llama-server and an in-memory database stub. Covers extraction, streaming, Stop, timeouts, errors, ownership, the upload marker and rate limits. |
| `node --test scripts/ai-chat-v2.browser.test.mjs` (frontend) | The real V2 page in headless Chrome, against a fake backend. |
| `npm run test:dev-model` (root) | The development model launcher, run with a fake llama-server process: reuse, start, missing files, timeout, port conflict, early exit, disabled, production, and never stopping an unrelated process. |
| Live check against a running runtime (opt-in) | `LLM_LIVE_TEST=1 LLM_BASE_URL=http://127.0.0.1:8081 LLM_API_KEY=<key> npm run test:ai-assistant` |

## Before production (not yet decided — needs the server's details)

The production server's hardware is unknown, and nothing here assumes it matches the development
PC. Before deploying, collect:

- **Operating system** and version. Use the matching llama.cpp build: Windows, or Linux (Ubuntu).
- **CPU:** model, cores, and AVX2/AVX-512 support.
- **RAM:** at least 6–8 GB free for the 4B model at a 16K context, on top of the ERP and database.
- **GPU** (optional): make, VRAM and driver. NVIDIA with CUDA makes the model about 10× faster.
- **Disk:** about 3 GB for the runtime and model.
- **Concurrent users:** one generation runs at a time by default (`-np 1`, `LLM_MAX_CONCURRENCY=1`).
  Others queue (`LLM_MAX_QUEUE`) or are told the assistant is busy.
- **Process manager** for llama-server: NSSM or a Windows service, or systemd. It must start before
  or alongside the API and bind to `127.0.0.1` only.
- **Reverse proxy must not buffer the stream.** The API already sends `X-Accel-Buffering: no`.
  - **Nginx:** `proxy_buffering off;` (or rely on that header) and `proxy_read_timeout 600s;` for
    `/api/v1/ai-assistant/`.
  - **IIS (ARR):** `responseBufferLimit="0"` for the same path, and a proxy timeout of at least
    10 minutes.
- **API key:** a long random `--api-key` / `LLM_API_KEY`, stored like other secrets.
- **Downloads:** whether the server may download directly, or the files must be copied in. If
  copied, verify the SHA-256 values above after copying.
