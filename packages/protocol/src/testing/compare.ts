// Compares engines on random ledgers, half of them damaged on purpose.
//
//   node packages/protocol/src/testing/compare.ts --seed 1 --count 1250 [--engine <binary>]
//
// Start several with different seeds at the same time to cover more ledgers. With
// --engine, the binary must also print the same bytes and exit with the same code
// as the TypeScript engine. The last line is a JSON summary.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { ENGINE_EXIT_CODES, isEngineErrorCode } from "../errors.ts";
import { writeLedger } from "../ledger.ts";
import { checkProperties, describeOutcome, engineOutcome, referenceOutcome } from "./parity.ts";
import type { Outcome } from "./parity.ts";
import { breakLedger, Random, randomLedger } from "./random.ts";

function binaryOutcome(binary: string, ledger: Uint8Array): Outcome {
  const done = spawnSync(binary, { input: ledger, maxBuffer: 1 << 28 });
  if (done.error) throw done.error;
  if (done.status === 0) return { result: done.stdout.toString("latin1") };
  const code = done.stderr.toString("latin1").trim();
  if (!isEngineErrorCode(code)) throw new Error(`the engine printed an unknown error: ${code}`);
  if (done.status !== ENGINE_EXIT_CODES[code]) throw new Error(`${code} came with exit code ${String(done.status)}`);
  if (done.stdout.length > 0) throw new Error(`${code} came with output on stdout`);
  return { code };
}

const { values } = parseArgs({
  options: {
    seed: { type: "string", default: "1" },
    count: { type: "string", default: "1000" },
    engine: { type: "string" },
  },
});
const seed = Number(values.seed);
const count = Number(values.count);
const random = new Random(seed);
const outcomes = new Map<string, number>();
const startedAt = performance.now();

for (let index = 0; index < count; index++) {
  const input = randomLedger(random);
  const whole = writeLedger(input);
  const damaged = index % 2 === 1;
  const text = damaged ? breakLedger(new TextDecoder().decode(whole), random) : new TextDecoder().decode(whole);
  const bytes = new TextEncoder().encode(text);
  try {
    const expected = describeOutcome(referenceOutcome(text));
    const actual = describeOutcome(engineOutcome(bytes));
    if (actual !== expected) throw new Error(`the TypeScript engine gave\n${actual}\ninstead of\n${expected}`);
    if (!damaged) checkProperties(bytes, input);
    if (values.engine !== undefined) {
      const other = describeOutcome(binaryOutcome(values.engine, bytes));
      if (other !== expected) throw new Error(`the binary gave\n${other}\ninstead of\n${expected}`);
    }
    const kind = isEngineErrorCode(expected) ? expected : "OK";
    outcomes.set(kind, (outcomes.get(kind) ?? 0) + 1);
  } catch (error) {
    const file = `mismatch-${seed}-${index}.ledger`;
    writeFileSync(file, bytes);
    console.error(`seed ${seed}, ledger ${index}, saved as ${file}`);
    throw error;
  }
}

console.log(
  JSON.stringify({
    seed,
    count,
    engine: values.engine ?? null,
    outcomes: Object.fromEntries([...outcomes].sort(([a], [b]) => (a < b ? -1 : 1))),
    seconds: Number(((performance.now() - startedAt) / 1000).toFixed(1)),
  }),
);
