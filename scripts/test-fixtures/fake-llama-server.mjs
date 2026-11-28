// Stand-in for llama-server.exe in dev-model.test.mjs: accepts the same arguments (--host, --port,
// --api-key-file) and answers /health like llama-server. Behaviour via FAKE_MODE:
//   ok          503 "Loading model" for ~300 ms, then 200 {"status":"ok"}
//   never       503 "Loading model" forever (readiness timeout)
//   exit        prints an error and exits with code 1 at once (early exit)
//   bind        prints llama-server's bind error and exits with code 1 (port conflict)
//   crash-later healthy, then exits with code 3 after ~600 ms (unexpected exit after ready)
import http from "node:http";

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const mode = process.env.FAKE_MODE || "ok";
const port = Number(arg("--port"));
const host = arg("--host") || "127.0.0.1";
console.log(`fake llama-server starting (mode ${mode}, key file ${arg("--api-key-file") ? "given" : "missing"})`);

if (mode === "exit") {
  console.error("error: failed to load model");
  process.exit(1);
}
if (mode === "bind") {
  console.error(`couldn't bind HTTP server socket, hostname: ${host}, port: ${port}`);
  process.exit(1);
}

const started = Date.now();
http
  .createServer((req, res) => {
    if (req.url !== "/health") return res.writeHead(404).end();
    const ready = mode !== "never" && Date.now() - started > 300;
    if (ready) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"status":"ok"}');
    } else {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end('{"error":{"code":503,"message":"Loading model","type":"unavailable_error"}}');
    }
  })
  .listen(port, host, () => console.log(`server is listening on http://${host}:${port}`));

if (mode === "crash-later") setTimeout(() => process.exit(3), 600);
