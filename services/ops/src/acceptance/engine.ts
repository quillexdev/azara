// Whether the second engine gives the same answers as the first one. The attester relies on that,
// so every run tries ledgers that nobody has seen before. See docs/05 section 8.
import { createHash, randomInt } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AppEnv } from "@azara/chain/config";
import type { Db } from "@azara/db";
import { AzaraError, computeEpoch, ENGINE_EXIT_CODES, isEngineErrorCode, writeLedger, writeResult } from "@azara/protocol";
import { breakLedger, Random, randomLedger } from "@azara/protocol/testing/random";
import { z } from "zod";
import { readBeats } from "../autopilot/services.ts";
import type { Outcome, Run } from "../command.ts";
import { must, mustEqual } from "./check.ts";
import { runProgram } from "./programs.ts";
import { runScenarios, stageOf } from "./runner.ts";
import type { Notes, Scenario } from "./runner.ts";

const FOLDER = fileURLToPath(new URL("../../../../engine/", import.meta.url));
const ENGINE = path.join(FOLDER, "azara_engine");
const LARGE_LEDGER = fileURLToPath(new URL("../../../../packages/protocol/src/testing/large.ts", import.meta.url));

const RANDOM_LEDGERS = 2_000;
const AT_ONCE = 8;
/** The most that docs/02 section 7 allows, and what docs/05 section 8 allows for it. */
const LARGEST = { transfers: 500_000, holders: 100_000, seconds: 60, megabytes: 2_048 };
const LIMIT_MS = 60_000;

type Bench = { db: Db; signal: AbortSignal };

/** What an engine says: the text of the result, or the name of the error. */
function askFirst(ledger: Uint8Array): string {
  try {
    return new TextDecoder().decode(writeResult(computeEpoch(ledger)));
  } catch (error) {
    if (error instanceof AzaraError && isEngineErrorCode(error.code)) return error.code;
    throw error;
  }
}

async function askSecond(ledger: Uint8Array, signal: AbortSignal): Promise<string> {
  const { exitCode, output, complaint } = await runProgram(ENGINE, [], { input: ledger, env: {}, limitMs: LIMIT_MS, signal });
  if (exitCode === 0) return output.toString("utf8");
  const code = complaint.trim();
  must(isEngineErrorCode(code) && ENGINE_EXIT_CODES[code] === exitCode && output.length === 0, `the engine ended with ${exitCode} and says "${code}"`);
  return code;
}

/** The attester says in every heartbeat which engine it runs. */
async function checkRelease({ db }: Bench, { evidence }: Notes): Promise<void> {
  const read = (name: string) => readFile(path.join(FOLDER, name));
  const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const [engine, verdict, release] = await Promise.all([read("azara_engine"), read("verdict.json"), read("release.json")]);
  const { tag, engineSha256, verdictSha256 } = z
    .object({ tag: z.string(), engineSha256: z.string(), verdictSha256: z.string() }).parse(JSON.parse(release.toString("utf8")));
  mustEqual("the hash of the engine", sha256(engine), engineSha256);
  mustEqual("the hash of its verdict", sha256(verdict), verdictSha256);
  const { engine: used } = z.object({ engine: z.object({ engineSha256: z.string(), level: z.string() }) }).parse((await readBeats(db)).get("attester")?.detail);
  mustEqual("the engine of the attester", used.engineSha256, engineSha256);
  evidence({ tag, engineSha256, level: used.level });
}

async function repeatVectors({ signal }: Bench, { evidence }: Notes): Promise<void> {
  const folder = path.join(FOLDER, "vectors");
  const read = (name: string) => readFile(path.join(folder, name));
  const names = (await readdir(folder)).filter((name) => name.endsWith(".ledger")).sort();
  const broken = z.array(z.object({ name: z.string(), code: z.string(), ledger: z.string() })).parse(JSON.parse((await read("errors.json")).toString("utf8")));
  must(names.length > 0 && broken.length > 0, "the vectors are missing");
  const vectors = [
    ...(await Promise.all(names.map(async (name) => ({ name, ledger: await read(name), wanted: (await read(name.replace(/ledger$/, "result"))).toString("utf8") })))),
    ...broken.map(({ name, code, ledger }) => ({ name, ledger: Buffer.from(ledger), wanted: code })),
  ];
  for (const { name, ledger, wanted } of vectors) {
    mustEqual(`what the first engine says about "${name}"`, askFirst(ledger), wanted);
    mustEqual(`what the second engine says about "${name}"`, await askSecond(ledger, signal), wanted);
  }
  evidence({ results: names.length, errors: broken.length });
}

