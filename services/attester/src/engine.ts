// Runs the second engine: a program of its own that shares no code with the first one.
// See docs/05 and docs/06 section 6.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ENGINE_EXIT_CODES, hashLedger, isEngineErrorCode } from "@azara/protocol";
import type { EngineErrorCode, Hex } from "@azara/protocol";
import { createWatch, pause } from "@azara/shared";
import type { Service } from "@azara/shared";
import { z } from "zod";

const TRY_AGAIN_AFTER_MS = 60_000;
const LONGEST_RUN_MS = 5 * 60_000;
const DOWNLOAD_LIMIT_MS = 2 * 60_000;
/** The result for 100,000 recipients takes about 12 MB. */
const LONGEST_RESULT = 64 * 1024 * 1024;

const RESULT = /^azara-result,1\nledger,(0x[0-9a-f]{64})\nroot,(0x[0-9a-f]{64})\nweight,([0-9]+)\ntotal,([0-9]+)\ndust,([0-9]+)\ncount,([0-9]+)\n/;

export type EngineAnswer =
  | { ok: true; root: Hex; total: bigint; count: bigint; text: string }
  /** The engine read the ledger and found this wrong with it. */
  | { ok: false; code: EngineErrorCode };

export type Engine = { sha256: string; run: (ledger: Uint8Array) => Promise<EngineAnswer> };
export type EngineSource = { directory: string; url: string; sha256: string };

/** The program is not the one that was tested. Nothing may be confirmed with it. */
export class WrongEngine extends Error {}

export const releaseSchema = z.object({ tag: z.string(), engineSha256: z.string(), verdictSha256: z.string() });

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Runs the program once. Throws when it gives no answer, which says nothing about the ledger. */
async function runEngine(file: string, ledger: Uint8Array): Promise<EngineAnswer> {
  const child = spawn(file, [], { env: {}, stdio: "pipe", timeout: LONGEST_RUN_MS, killSignal: "SIGKILL" });
  const output: Buffer[] = [];
  const complaint: Buffer[] = [];
  let size = 0;
  child.stdout.on("data", (part: Buffer) => {
    size += part.length;
    if (size > LONGEST_RESULT) child.kill("SIGKILL");
    else output.push(part);
  });
  child.stderr.on("data", (part: Buffer) => {
    if (complaint.length < 100) complaint.push(part);
  });
  child.stdin.on("error", () => undefined); // it stops reading at the first mistake
  child.stdin.end(ledger);
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });

  if (exitCode === 0) {
    const text = Buffer.concat(output).toString("latin1");
    const [, ledgerHash, root, , total, , count] = RESULT.exec(text) ?? [];
    if (ledgerHash !== hashLedger(ledger) || root === undefined || total === undefined || count === undefined) {
      throw new Error("the engine wrote something that is not a result for this ledger");
    }
    return { ok: true, root: root as Hex, total: BigInt(total), count: BigInt(count), text };
  }
  const name = Buffer.concat(complaint).toString("utf8").trim();
  if (isEngineErrorCode(name) && ENGINE_EXIT_CODES[name] === exitCode) return { ok: false, code: name };
  throw new Error(`the engine gave no answer: ${name || "no message"} (exit code ${exitCode})`);
}

/** Compares the answers of the engine with the vectors of docs/04 section 10. */
async function selfTest(file: string, vectors: string): Promise<void> {
  const names = (await readdir(vectors)).filter((name) => name.endsWith(".ledger")).sort();
  for (const name of names) {
    const [ledger, expected] = await Promise.all([
      readFile(path.join(vectors, name)),
      readFile(path.join(vectors, name.replace(/ledger$/, "result")), "utf8"),
    ]);
    const answer = await runEngine(file, ledger);
    if (!answer.ok || answer.text !== expected) throw new WrongEngine(`the engine gives another result for ${name}`);
  }
  const broken = z
    .array(z.object({ name: z.string(), code: z.string(), ledger: z.string() }))
    .parse(JSON.parse(await readFile(path.join(vectors, "errors.json"), "utf8")));
  for (const { name, code, ledger } of broken) {
    const answer = await runEngine(file, new TextEncoder().encode(ledger));
    if (answer.ok || answer.code !== code) throw new WrongEngine(`the engine does not answer "${name}" with ${code}`);
  }
  if (names.length < 5 || broken.length === 0) throw new Error(`${vectors} holds no complete set of vectors`);
}

/**
 * Takes the engine from `directory`, or from `url` when that one has another hash, and
 * makes sure that it answers every vector right. Throws WrongEngine when it doesn't.
 */
export async function loadEngine(options: EngineSource): Promise<Engine> {
  let file = path.join(options.directory, "azara_engine");
  const stored = await readFile(file).catch(() => null);
  if (stored === null || sha256(stored) !== options.sha256) {
    const response = await fetch(options.url, { signal: AbortSignal.timeout(DOWNLOAD_LIMIT_MS) });
    if (!response.ok) throw new Error(`the engine could not be downloaded, status ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (sha256(bytes) !== options.sha256) throw new WrongEngine(`the engine has the hash ${sha256(bytes)}, not ${options.sha256}`);
    file = path.join(await mkdtemp(path.join(tmpdir(), "azara-engine-")), "azara_engine");
    await writeFile(file, bytes);
    await chmod(file, 0o755);
  }
  await selfTest(file, path.join(options.directory, "vectors"));
  return { sha256: options.sha256, run: (ledger) => runEngine(file, ledger) };
}

/** Never settles for another engine than the expected one. Keeps trying, so that the service stays alive and its alarm is seen. */
export async function waitForEngine(
  source: EngineSource, { alert, log, signal, report }: Pick<Service<unknown>, "alert" | "log" | "signal" | "report">,
): Promise<Engine> {
  const watch = createWatch(alert, "TASK_FAILING");
  for (;;) {
    try {
      const engine = await loadEngine(source);
      report({ state: "working" });
      return engine;
    } catch (error) {
      report({ state: "awaiting_engine" });
      if (error instanceof WrongEngine) alert("ENGINE_HASH", error.message);
      else log.warn({ err: error }, "the second engine is not ready");
      watch.failed("engine", "The second engine could not be loaded for 5 minutes, so no epoch is confirmed.");
    }
    await pause(TRY_AGAIN_AFTER_MS, signal);
    signal.throwIfAborted();
  }
}

/**
 * What a real build has shown about this engine. Null when the file is about another
 * engine, because then nothing is known about this one.
 */
export async function readVerdict(directory: string, engineSha256: string): Promise<Record<string, unknown> | null> {
  const bytes = await readFile(path.join(directory, "verdict.json"));
  const release = releaseSchema.parse(JSON.parse(await readFile(path.join(directory, "release.json"), "utf8")));
  if (sha256(bytes) !== release.verdictSha256) return null;
  const verdict = z.record(z.string(), z.unknown()).parse(JSON.parse(bytes.toString("utf8")));
  return verdict.engineSha256 === engineSha256 ? verdict : null;
}
