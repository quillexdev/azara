// Whether the contracts of this image are right, and whether the one on the chain is one of them.
// Coverage, Slither and the mutations belong to the source and not to the image. See docs/15 S3.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AppEnv } from "@azara/chain/config";
import type { z } from "zod";
import type { Outcome, Run } from "../command.ts";
import { lowercase, openChain, operatorsOf, treasuryAccess } from "../context.ts";
import { loadBuilds } from "../contracts/build.ts";
import { checkFactory } from "../contracts/check.ts";
import type { FactoryContext } from "../contracts/check.ts";
import { must, mustEqual } from "./check.ts";
import { runProgram } from "./programs.ts";
import type { Answer } from "./programs.ts";
import { once, runScenarios, stageOf } from "./runner.ts";
import type { Notes, Scenario } from "./runner.ts";

const SOURCES = fileURLToPath(new URL("../../../../contracts/", import.meta.url));
const NAMES = ["AzaraFactory", "AzaraDistributor", "RevenueSplitter"] as const;
const TESTS_LIMIT_MS = 20 * 60_000;
const COMPARISON_LIMIT_MS = 60_000;

type Bench = FactoryContext & {
  /** Compiles everything anew and runs the tests with the settings of foundry.toml. */
  test: () => Promise<Answer>;
  /** Where the compiled contracts are afterwards, because the image itself can't be changed. */
  compiled: string;
  signal: AbortSignal;
};

type TestResult = { status: string; reason: string | null; kind: Partial<Record<string, { runs?: number; calls?: number }>> };
type Report = Record<string, { test_results: Record<string, TestResult> }>;

async function passTests({ test }: Bench, { evidence }: Notes): Promise<void> {
  const { output, complaint } = await test();
  must(output.length > 0, `the tests did not run: ${complaint.slice(-1_000)}`);
  const files = Object.values(JSON.parse(output.toString("utf8")) as Report);
  const tests = files.flatMap(({ test_results: results }) => Object.entries(results));
  const failed = tests.filter(([, { status }]) => status !== "Success");
  mustEqual("the tests that did not pass", failed.map(([name, { status, reason }]) => `${name}: ${reason ?? status}`), []);
  must(tests.length > 0, "there are no tests");
  const add = (kind: string, unit: "runs" | "calls") => tests.reduce((sum, [, result]) => sum + (result.kind[kind]?.[unit] ?? 0), 0);
  evidence({ tests: tests.length, fuzzRuns: add("Fuzz", "runs"), invariantCalls: add("Invariant", "calls") });
}

/** What gets deployed was compiled when the image was built, and the interfaces were written by hand. */
async function compareBuilds({ test, compiled, builds: { compiler, contracts }, signal }: Bench, { evidence }: Notes): Promise<void> {
  await test();
  for (const name of NAMES) {
    const { bytecode } = JSON.parse(await readFile(path.join(compiled, `${name}.sol`, `${name}.json`), "utf8")) as { bytecode: { object: string } };
    must(bytecode.object === contracts[name].bytecode, `the image would deploy other code for ${name} than its compiler makes now`);
  }
  const { exitCode, output, complaint } = await runProgram(process.execPath, [path.join(SOURCES, "check-abi.ts"), compiled], {
    signal, limitMs: COMPARISON_LIMIT_MS,
  });
  const lines = output.toString("utf8").trim().split("\n");
  must(exitCode === 0, `an interface differs from its contract: ${[...lines, complaint].join(" ").slice(0, 1_000)}`);
  evidence({ compiler, interfaces: lines.slice(0, -1) });
}

async function checkDeployment(bench: Bench, { evidence }: Notes): Promise<void> {
  const checks = await checkFactory(bench);
  mustEqual("what is wrong with the factory", checks.filter(({ passed }) => !passed).map(({ name, detail }) => `${name}: ${detail}`), []);
  evidence(Object.fromEntries(checks.map(({ name, detail }) => [name, detail])));
}

const ONLY_HERE = ["rehearsal"] as const;

const SCENARIOS: readonly Scenario<Bench>[] = [
  { id: "CONTRACTS1", title: "Pass every test of the contracts with the compiler of this image", environments: ONLY_HERE, run: passTests },
  { id: "CONTRACTS2", title: "Deploy what the compiler makes, and talk to it through the same interfaces", environments: ONLY_HERE, run: compareBuilds },
  { id: "CONTRACTS3", title: "Find the factory of this image on the chain, with the limits of this environment", environments: ONLY_HERE, run: checkDeployment },
];

export const contractsSuite = {
  environments: ONLY_HERE,
  variables: treasuryAccess,
  run: async (run: Run<z.infer<z.ZodObject<typeof treasuryAccess>> & { APP_ENV: AppEnv }>): Promise<Outcome> => {
    const { env, log, signal } = run;
    const { config, client } = await openChain(env, { log, signal });
    const folder = await mkdtemp(path.join(tmpdir(), "azara-contract-tests-"));
    const [compiled, cache] = [path.join(folder, "out"), path.join(folder, "cache")];
    const test = once(() =>
      runProgram("forge", ["test", "--json", "--out", compiled, "--cache-path", cache], {
        cwd: SOURCES, signal, limitMs: TESTS_LIMIT_MS,
        env: { ...process.env, FOUNDRY_FUZZ_FAILURE_PERSIST_DIR: cache, FOUNDRY_INVARIANT_FAILURE_PERSIST_DIR: cache },
      }),
    );
    const world: Bench = {
      config, client, signal, test, compiled, builds: loadBuilds(), operators: operatorsOf(env), treasury: lowercase(env.DEPLOYER_PRIVATE_KEY.address),
    };
    try {
      return await runScenarios(SCENARIOS, { world, ...stageOf(run) });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  },
} as const;