/** Every second ledger is damaged, and both have to find the same thing wrong with it. */
async function compareRandom({ signal }: Bench, { evidence }: Notes): Promise<void> {
  const seed = randomInt(2 ** 31);
  const random = new Random(seed);
  const answers = new Map<string, number>();
  const compare = async (index: number, ledger: Uint8Array) => {
    const [first, second] = [askFirst(ledger), await askSecond(ledger, signal)];
    must(first === second, `the engines differ on ledger ${index} of seed ${seed}. The first says ${first.slice(0, 500)}, and the second ${second.slice(0, 500)}`);
    const kind = isEngineErrorCode(first) ? first : "result";
    answers.set(kind, (answers.get(kind) ?? 0) + 1);
  };
  for (let start = 0; start < RANDOM_LEDGERS; start += AT_ONCE) {
    const batch = Array.from({ length: AT_ONCE }, (_, i) => {
      const ledger = writeLedger(randomLedger(random));
      return (start + i) % 2 === 0 ? ledger : new TextEncoder().encode(breakLedger(new TextDecoder().decode(ledger), random));
    });
    await Promise.all(batch.map((ledger, i) => compare(start + i, ledger)));
  }
  evidence({ seed, ledgers: RANDOM_LEDGERS, answers: Object.fromEntries([...answers].sort(([a], [b]) => (a < b ? -1 : 1))) });
}

async function measureLargest({ signal }: Bench, { evidence }: Notes): Promise<void> {
  const { transfers, holders, seconds, megabytes } = LARGEST;
  const folder = await mkdtemp(path.join(tmpdir(), "azara-large-ledger-"));
  try {
    const file = path.join(folder, "large.ledger");
    const made = await runProgram(process.execPath, [LARGE_LEDGER, "--transfers", String(transfers), "--holders", String(holders), "--out", file], {
      signal, limitMs: 5 * LIMIT_MS,
    });
    must(made.exitCode === 0, `the ledger could not be written: ${made.complaint.slice(-1_000)}`);
    const ledger = await readFile(file);
    const startedAt = performance.now();
    // With less memory than it wants, the program would end with an error.
    const { exitCode, output, complaint } = await runProgram("sh", ["-c", `ulimit -v ${megabytes * 1_024}; exec "$0"`, ENGINE], {
      signal, input: ledger, limitMs: seconds * 1_000,
    });
    const took = Math.round(performance.now() - startedAt) / 1_000;
    must(exitCode === 0, `the engine ended with ${exitCode} and says "${complaint.trim()}"`);
    must(output.equals(writeResult(computeEpoch(ledger))), "the engines differ on the largest ledger");
    evidence({ transfers, holders, ledgerBytes: ledger.length, seconds: took, withinMegabytes: megabytes });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

const ONLY_HERE = ["rehearsal"] as const;

const SCENARIOS: readonly Scenario<Bench>[] = [
  { id: "ENGINE1", title: "Run the published engine, here and in the attester", environments: ONLY_HERE, run: checkRelease },
  { id: "ENGINE2", title: "Answer every vector right with both engines", environments: ONLY_HERE, run: repeatVectors },
  { id: "ENGINE3", title: "Agree on random ledgers, and on what is wrong with damaged ones", environments: ONLY_HERE, run: compareRandom },
  { id: "ENGINE4", title: "Compute the largest epoch in time, with little memory", environments: ONLY_HERE, isAlone: true, run: measureLargest },
];

export const engineSuite = {
  environments: ONLY_HERE,
  variables: {},
  run: (run: Run<{ APP_ENV: AppEnv }>): Promise<Outcome> =>
    runScenarios(SCENARIOS, { world: { db: run.database.db, signal: run.signal }, ...stageOf(run) }),
} as const;
