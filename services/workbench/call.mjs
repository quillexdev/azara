// Runs commands on the Railway workbench and exits with their real exit code.
//
//   node services/workbench/call.mjs "<command>" ["<command>" ...] [--timeout 600] [--tail 40] [--detach]
//   node services/workbench/call.mjs status <job> | wait <job> [--for 540] | jobs
//   node services/workbench/call.mjs get <folder on the workbench> <local folder>
//
// `--on workbench-web` uses the second machine, which is there for browsers and builds of the
// website. A job and its files stay on the machine that ran it.
//
// Write the remote folder without its first slash, for example tmp/shots. Git Bash turns
// /tmp/shots into a Windows path.
//
// Commands given together run at the same time. The pushed HEAD commit is used
// unless --commit is given. Full output goes to .run/workbench/, and only the end
// of each command's output is printed here. While .run/notice.md exists, every call
// points to it, so that everybody who works at the same time learns what has changed.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const LOST_CONNECTION = 255;
/** Railway answers with this, before anything has run, while it can't check the SSH key. */
const UNAVAILABLE = '"status":"unavailable"';
const TRIES = 12;
const TRY_AGAIN_MS = 20_000;

function takeValue(args, name) {
  const at = args.indexOf(name);
  if (at === -1) return undefined;
  const [, value] = args.splice(at, 2);
  if (value === undefined) throw new Error(`${name} needs a value`);
  return value;
}

function git(...args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
}

function pushedCommit(wanted) {
  const commit = git("rev-parse", "--verify", `${wanted ?? "HEAD"}^{commit}`);
  if (git("branch", "--remotes", "--contains", commit) === "") {
    throw new Error(`commit ${commit.slice(0, 7)} is not pushed, so the workbench cannot fetch it`);
  }
  return commit;
}

const args = process.argv.slice(2);
const tail = Number(takeValue(args, "--tail") ?? 40);
const commit = takeValue(args, "--commit");
const machine = takeValue(args, "--on") ?? "workbench";
if (!/^workbench(-[a-z]+)?$/.test(machine)) throw new Error(`${machine} is not a workbench`);
const isDownload = args[0] === "get";
const isQuery = ["status", "wait", "jobs"].includes(args[0] ?? "");

const remote = [];
let target = "";
if (isDownload) {
  const [, from, to] = args;
  if (from === undefined || to === undefined) throw new Error("get needs a remote folder and a local folder");
  target = path.resolve(to);
  remote.push("get", path.posix.resolve("/", from));
} else if (isQuery) {
  remote.push(...args);
  if (args[0] !== "jobs") remote.push("--tail", String(tail));
} else {
  remote.push(pushedCommit(commit));
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--detach") remote.push(arg);
    else if (arg === "--timeout") remote.push(arg, args[++i] ?? "");
    else remote.push(`b64:${Buffer.from(arg, "utf8").toString("base64url")}`);
  }
}

function sayNotice() {
  const file = path.join(ROOT, ".run", "notice.md");
  if (!fs.existsSync(file)) return;
  const at = fs.statSync(file).mtime.toISOString().slice(11, 16);
  console.log(`Notice to everybody who works in this folder, changed at ${at} UTC: ${file}`);
}

const logDir = path.join(ROOT, ".run", "workbench");
fs.mkdirSync(logDir, { recursive: true });
const logFile = path.join(logDir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}.log`);
const log = fs.createWriteStream(logFile);

/** Runs it on the machine once, and returns everything that was printed. */
function connect() {
  const child = spawn(
    "railway",
    ["ssh", "--service", machine, "--environment", "rehearsal", "--", "node", "/opt/run.mjs", ...remote],
    { cwd: ROOT, shell: process.platform === "win32", stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  const receive = (chunk) => {
    log.write(chunk);
    output += chunk.toString("utf8");
  };
  child.stdout.on("data", receive);
  child.stderr.on("data", receive);
  child.on("error", (error) => receive(Buffer.from(`${error.message}\n`)));
  return new Promise((resolve) => child.on("close", () => resolve(output)));
}

let output = await connect();
for (let attempt = 1; attempt < TRIES && output.includes(UNAVAILABLE); attempt++) {
  if (attempt === 1) console.log("Railway can't check the SSH key right now, so this tries again for some minutes.");
  await sleep(TRY_AGAIN_MS);
  output = await connect();
}
log.end();
show(output);

function show(output) {
  const lines = output.replaceAll("\r", "").split("\n").filter((line) => line !== "");
  const exitLine = lines.findLast((line) => line.startsWith("EXIT:"));
  if (isDownload && exitLine === "EXIT:0") {
    fs.mkdirSync(target, { recursive: true });
    const archive = path.join(target, "download.tar.gz");
    // The railway command adds remarks of its own. They contain spaces, base64 doesn't.
    const encoded = lines.filter((line) => /^[A-Za-z0-9+/=]+$/.test(line)).join("");
    fs.writeFileSync(archive, Buffer.from(encoded, "base64"));
    execFileSync("tar", ["-xzf", "download.tar.gz"], { cwd: target });
    fs.rmSync(archive);
    fs.rmSync(logFile, { force: true });
    console.log(`saved to ${target}`);
    return;
  }
  const groups = new Map();
  for (const line of lines) {
    if (line === exitLine) continue;
    const key = /^\[(\d+)\] /.exec(line)?.[1] ?? "";
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }
  // Lines without a number come from preparing the checkout. They matter only
  // when no command got to run.
  if (groups.size > 1) groups.delete("");
  for (const [, group] of [...groups].sort(([a], [b]) => Number(a) - Number(b))) {
    if (group.length > tail) console.log(`… ${group.length - tail} earlier lines in ${path.relative(ROOT, logFile)}`);
    console.log(group.slice(-tail).join("\n"));
  }
  sayNotice();
  if (exitLine === undefined) {
    console.log("The connection ended before the result arrived. Run `call.mjs jobs` to find the job.");
    process.exitCode = LOST_CONNECTION;
    return;
  }
  console.log(exitLine);
  process.exitCode = Number(exitLine.slice("EXIT:".length));
}
