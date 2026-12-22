import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { afterAll, describe, expect, test } from "vitest";

const MAIN = fileURLToPath(new URL("./main.ts", import.meta.url));
const VECTORS = fileURLToPath(new URL("../../../engine/vectors/", import.meta.url));
const vector = (file: string) => path.join(VECTORS, file);
const scratch = mkdtempSync(path.join(tmpdir(), "azara-cli-"));
afterAll(() => {
  rmSync(scratch, { recursive: true });
});

function azara(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [MAIN, ...args], { encoding: "utf8" });
  return { status, stdout, stderr };
}

describe("result", () => {
  test("prints the canonical result", () => {
    const { status, stdout } = azara("result", "--ledger", vector("V2.ledger"));
    expect(stdout).toBe(readFileSync(vector("V2.result"), "utf8"));
    expect(status).toBe(0);
  });

  test("reads a gzip file", () => {
    const file = path.join(scratch, "V1.ledger.gz");
    writeFileSync(file, gzipSync(readFileSync(vector("V1.ledger"))));
    expect(azara("result", "--ledger", file).stdout).toBe(readFileSync(vector("V1.result"), "utf8"));
  });

  test("names the problem in a broken ledger", () => {
    const file = path.join(scratch, "broken.ledger");
    writeFileSync(file, readFileSync(vector("V1.ledger"), "utf8").replace("end,2", "end,3"));
    expect(azara("result", "--ledger", file)).toEqual({
      status: 2,
      stdout: "",
      stderr: "The ledger is not valid: BAD_END\n",
    });
  });
});

describe("proof", () => {
  test("prints what claim() needs, and accepts a checksummed address", () => {
    const { status, stdout } = azara(
      "proof", "--ledger", vector("V4.ledger"), "--account", "0x2222222222222222222222222222222222222222",
    );
    expect(status).toBe(0);
    expect(stdout).toContain("amount  499\n");
    expect(stdout).toContain('proof   ["0x5ee5865c025e6ae753d7d2be8550b32fbc59e28d686d66dd707dd3b5b8f8bc83"]\n');
    expect(azara("proof", "--ledger", vector("V3.ledger"), "--account", `0x${"A".repeat(40)}`).stdout).toContain("proof   []\n");
  });

  test("says so when the account receives nothing", () => {
    const { status, stdout } = azara("proof", "--ledger", vector("V4.ledger"), "--account", `0x${"1".repeat(40)}`);
    expect(stdout).toContain("has no payout in this ledger");
    expect(status).toBe(1);
  });
});

describe("usage", () => {
  test("help explains every command", () => {
    const { status, stdout } = azara("--help");
    expect(status).toBe(0);
    for (const command of ["verify", "result", "proof"]) expect(stdout).toContain(`azara ${command}`);
  });

  test.each([
    [["result"], "--ledger is missing"],
    [["proof", "--ledger", "x", "--account", "0x12"], "--account is not an address"],
    [["verify", "--distributor", `0x${"1".repeat(40)}`, "--epoch", "0", "--rpc", "http://localhost"], "--epoch is not a number"],
    [["deploy"], "unknown command deploy"],
    [["result", "--unknown"], "Unknown option"],
  ])("%j is rejected", (args, message) => {
    const { status, stderr } = azara(...args);
    expect(stderr).toContain(message);
    expect(status).toBe(2);
  });
});
