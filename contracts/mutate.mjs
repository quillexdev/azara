// Proves that the tests notice mistakes. Each entry in mutations.json breaks one
// rule of the contracts in a copy of this folder, and at least one test must fail.
//
//   node mutate.mjs [--jobs 4]
//
// The last line is a JSON summary. The exit code is 1 when a mutation survives.
import { spawn } from "node:child_process";
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({ options: { jobs: { type: "string", default: "4" } } });

function run(cwd, args) {
  return new Promise((resolve, reject) => {
    // Fewer random runs than the full suite, because every mutation compiles and tests from scratch.
    const env = { ...process.env, FOUNDRY_FUZZ_RUNS: "256", FOUNDRY_INVARIANT_RUNS: "24" };
    const child = spawn("forge", args, { cwd, env });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output }));
  });
}

async function test(mutation) {
  const parent = await mkdtemp(path.join(os.tmpdir(), "azara-mutation-"));
  const dir = path.join(parent, "contracts");
  try {
    for (const name of ["src", "test", "foundry.toml"]) {
      await cp(path.join(ROOT, name), path.join(dir, name), { recursive: true });
    }
    await symlink(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"));
    await cp(path.join(ROOT, "../engine/vectors"), path.join(parent, "engine/vectors"), { recursive: true });
    if (mutation !== null) {
      const file = path.join(dir, mutation.file);
      const source = await readFile(file, "utf8");
      if (source.split(mutation.find).length !== 2) throw new Error(`${mutation.id}: the text to replace must occur once`);
      await writeFile(file, source.replace(mutation.find, () => mutation.replace));
    }
    const build = await run(dir, ["build"]);
    if (build.code !== 0) throw new Error(`${mutation?.id ?? "the original"} does not compile:\n${build.output}`);
    const { code, output } = await run(dir, ["test"]);
    const failures = [...output.matchAll(/^\[FAIL[^\]]*\] (\w+)/gm)].map((match) => match[1]);
    return { passed: code === 0, failures: [...new Set(failures)], output };
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}

const mutations = JSON.parse(await readFile(path.join(ROOT, "mutations.json"), "utf8"));
const original = await test(null);
if (!original.passed) throw new Error(`the tests must pass before anything is changed:\n${original.output}`);

const waiting = [...mutations];
const survivors = [];
async function worker() {
  for (let mutation = waiting.shift(); mutation !== undefined; mutation = waiting.shift()) {
    const { passed, failures } = await test(mutation);
    if (passed) survivors.push(mutation.id);
    console.log(`${passed ? "SURVIVED" : "caught  "} ${mutation.id} ${mutation.breaks}${passed ? "" : `: ${failures.slice(0, 3).join(", ")}`}`);
  }
}
await Promise.all(Array.from({ length: Number(values.jobs) }, worker));
console.log(JSON.stringify({ mutations: mutations.length, caught: mutations.length - survivors.length, survivors }));
process.exitCode = survivors.length === 0 ? 0 : 1;
