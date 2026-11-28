// Development-only launcher for the self-hosted AI model (llama.cpp `llama-server`), used by
// `npm run dev` (dev-all.mjs) and `npm run dev:model` (dev-model.mjs). See docs/ai-assistant-runtime.md.
//
//   1. Disabled when LLM_AUTOSTART=false/0/off, and NEVER runs when NODE_ENV=production.
//   2. If the configured /health already answers like llama-server, that server is reused (it may
//      have been started by hand or by an earlier `npm run dev`) — no duplicate is started, and it
//      is never stopped by this launcher.
//   3. If the port is taken by something that is not llama-server, it refuses (port conflict).
//   4. Otherwise it checks that the executable, model and API-key file exist, starts llama-server as
//      a child bound to the loopback address, and waits (bounded) for /health = 200.
//   5. stop() terminates only the process this launcher started (Windows: taskkill /T /F on its pid).
//
// The API key is passed to llama-server as a FILE path (--api-key-file); its value is never read
// into arguments or logs. Everything outside this module (fetch, fs, spawn, kill, clock) is
// injectable for tests (dev-model.test.mjs).
import { spawn as nodeSpawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const HOME = os.homedir();
export const DEFAULTS = {
  baseUrl: "http://127.0.0.1:8081",
  exe: path.join(HOME, "nexus-ai", "llama-b12359", process.platform === "win32" ? "llama-server.exe" : "llama-server"),
  model: path.join(HOME, "nexus-ai", "models", "qwen3-4b-instruct-2507", "Qwen3-4B-Instruct-2507-Q4_K_M.gguf"),
  apiKeyFile: path.join(HOME, "nexus-ai", "llama-api-key.txt"),
  logFile: path.join(HOME, "nexus-ai", "llama-server.log"),
  ctxSize: 16384,
  parallel: 1,
  startupTimeoutMs: 180_000,
};

const OFF = /^(0|false|no|off)$/i;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/** Minimal KEY=VALUE reader for nexuscore-backend/.env (read-only; values are never printed). */
export function readDotEnv(file) {
  const out = {};
  if (!file || !existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trimStart().startsWith("#")) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

/** Resolves the launcher configuration: process env first, then the backend .env, then defaults. */
export function resolveModelConfig(env = process.env, dotenv = {}) {
  const get = (k) => (env[k] !== undefined && env[k] !== "" ? env[k] : dotenv[k] !== undefined && dotenv[k] !== "" ? dotenv[k] : undefined);
  const num = (k, d) => {
    const v = Number(get(k));
    return Number.isFinite(v) && v > 0 ? Math.floor(v) : d;
  };
  const baseUrl = (get("LLM_BASE_URL") ?? DEFAULTS.baseUrl).replace(/\/+$/, "");
  let host = "";
  let port = 0;
  try {
    const u = new URL(baseUrl);
    host = u.hostname;
    port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
  } catch {
    /* reported by startModelServer */
  }
  return {
    production: get("NODE_ENV") === "production",
    enabled: !OFF.test(get("LLM_AUTOSTART") ?? "true"),
    baseUrl,
    host,
    port,
    exe: get("LLM_SERVER_EXE") ?? DEFAULTS.exe,
    model: get("LLM_MODEL_PATH") ?? DEFAULTS.model,
    apiKeyFile: get("LLM_API_KEY_FILE") ?? DEFAULTS.apiKeyFile,
    apiKeyInEnv: get("LLM_API_KEY") !== undefined,
    logFile: get("LLM_SERVER_LOG") ?? DEFAULTS.logFile,
    ctxSize: num("LLM_CTX_SIZE", DEFAULTS.ctxSize),
    parallel: num("LLM_MAX_CONCURRENCY", DEFAULTS.parallel),
    startupTimeoutMs: num("LLM_STARTUP_TIMEOUT_MS", DEFAULTS.startupTimeoutMs),
  };
}

/**
 * What is answering on the configured address:
 *   "healthy"  llama-server, model loaded (GET /health -> 200 {"status":"ok"})
 *   "loading"  llama-server, still loading the model (503 with a llama-style error body)
 *   "free"     nothing listening (connection refused)
 *   "foreign"  something else owns the port (any other answer, or a non-HTTP listener)
 */
export async function probeModelServer(baseUrl, { fetchImpl = fetch, timeoutMs = 2000 } = {}) {
  let res;
  try {
    res = await fetchImpl(`${baseUrl}/health`, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    const code = e?.cause?.code ?? e?.code;
    if (code === "ECONNREFUSED") return "free";
    // A timeout / reset with something listening is not llama-server behaviour.
    return (await portOpen(baseUrl)) ? "foreign" : "free";
  }
  let body = "";
  try {
    body = await res.text();
  } catch {
    /* ignore */
  }
  if (res.status === 200 && /"status"\s*:\s*"ok"/.test(body)) return "healthy";
  if (res.status === 503 && /loading|unavailable/i.test(body)) return "loading";
  return "foreign";
}

function portOpen(baseUrl) {
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(baseUrl);
    } catch {
      return resolve(false);
    }
    const s = net.connect({ host: u.hostname, port: Number(u.port || 80) });
    s.setTimeout(1000, () => (s.destroy(), resolve(true)));
    s.once("connect", () => (s.destroy(), resolve(true)));
    s.once("error", () => resolve(false));
  });
}

