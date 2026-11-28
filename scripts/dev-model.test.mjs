// Development model launcher (dev-model-core.mjs) and its npm run dev wiring. Real child processes
// (a fake llama-server script), real ports, temporary files — no model, no downloads.
//   Run: npm run test:dev-model
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { killProcessTree, probeModelServer, readDotEnv, resolveModelConfig, startModelServer } from "./dev-model-core.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.join(HERE, "test-fixtures", "fake-llama-server.mjs");
const SECRET = "very-secret-api-key-value";
const tmp = mkdtempSync(path.join(os.tmpdir(), "dev-model-"));
const files = { exe: path.join(tmp, "llama-server.exe"), model: path.join(tmp, "model.gguf"), key: path.join(tmp, "llama-api-key.txt") };
writeFileSync(files.exe, "");
writeFileSync(files.model, "");
writeFileSync(files.key, SECRET);

const cleanup = [];
after(async () => {
  for (const fn of cleanup.reverse()) await fn();
});

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const waitUntil = async (cond, ms = 5000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
};
async function freePort() {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  return port;
}
async function listen(handler) {
  const srv = typeof handler === "function" ? http.createServer(handler) : net.createServer(() => {});
  const sockets = new Set();
  srv.on("connection", (s) => (sockets.add(s), s.on("close", () => sockets.delete(s))));
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  cleanup.push(() => new Promise((r) => {
    for (const s of sockets) s.destroy();
    srv.close(() => r());
  }));
  return { srv, port: srv.address().port };
}
const cfgFor = (port, over = {}) => ({
  ...resolveModelConfig({ LLM_BASE_URL: `http://127.0.0.1:${port}`, LLM_SERVER_EXE: files.exe, LLM_MODEL_PATH: files.model, LLM_API_KEY_FILE: files.key, LLM_SERVER_LOG: path.join(tmp, "llama.log") }, {}),
  ...over,
});
/** Deps whose spawn runs the fake llama-server script with the launcher's real arguments. */
function deps(mode, extra = {}) {
  const logs = [];
  const spawned = [];
  return {
    logs,
    spawned,
    deps: {
      log: (m) => logs.push(m),
      pollMs: 100,
      spawnImpl: (cmd, args, opts) => {
        spawned.push({ cmd, args });
        const child = spawn(process.execPath, [FAKE, ...args], { ...opts, cwd: tmp, env: { ...process.env, FAKE_MODE: mode } });
        cleanup.push(() => killProcessTree(child.pid));
        return child;
      },
      ...extra,
    },
  };
}
const noSpawn = () => {
  throw new Error("must not spawn");
};

describe("configuration", () => {
  it("environment wins over the backend .env, which wins over defaults; LLM_AUTOSTART and NODE_ENV are honoured", () => {
    const envFile = path.join(tmp, ".env");
    writeFileSync(envFile, '# comment\nLLM_BASE_URL="http://127.0.0.1:9100"\nLLM_AUTOSTART=false\nNODE_ENV=production\nLLM_CTX_SIZE=8192\n');
    const dot = readDotEnv(envFile);
    const c = resolveModelConfig({}, dot);
    assert.equal(c.baseUrl, "http://127.0.0.1:9100");
    assert.equal(c.port, 9100);
    assert.equal(c.enabled, false);
    assert.equal(c.production, true);
    assert.equal(c.ctxSize, 8192);
    const e = resolveModelConfig({ LLM_AUTOSTART: "true", NODE_ENV: "development", LLM_BASE_URL: "http://localhost:8081/" }, dot);
    assert.equal(e.enabled, true);
    assert.equal(e.production, false);
    assert.equal(e.baseUrl, "http://localhost:8081");
    for (const off of ["0", "false", "OFF", "no"]) assert.equal(resolveModelConfig({ LLM_AUTOSTART: off }).enabled, false, off);
    assert.equal(resolveModelConfig({ LLM_API_KEY: "" }).apiKeyInEnv, false, "an empty LLM_API_KEY= from .env.example counts as unset");
  });
});

