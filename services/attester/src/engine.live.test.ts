// The runner against the published engine, and against programs that only claim to be it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createLogger } from "@azara/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEngine, readVerdict, waitForEngine, WrongEngine } from "./engine.ts";

const ENGINE = fileURLToPath(new URL("../../../engine", import.meta.url));
const NOWHERE = "http://127.0.0.1:1/";
const made: string[] = [];
let release: { engineSha256: string };

const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
const vector = (name: string) => new Uint8Array(readFileSync(path.join(ENGINE, "vectors", name)));

beforeAll(() => {
  execFileSync("node", [fileURLToPath(new URL("../fetch-engine.mjs", import.meta.url))], { stdio: "inherit" });
  release = JSON.parse(readFileSync(path.join(ENGINE, "release.json"), "utf8")) as typeof release;
});
afterAll(() => {
  for (const directory of made) rmSync(directory, { recursive: true, force: true });
});

/** A folder like the one in the image, in which the engine is this shell script. */
function pretend(script: string | null): { directory: string; sha256: string } {
  const directory = mkdtempSync(path.join(tmpdir(), "azara-pretend-"));
  made.push(directory);
  cpSync(path.join(ENGINE, "vectors"), path.join(directory, "vectors"), { recursive: true });
  if (script === null) return { directory, sha256: release.engineSha256 };
  const file = path.join(directory, "azara_engine");
  writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return { directory, sha256: sha256(file) };
}

/** Serves one file for as long as `use` runs. */
async function serving<T>(file: string, use: (url: string) => Promise<T>): Promise<T> {
  const server = createServer((_, response) => response.end(readFileSync(file)));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await use(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  } finally {
    server.close();
  }
}

describe("the published engine", () => {
  it("passes the self-test and computes a ledger", async () => {
    const engine = await loadEngine({ directory: ENGINE, url: NOWHERE, sha256: release.engineSha256 });
    const answer = await engine.run(vector("V2.ledger"));
    expect(answer).toMatchObject({ ok: true, text: new TextDecoder().decode(vector("V2.result")) });
  });

  it("names what is wrong with a ledger", async () => {
    const engine = await loadEngine({ directory: ENGINE, url: NOWHERE, sha256: release.engineSha256 });
    expect(await engine.run(new TextEncoder().encode("nonsense\n"))).toEqual({ ok: false, code: "BAD_HEADER" });
  });

  it("is downloaded when it is missing", async () => {
    const { directory } = pretend(null);
    const engine = await serving(path.join(ENGINE, "azara_engine"), (url) => loadEngine({ directory, url, sha256: release.engineSha256 }));
    expect(await engine.run(vector("V1.ledger"))).toMatchObject({ ok: true });
  });

  it("comes with the verdict of its own build, and with none for another engine", async () => {
    expect(await readVerdict(ENGINE, release.engineSha256)).toMatchObject({ engineSha256: release.engineSha256, level: "rust" });
    expect(await readVerdict(ENGINE, "0".repeat(64))).toBeNull();
  });
});

describe("another program", () => {
  const load = ({ directory, sha256: hash }: { directory: string; sha256: string }, url = NOWHERE) => loadEngine({ directory, url, sha256: hash });

  it("is refused when its hash differs", async () => {
    const fake = pretend("exit 0");
    const promise = serving(path.join(fake.directory, "azara_engine"), (url) => load({ ...fake, sha256: release.engineSha256 }, url));
    await expect(promise).rejects.toThrow(WrongEngine);
  });

  it("raises the alarm, says so in the heartbeat, and does no work", async () => {
    const fake = pretend("exit 0");
    const log = createLogger("test", "test", "0000000");
    log.level = "silent";
    const stop = new AbortController();
    const raised: string[][] = [];
    const states: unknown[] = [];
    const report = ({ state }: { state?: unknown }) => void states.push(state);
    const alert = (code: string, message: string) => {
      raised.push([code, message]);
      stop.abort(new Error("somebody has seen the alarm"));
    };
    const waiting = serving(path.join(fake.directory, "azara_engine"), (url) =>
      waitForEngine({ directory: fake.directory, url, sha256: release.engineSha256 }, { alert, log, report, signal: stop.signal }));
    await expect(waiting).rejects.toThrow("somebody has seen the alarm");
    expect(raised).toEqual([["ENGINE_HASH", `the engine has the hash ${fake.sha256}, not ${release.engineSha256}`]]);
    expect(states).toEqual(["awaiting_engine"]);
  });

  it.each([
    ["a result for something else", `cat >/dev/null; cat "$(dirname "$0")/vectors/V2.result"`],
    ["the name of an error for a good ledger", "echo MALFORMED_LEDGER >&2; exit 2"],
    ["nothing", "exit 0"],
    ["an unknown message", "echo what >&2; exit 1"],
  ])("does not pass the self-test with %s", async (_, script) => {
    await expect(load(pretend(script))).rejects.toThrow();
  });

  it("does not pass the self-test when it accepts broken ledgers", async () => {
    // Knows every good vector by heart, and says yes to everything else.
    const script = [
      `here="$(dirname "$0")"; in="$(mktemp)"; cat >"$in"`,
      `for ledger in "$here"/vectors/*.ledger; do`,
      `  if cmp -s "$in" "$ledger"; then cat "\${ledger%.ledger}.result"; exit 0; fi`,
      `done`,
      `cat "$here/vectors/V1.result"`,
    ].join("\n");
    await expect(load(pretend(script))).rejects.toThrow();
  });
});