/** Windows-safe termination of one process tree we own. */
export function killProcessTree(pid) {
  if (!pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
  else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Ensures a model server is available. Resolves with a handle:
 *   { status, owned, pid, apiKeyFile, message, stop() }
 * status: "disabled" | "production" | "reused" | "started" | "failed".
 * Never throws for expected failures; `message` explains them (no secrets).
 */
export async function startModelServer(cfg, deps = {}) {
  const {
    log = (m) => console.log(m),
    fetchImpl = fetch,
    exists = existsSync,
    spawnImpl = (cmd, args, opts) => nodeSpawn(cmd, args, opts),
    kill = killProcessTree,
    openLog = (file) => {
      try {
        return createWriteStream(file, { flags: "a" });
      } catch {
        return null;
      }
    },
    pollMs = 1000,
    onSpawn = () => {},
    onExit = () => {},
  } = deps;
  const tag = "[dev-model]";
  const noop = { owned: false, pid: null, apiKeyFile: cfg.apiKeyFile, stop: async () => {} };
  const result = (status, message, extra = {}) => {
    if (message) log(`${tag} ${message}`);
    return { ...noop, status, message, ...extra };
  };

  if (cfg.production) return result("production", "NODE_ENV=production — the local model is never started automatically.");
  if (!cfg.enabled) return result("disabled", "LLM_AUTOSTART is off — not starting the local model (AI Chat answers 503 until a model server runs).");
  if (!cfg.host || !cfg.port) return result("failed", `LLM_BASE_URL "${cfg.baseUrl}" is not a valid URL — not starting the model.`);
  if (!LOOPBACK.has(cfg.host)) {
    return result("failed", `LLM_BASE_URL points to ${cfg.host}, not this machine — auto-start only runs a local loopback server. Start the remote server separately or set LLM_AUTOSTART=false.`);
  }

  const before = await probeModelServer(cfg.baseUrl, { fetchImpl });
  if (before === "healthy" || before === "loading") {
    return result("reused", `llama-server already running at ${cfg.baseUrl}${before === "loading" ? " (still loading its model)" : ""} — reusing it (not started or stopped by npm run dev).`);
  }
  if (before === "foreign") {
    return result("failed", `port ${cfg.port} is already in use by another program (not llama-server) — free it or change LLM_BASE_URL. The model was not started.`);
  }

  const missing = [
    ["llama-server executable (LLM_SERVER_EXE)", cfg.exe],
    ["model file (LLM_MODEL_PATH)", cfg.model],
    ["API key file (LLM_API_KEY_FILE)", cfg.apiKeyFile],
  ].filter(([, p]) => !p || !exists(p));
  if (missing.length) {
    return result(
      "failed",
      `cannot start the local model — missing: ${missing.map(([what, p]) => `${what} at ${p}`).join("; ")}. See docs/ai-assistant-runtime.md (nothing is downloaded automatically).`,
    );
  }

  const args = ["-m", cfg.model, "--host", cfg.host === "localhost" ? "127.0.0.1" : cfg.host, "--port", String(cfg.port), "-c", String(cfg.ctxSize), "-np", String(cfg.parallel), "--api-key-file", cfg.apiKeyFile];
  log(`${tag} starting llama-server on ${cfg.baseUrl} (model ${path.basename(cfg.model)}, ctx ${cfg.ctxSize}); output -> ${cfg.logFile}`);
  let child;
  try {
    child = spawnImpl(cfg.exe, args, { cwd: path.dirname(cfg.exe), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  } catch (e) {
    return result("failed", `could not start ${cfg.exe}: ${e?.code ?? e?.message ?? "error"}`);
  }
  // Report the pid at once, so a Ctrl+C during the (long) model load can still stop exactly it.
  if (child.pid) onSpawn(child.pid);

  // Keep the runtime's output in its log file plus the last lines in memory for diagnostics.
  const tail = [];
  const sink = openLog(cfg.logFile);
  const onData = (chunk) => {
    sink?.write(chunk);
    for (const line of String(chunk).split(/\r?\n/)) if (line.trim()) tail.push(line.trim());
    while (tail.length > 15) tail.shift();
  };
  child.stdout?.on("data", onData);
  child.stderr?.on("data", onData);

  let exitInfo = null;
  const exited = new Promise((resolve) =>
    child.once("exit", (code, signal) => {
      exitInfo = { code, signal };
      onExit(); // the pid is no longer ours to kill (it could be reused by another process)
      resolve();
    }),
  );
  child.once("error", (e) => {
    exitInfo = exitInfo ?? { code: null, signal: null, error: e?.code ?? e?.message };
  });

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    if (!exitInfo) {
      kill(child.pid); // only ever the pid this launcher spawned
      await Promise.race([exited, sleep(5000)]);
    }
    sink?.end();
  };
  const fail = async (message) => {
    await stop();
    const hint = tail.length ? `\n${tag} last llama-server output:\n  ${tail.slice(-8).join("\n  ")}` : "";
    return result("failed", `${message}${hint}`, { pid: child.pid });
  };

  const deadline = Date.now() + cfg.startupTimeoutMs;
  for (;;) {
    if (exitInfo) {
      const why = exitInfo.error ? `could not run (${exitInfo.error})` : `exited during startup (code ${exitInfo.code ?? exitInfo.signal})`;
      const portHint = tail.some((l) => /bind|address already in use|couldn't bind/i.test(l)) ? ` — port ${cfg.port} is probably in use` : "";
      return fail(`llama-server ${why}${portHint}.`);
    }
    const state = await probeModelServer(cfg.baseUrl, { fetchImpl });
    if (state === "healthy") break;
    if (state === "foreign") return fail(`another program answered on port ${cfg.port} while llama-server was starting (port conflict).`);
    if (Date.now() > deadline) {
      return fail(`llama-server did not become ready within ${Math.round(cfg.startupTimeoutMs / 1000)}s (LLM_STARTUP_TIMEOUT_MS) — stopped it.`);
    }
    await sleep(pollMs);
  }

  log(`${tag} llama-server ready at ${cfg.baseUrl} (pid ${child.pid}); it stops when npm run dev stops.`);
  if (!cfg.apiKeyInEnv) log(`${tag} the backend reads the API key from LLM_API_KEY_FILE (LLM_API_KEY is not set).`);
  child.once("exit", (code, signal) => {
    if (!stopping) log(`${tag} llama-server (pid ${child.pid}) stopped unexpectedly (code ${code ?? signal}) — AI Chat answers 503 until it runs again (npm run dev:model). See ${cfg.logFile}.`);
  });
  return { status: "started", owned: true, pid: child.pid, apiKeyFile: cfg.apiKeyFile, message: "started", stop };
}