describe("startModelServer", () => {
  it("launcher disabled (LLM_AUTOSTART=false): no probe, no start", async () => {
    const r = await startModelServer(cfgFor(1, { enabled: false }), { log: () => {}, fetchImpl: noSpawn, spawnImpl: noSpawn });
    assert.equal(r.status, "disabled");
    assert.equal(r.owned, false);
  });

  it("production never auto-starts, even when enabled and every file exists", async () => {
    const r = await startModelServer(cfgFor(1, { production: true, enabled: true }), { log: () => {}, fetchImpl: noSpawn, spawnImpl: noSpawn });
    assert.equal(r.status, "production");
    assert.match(r.message, /never started automatically/);
  });

  it("refuses to run a server for a non-local LLM_BASE_URL", async () => {
    const r = await startModelServer({ ...cfgFor(1), baseUrl: "http://10.0.0.5:8081", host: "10.0.0.5", port: 8081 }, { log: () => {}, spawnImpl: noSpawn });
    assert.equal(r.status, "failed");
    assert.match(r.message, /not this machine/);
  });

  it("an existing healthy llama-server is reused — not started again, and never stopped by the launcher", async () => {
    const { port } = await listen((req, res) => res.writeHead(200).end('{"status":"ok"}'));
    const r = await startModelServer(cfgFor(port), { log: () => {}, spawnImpl: noSpawn });
    assert.equal(r.status, "reused");
    assert.equal(r.owned, false);
    await r.stop();
    assert.equal(await probeModelServer(`http://127.0.0.1:${port}`), "healthy", "still running after stop()");
  });

  it("a llama-server that is still loading its model is reused too (no duplicate)", async () => {
    const { port } = await listen((req, res) => res.writeHead(503).end('{"error":{"code":503,"message":"Loading model","type":"unavailable_error"}}'));
    const r = await startModelServer(cfgFor(port), { log: () => {}, spawnImpl: noSpawn });
    assert.equal(r.status, "reused");
  });

  it("port already occupied by another program (HTTP or not) -> clear error, nothing started", async () => {
    const web = await listen((req, res) => res.writeHead(404).end("Not Found"));
    let r = await startModelServer(cfgFor(web.port), { log: () => {}, spawnImpl: noSpawn });
    assert.equal(r.status, "failed");
    assert.match(r.message, new RegExp(`port ${web.port} is already in use by another program`));
    const raw = await listen(null); // TCP listener that never answers HTTP
    r = await startModelServer(cfgFor(raw.port), { log: () => {}, spawnImpl: noSpawn, fetchImpl: (u, o) => fetch(u, { ...o, signal: AbortSignal.timeout(500) }) });
    assert.equal(r.status, "failed");
    assert.match(r.message, /already in use by another program/);
  });

  it("missing executable, model or key file -> names each missing item, nothing started", async () => {
    const port = await freePort();
    const r = await startModelServer(
      { ...cfgFor(port), exe: path.join(tmp, "nope.exe"), model: path.join(tmp, "nope.gguf"), apiKeyFile: path.join(tmp, "nope.txt") },
      { log: () => {}, spawnImpl: noSpawn },
    );
    assert.equal(r.status, "failed");
    for (const what of ["executable (LLM_SERVER_EXE)", "model file (LLM_MODEL_PATH)", "API key file (LLM_API_KEY_FILE)"]) assert.ok(r.message.includes(what), what);
    assert.match(r.message, /nothing is downloaded automatically/);
    const onlyModel = await startModelServer({ ...cfgFor(port), model: path.join(tmp, "nope.gguf") }, { log: () => {}, spawnImpl: noSpawn });
    assert.ok(onlyModel.message.includes("model file") && !onlyModel.message.includes("executable"));
  });

  it("starts the model when unavailable, waits for /health, and stop() terminates exactly that process", async () => {
    const port = await freePort();
    let spawnedPid = null;
    const t = deps("ok", { onSpawn: (pid) => (spawnedPid = pid) });
    const r = await startModelServer(cfgFor(port), t.deps);
    assert.equal(r.status, "started");
    assert.equal(r.owned, true);
    assert.equal(r.pid, spawnedPid);
    assert.ok(alive(r.pid));
    assert.equal(await probeModelServer(`http://127.0.0.1:${port}`), "healthy");
    // Arguments: loopback host, configured port, key passed as a FILE — the key value never appears.
    const { args } = t.spawned[0];
    assert.deepEqual(args.slice(args.indexOf("--host"), args.indexOf("--host") + 4), ["--host", "127.0.0.1", "--port", String(port)]);
    assert.equal(args[args.indexOf("--api-key-file") + 1], files.key);
    assert.ok(!JSON.stringify(t.spawned).includes(SECRET) && !t.logs.join("\n").includes(SECRET), "API key never in arguments or logs");
    await r.stop();
    await waitUntil(() => !alive(r.pid));
    assert.equal(await probeModelServer(`http://127.0.0.1:${port}`), "free");
  });

  it("readiness timeout -> the started process is stopped and the timeout is reported", async () => {
    const port = await freePort();
    let pid = null;
    const t = deps("never", { onSpawn: (p) => (pid = p) });
    const r = await startModelServer({ ...cfgFor(port), startupTimeoutMs: 1200 }, t.deps);
    assert.equal(r.status, "failed");
    assert.match(r.message, /did not become ready within 1s \(LLM_STARTUP_TIMEOUT_MS\) — stopped it/);
    await waitUntil(() => !alive(pid));
  });

  it("early exit during startup -> exit code and the runtime's last output are reported", async () => {
    const port = await freePort();
    const t = deps("exit");
    const r = await startModelServer(cfgFor(port), t.deps);
    assert.equal(r.status, "failed");
    assert.match(r.message, /exited during startup \(code 1\)/);
    assert.match(r.message, /failed to load model/);
  });

  it("llama-server's own bind failure is reported as a port conflict", async () => {
    const port = await freePort();
    const r = await startModelServer(cfgFor(port), deps("bind").deps);
    assert.equal(r.status, "failed");
    assert.match(r.message, new RegExp(`port ${port} is probably in use`));
  });

  it("unexpected exit after it was ready is reported once and the pid is released", async () => {
    const port = await freePort();
    let released = false;
    const t = deps("crash-later", { onExit: () => (released = true) });
    const r = await startModelServer(cfgFor(port), t.deps);
    assert.equal(r.status, "started");
    await waitUntil(() => released);
    await waitUntil(() => t.logs.some((l) => /stopped unexpectedly \(code 3\)/.test(l)));
    await r.stop(); // no-op: nothing left to kill
  });

  it("shutdown never terminates an unrelated model process", async () => {
    // An unrelated llama-server (started by someone else) is already running on the port.
    const port = await freePort();
    const other = spawn(process.execPath, [FAKE, "--host", "127.0.0.1", "--port", String(port)], { env: { ...process.env, FAKE_MODE: "ok" }, stdio: "ignore" });
    cleanup.push(() => killProcessTree(other.pid));
    await waitUntil(() => true);
    for (let i = 0; i < 50 && (await probeModelServer(`http://127.0.0.1:${port}`)) !== "healthy"; i++) await new Promise((r) => setTimeout(r, 100));
    let ownedPid = null;
    const r = await startModelServer(cfgFor(port), { log: () => {}, spawnImpl: noSpawn, onSpawn: (p) => (ownedPid = p) });
    assert.equal(r.status, "reused");
    assert.equal(ownedPid, null, "no pid is recorded for the launcher to kill");
    await r.stop();
    assert.ok(alive(other.pid), "the unrelated process is still running");
    assert.equal(await probeModelServer(`http://127.0.0.1:${port}`), "healthy");
  });
});

