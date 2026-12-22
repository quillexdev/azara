// Remote terminal for the build run, described in docs/11 section 3.
//
//   node /opt/run.mjs serve
//   node /opt/run.mjs <commit> "<command>" ["<command>" ...] [--timeout 600] [--detach]
//   node /opt/run.mjs status <job> [--tail 60]
//   node /opt/run.mjs wait <job> [--for 540] [--tail 60]
//   node /opt/run.mjs jobs
//   node /opt/run.mjs get <folder>
//
// Commands given together run at the same time in the same checkout. Each commit
// has its own checkout, so a long job never sees files from a later commit. Only
// `SLOTS` commands run at once, whoever started them. The others wait, because the
// machine has little memory. `get` prints a folder as a tar.gz file in base64.
// A command may be written as b64:<base64url> to survive every shell on the way.
// The last line is always EXIT:<code>, because `railway ssh` does not document
// how it reports the exit code of a remote command.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const REPO = process.env.REPO_URL ?? "https://github.com/quillexdev/azara.git";
const WORK = process.env.WORK_DIR ?? "/work";
const LOGS = process.env.LOG_DIR ?? "/data/logs";
const INSTANCE_FILE = path.join(WORK, "instance");
const ENV_FILE = path.join(WORK, "env.json");
// An SSH session may not carry the variables set in the image, so the service
// writes these down and every command reads them back. None of them is secret.
const SHARED_ENV = [
  "PATH", "RUSTUP_HOME", "CARGO_HOME", "CARGO_TARGET_DIR", "PLAYWRIGHT_BROWSERS_PATH", "CI", "NO_COLOR", "SLOTS",
];
const TREES_TO_KEEP = 6;
/** Fewer on a machine whose commands need more memory. Read late, because the variable comes from a file. */
const slots = () => Number(process.env.SLOTS ?? 4);
const KILL_GRACE_MS = 5_000;
const EXIT_TIMED_OUT = 124;

class UsageError extends Error {}

function decodeCommand(text) {
  return text.startsWith("b64:")
    ? Buffer.from(text.slice(4), "base64url").toString("utf8")
    : text;
}

function takeNumber(args, name, fallback) {
  const at = args.indexOf(name);
  if (at === -1) return fallback;
  const [, raw] = args.splice(at, 2);
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new UsageError(`${name} needs a positive number`);
  return value;
}

