// Serves anvil in the rehearsal environment. It keeps its state on the volume, listens
// on every address, and can be emptied with the secret that only `ops` knows.
//
// Browsers and services get the ordinary RPC methods. Methods that change time, balances
// or code need the secret too, so that a passing visitor cannot disturb a rehearsal.
//
// Each path is a door of its own, for example /a1, /a2 and /b. A fault test shuts one with
// POST /doors {"b":"closed"}, or makes it swallow the answer to a sent transaction with
// {"a1":"silent"}. Everything opens again with {}.
import { spawn } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import http from "node:http";

const STATE = process.env.CHAIN_STATE_FILE ?? "/data/state.json";
const PORT = Number(process.env.PORT ?? 8545);
const SECRET = process.env.CHAIN_ADMIN_SECRET ?? "";
const INNER = Number(process.env.CHAIN_INNER_PORT ?? 18545);
const ORDINARY = /^(eth|net|web3)_/;

if (SECRET.length < 32) throw new Error("CHAIN_ADMIN_SECRET is missing or too short");

let anvil;
let restarting = false;
let doors = {};

function start() {
  anvil = spawn("anvil", [
    "--host", "127.0.0.1", "--port", String(INNER), "--chain-id", "46630", "--block-time", "1", "--accounts", "0",
    "--hardfork", "cancun", "--state", STATE, "--state-interval", "30", "--silent",
  ], { stdio: "inherit" });
  anvil.once("exit", (code) => {
    if (restarting) return;
    console.error(`anvil stopped with code ${code}`);
    process.exit(1);
  });
}

async function reset() {
  restarting = true;
  await new Promise((resolve) => {
    anvil.once("exit", resolve);
    anvil.kill("SIGTERM");
  });
  if (existsSync(STATE)) rmSync(STATE);
  restarting = false;
  doors = {};
  start();
}

function isAdmin(request) {
  const given = Buffer.from(String(request.headers["x-admin-secret"] ?? ""));
  const wanted = Buffer.from(SECRET);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    request.on("data", (part) => {
      size += part.length;
      if (size > 5_000_000) reject(new Error("the request is too large"));
      parts.push(part);
    });
    request.on("end", () => resolve(Buffer.concat(parts)));
    request.on("error", reject);
  });
}

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type",
  "access-control-allow-methods": "POST, OPTIONS",
};

function answer(response, status, body) {
  response.writeHead(status, { ...cors, "content-type": "application/json" }).end(JSON.stringify(body));
}

const server = http.createServer(async (request, response) => {
  try {
    if (request.method === "OPTIONS") return void response.writeHead(204, cors).end();
    if (request.method !== "POST") return answer(response, 200, { ok: true });
    if (request.url === "/reset") {
      if (!isAdmin(request)) return answer(response, 403, { error: "forbidden" });
      await reset();
      return answer(response, 200, { ok: true });
    }
    const body = await readBody(request);
    if (request.url === "/doors") {
      if (!isAdmin(request)) return answer(response, 403, { error: "forbidden" });
      doors = JSON.parse(body.toString("utf8"));
      return answer(response, 200, { ok: true, doors });
    }
    const door = doors[(request.url ?? "/").split("?")[0].slice(1)];
    if (door === "closed") return answer(response, 503, { error: "this RPC is switched off for a test" });
    const calls = [JSON.parse(body.toString("utf8"))].flat();
    if (!calls.every(({ method }) => ORDINARY.test(method)) && !isAdmin(request)) {
      return answer(response, 403, { jsonrpc: "2.0", id: null, error: { code: -32601, message: "method not available" } });
    }
    const inner = await fetch(`http://127.0.0.1:${INNER}`, {
      body, headers: { "content-type": "application/json" }, method: "POST", signal: AbortSignal.timeout(30_000),
    });
    const result = Buffer.from(await inner.arrayBuffer());
    if (door === "silent" && calls.some(({ method }) => method === "eth_sendRawTransaction")) return;
    response.writeHead(inner.status, { ...cors, "content-type": "application/json" });
    response.end(result);
  } catch (error) {
    answer(response, 502, { jsonrpc: "2.0", id: null, error: { code: -32603, message: String(error.message ?? error) } });
  }
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    restarting = true;
    anvil.once("exit", () => process.exit(0));
    anvil.kill("SIGTERM"); // anvil writes its state on the way out
  });
}

start();
server.listen(PORT, "::", () => console.log(`serving the rehearsal chain on port ${PORT}`));