describe("npm run dev wiring (dev-all.mjs)", () => {
  const src = readFileSync(path.join(HERE, "dev-all.mjs"), "utf8");
  it("starts the model in the background after the backend is up, before the frontend, recording only its own pid", () => {
    const iModel = src.indexOf("startModelServer(modelCfg");
    assert.ok(iModel > src.indexOf("while (!(await isListening(BACKEND_PORT)))"), "after the backend listens");
    assert.ok(iModel < src.indexOf('start("frontend"'), "before the frontend");
    assert.match(src, /void startModelServer\(modelCfg, \{ onSpawn: \(pid\) => \(modelPid = pid\), onExit: \(\) => \(modelPid = null\) \}\)/);
    assert.match(src, /if \(!m\.owned\) modelPid = null;/);
  });
  it("on shutdown kills the model only when this launcher started it", () => {
    assert.match(src, /if \(modelPid\) killProcessTree\(modelPid\);/);
  });
  it("passes LLM_API_KEY_FILE (a path) to the backend only in development and only when no key is configured", () => {
    assert.match(src, /!modelCfg\.production && !modelCfg\.apiKeyInEnv && !process\.env\.LLM_API_KEY_FILE/);
    assert.match(src, /LLM_API_KEY_FILE: modelCfg\.apiKeyFile/);
  });
});