function takeSwitch(args, name) {
  const at = args.indexOf(name);
  if (at === -1) return false;
  args.splice(at, 1);
  return true;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function currentInstance() {
  try {
    return fs.readFileSync(INSTANCE_FILE, "utf8");
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------- checkouts

function must(command, args, options = {}) {
  const done = spawnSync(command, args, { stdio: ["ignore", "inherit", "inherit"], ...options });
  if (done.error) throw done.error;
  if (done.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed with exit code ${done.status}`);
  }
}

function treeOf(commit) {
  return path.join(WORK, "trees", commit);
}

function readyStamp(commit) {
  return path.join(WORK, "ready", commit);
}

function commitsInUse() {
  const inUse = new Set();
  const instance = currentInstance();
  for (const id of fs.existsSync(LOGS) ? fs.readdirSync(LOGS) : []) {
    const job = readJson(path.join(LOGS, id, "job.json"));
    if (job && job.instance === instance && !fs.existsSync(path.join(LOGS, id, "exit.json"))) {
      inUse.add(job.commit);
    }
  }
  return inUse;
}

function removeOldTrees(bare, keep) {
  const dir = path.join(WORK, "ready");
  const inUse = commitsInUse();
  const stamps = fs
    .readdirSync(dir)
    .map((commit) => ({ commit, at: fs.statSync(path.join(dir, commit)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
  for (const { commit } of stamps.slice(TREES_TO_KEEP)) {
    if (commit === keep || inUse.has(commit)) continue;
    fs.rmSync(readyStamp(commit), { force: true });
    must("git", ["-C", bare, "worktree", "remove", "--force", treeOf(commit)]);
  }
}

/** Runs while holding the lock, so two callers never build the same checkout. */
function prepareLocked(commit) {
  const stamp = readyStamp(commit);
  if (fs.existsSync(stamp)) return;
  const bare = path.join(WORK, "repo.git");
  if (!fs.existsSync(path.join(bare, "HEAD"))) {
    fs.rmSync(bare, { recursive: true, force: true });
    must("git", ["clone", "--quiet", "--bare", REPO, bare]);
  }
  must("git", ["-C", bare, "fetch", "--quiet", "origin", commit]);
  const tree = treeOf(commit);
  fs.rmSync(tree, { recursive: true, force: true });
  must("git", ["-C", bare, "worktree", "prune"]);
  must("git", ["-C", bare, "worktree", "add", "--quiet", "--force", "--detach", tree, commit]);
  if (fs.existsSync(path.join(tree, "pnpm-lock.yaml"))) {
    must("pnpm", ["install", "--frozen-lockfile", "--reporter=append-only"], { cwd: tree });
  }
  fs.writeFileSync(stamp, new Date().toISOString());
  removeOldTrees(bare, commit);
}

function prepare(commit) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new UsageError("the commit must be a full 40 character hash");
  for (const dir of ["trees", "ready"]) fs.mkdirSync(path.join(WORK, dir), { recursive: true });
  const stamp = readyStamp(commit);
  if (!fs.existsSync(stamp)) {
    must("flock", [path.join(WORK, "prepare.lock"), process.execPath, SELF, "prepare", commit]);
  }
  fs.utimesSync(stamp, new Date(), new Date());
  return treeOf(commit);
}

// --------------------------------------------------------------------- jobs

function createJob(commit, command, timeout) {
  const time = new Date().toISOString();
  const id = `${time.slice(0, 19).replace(/[-:T]/g, "")}-${randomBytes(3).toString("hex")}`;
  const job = { id, commit, command, timeout, startedAt: time, instance: currentInstance() };
  fs.mkdirSync(path.join(LOGS, id), { recursive: true });
  fs.writeFileSync(path.join(LOGS, id, "job.json"), JSON.stringify(job, null, 2));
  return job;
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Creating a folder either works or fails, so two jobs never get the same slot. */
async function takeSlot(onWaiting) {
  const dir = path.join(WORK, "slots", currentInstance());
  fs.mkdirSync(dir, { recursive: true });
  for (let round = 0; ; round++) {
    for (let i = 0; i < slots(); i++) {
      const slot = path.join(dir, String(i));
      const owner = Number(readJson(path.join(slot, "pid.json")) ?? 0);
      if (owner > 0 && !isAlive(owner)) fs.rmSync(slot, { recursive: true, force: true });
      try {
        fs.mkdirSync(slot);
      } catch {
        continue;
      }
      fs.writeFileSync(path.join(slot, "pid.json"), String(process.pid));
      return () => fs.rmSync(slot, { recursive: true, force: true });
    }
    if (round === 0) onWaiting();
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

async function runJob(job, onChunk = () => {}) {
  const dir = path.join(LOGS, job.id);
  const log = fs.createWriteStream(path.join(dir, "output.log"), { flags: "a" });
  const release = await takeSlot(() => onChunk(Buffer.from("waiting for other commands to finish\n")));
  return new Promise((resolve) => {
    const child = spawn("bash", ["-o", "pipefail", "-c", job.command], {
      cwd: treeOf(job.commit),
      detached: true,
      env: { ...process.env, AZARA_COMMIT: job.commit },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let timedOut = false;
    const signalGroup = (signal) => {
      try {
        process.kill(-child.pid, signal);
      } catch {
        // The whole group has already exited.
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      signalGroup("SIGTERM");
      setTimeout(() => signalGroup("SIGKILL"), KILL_GRACE_MS).unref();
    }, job.timeout * 1000);
    const receive = (chunk) => {
      log.write(chunk);
      onChunk(chunk);
    };
    child.stdout.on("data", receive);
    child.stderr.on("data", receive);
    child.on("error", (error) => receive(Buffer.from(`${error.message}\n`)));
    // Anything the command left running would keep its pipes open forever.
    child.on("exit", () => signalGroup("SIGTERM"));
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      release();
      const exit = timedOut ? EXIT_TIMED_OUT : (code ?? 128 + (os.constants.signals[signal] ?? 0));
      if (timedOut) receive(Buffer.from(`stopped after ${job.timeout} s\n`));
      log.end(() => {
        const result = { code: exit, finishedAt: new Date().toISOString() };
        fs.writeFileSync(path.join(dir, "exit.json"), JSON.stringify(result));
        resolve(exit);
      });
    });
  });
}

/** Forwards whole lines only, so output from parallel commands never mixes. */
function linePrinter(prefix) {
  let rest = "";
  return {
    write(chunk) {
      const lines = (rest + chunk.toString("utf8")).split("\n");
      rest = lines.pop() ?? "";
      if (lines.length > 0) process.stdout.write(lines.map((line) => `${prefix}${line}\n`).join(""));
    },
    flush() {
      if (rest !== "") process.stdout.write(`${prefix}${rest}\n`);
      rest = "";
    },
  };
}

async function runCommands(commit, args) {
  const timeout = takeNumber(args, "--timeout", 600);
  const detach = takeSwitch(args, "--detach");
  if (args.length === 0) throw new UsageError("no command given");
  prepare(commit);
  const jobs = args.map((command) => createJob(commit, decodeCommand(command), timeout));

  if (detach) {
    for (const job of jobs) {
      spawn(process.execPath, [SELF, "exec", job.id], { detached: true, stdio: "ignore" }).unref();
      console.log(`JOB:${job.id} $ ${job.command}`);
    }
    return 0;
  }

  // A dropped connection must not stop the job. Its log and exit code stay on
  // the volume and `status` reads them.
  process.on("SIGHUP", () => {});
  process.stdout.on("error", () => {});
  const codes = await Promise.all(
    jobs.map(async (job, index) => {
      const printer = linePrinter(`[${index + 1}] `);
      const startedAt = Date.now();
      const code = await runJob(job, (chunk) => printer.write(chunk));
      printer.flush();
      const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
      console.log(`[${index + 1}] DONE exit ${code} after ${seconds} s, job ${job.id} $ ${job.command}`);
      return code;
    }),
  );
  return codes.find((code) => code !== 0) ?? 0;
}

function tailOf(id, lines) {
  try {
    const all = fs.readFileSync(path.join(LOGS, id, "output.log"), "utf8").split("\n");
    if (all.at(-1) === "") all.pop();
    return all.slice(-lines).join("\n");
  } catch {
    return "";
  }
}

function describeJob(id) {
  if (!/^[0-9]{14}-[0-9a-f]{6}$/.test(id ?? "")) throw new UsageError("unknown job id");
  const job = readJson(path.join(LOGS, id, "job.json"));
  if (!job) throw new UsageError(`no job ${id}`);
  const exit = readJson(path.join(LOGS, id, "exit.json"));
  const state = exit ? "finished" : job.instance === currentInstance() ? "running" : "lost";
  return { job, exit, state };
}

function printJob(id, tail) {
  const { job, exit, state } = describeJob(id);
  const until = exit ? Date.parse(exit.finishedAt) : Date.now();
  const seconds = Math.round((until - Date.parse(job.startedAt)) / 1000);
  console.log(`JOB:${id} ${state} after ${seconds} s, commit ${job.commit.slice(0, 7)} $ ${job.command}`);
  const text = tailOf(id, tail);
  if (text !== "") console.log(text);
  // 75 is EX_TEMPFAIL: the job has no result yet.
  return exit ? exit.code : state === "running" ? 75 : 1;
}

async function waitForJob(id, seconds, tail) {
  const deadline = Date.now() + seconds * 1000;
  while (describeJob(id).state === "running" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return printJob(id, tail);
}

function listJobs() {
  const ids = fs.existsSync(LOGS) ? fs.readdirSync(LOGS).sort().slice(-20) : [];
  for (const id of ids) {
    const { job, exit, state } = describeJob(id);
    console.log(`${id} ${state}${exit ? ` exit ${exit.code}` : ""} ${job.commit.slice(0, 7)} $ ${job.command}`);
  }
  return 0;
}

/** Prints a folder so that a caller without any other access can save it. */
function printFolder(folder) {
  if (folder === undefined || !fs.existsSync(folder)) throw new UsageError(`no folder ${folder}`);
  const done = spawnSync("tar", ["-czf", "-", "-C", folder, "."], { maxBuffer: 256 * 1024 * 1024 });
  if (done.status !== 0) throw new Error(String(done.stderr));
  const text = done.stdout.toString("base64");
  for (let at = 0; at < text.length; at += 4_000) console.log(text.slice(at, at + 4_000));
  return 0;
}

// ------------------------------------------------------------------ service

function serve() {
  fs.mkdirSync(LOGS, { recursive: true });
  fs.mkdirSync(WORK, { recursive: true });
  const shared = SHARED_ENV.filter((name) => process.env[name] !== undefined);
  fs.writeFileSync(ENV_FILE, JSON.stringify(Object.fromEntries(shared.map((name) => [name, process.env[name]]))));
  fs.writeFileSync(INSTANCE_FILE, randomBytes(8).toString("hex"));
  const port = Number(process.env.PORT ?? 8080);
  const server = createServer((request, response) => {
    const found = request.url === "/healthz";
    response.writeHead(found ? 200 : 404, { "content-type": "application/json" });
    response.end(JSON.stringify(found ? { ok: true } : { error: "not found" }));
  });
  server.listen(port, "::", () => console.log(`workbench listening on ${port}`));
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => server.close(() => process.exit(0)));
}

async function main() {
  const [first, ...args] = process.argv.slice(2);
  if (first !== "serve") Object.assign(process.env, readJson(ENV_FILE) ?? {});
  switch (first) {
    case "serve":
      serve();
      return null;
    case "prepare":
      prepareLocked(args[0]);
      return null;
    case "exec":
      await runJob(describeJob(args[0]).job);
      return null;
    case "status":
      return printJob(args[0], takeNumber(args, "--tail", 60));
    case "wait": {
      const tail = takeNumber(args, "--tail", 60);
      return await waitForJob(args[0], takeNumber(args, "--for", 540), tail);
    }
    case "jobs":
      return listJobs();
    case "get":
      return printFolder(args[0]);
    case undefined:
      throw new UsageError("usage: run.mjs <commit> \"<command>\" ... | status <job> | wait <job> | jobs | get <folder> | serve");
    default:
      return await runCommands(first, args);
  }
}

try {
  const code = await main();
  if (code !== null) {
    console.log(`EXIT:${code}`);
    process.exitCode = code;
  }
} catch (error) {
  console.log(error instanceof UsageError ? `usage error: ${error.message}` : String(error?.stack ?? error));
  console.log("EXIT:1");
  process.exitCode = 1;
}
