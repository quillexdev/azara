import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decrypt, encrypt } from "./backup.ts";
import { addressesOf, createWallets } from "./wallets.ts";
import type { Wallets } from "./wallets.ts";

/** Turning a password into a key is slow on purpose, and even slower on a busy machine. */
const timeout = 30_000;

let folder: string;
beforeAll(() => {
  folder = mkdtempSync(path.join(tmpdir(), "azara-wallets-"));
});
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

const scripts = fileURLToPath(new URL("../scripts/", import.meta.url));

function runScript(name: "create-wallets" | "open-wallets", args: string[], bin = scripts) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [path.join(scripts, `${name}.mjs`), ...args], {
    encoding: "utf8", env: { ...process.env, PATH: [bin, process.env.PATH].join(path.delimiter) },
  });
  return { status, output: `${stdout}${stderr}` };
}

/** What `--to-folder` wrote for one service. */
const valuesOf = (target: string, service: string) => Object.fromEntries(
  readFileSync(path.join(target, `${service}.env`), "utf8").trim().split("\n").map((line) => /^(\w+)=(.*)$/.exec(line)?.slice(1) ?? []),
) as Record<string, string>;

describe("the addresses", () => {
  it("of the contracts follow from the Treasury alone", () => {
    // The first two accounts of Foundry's public test phrase, and what the first one creates.
    const treasury = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
    const other = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
    expect(addressesOf("rehearsal", { treasury, publisher: other, attester: other })).toEqual({
      Treasury: "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266",
      Publisher: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
      Attester: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
      AzaraFactory: "0x5fbdb2315678afecb367f032d93f642f64180aa3",
      StagingUSD: "0xe7f1725e7734ce288f8367e1bb143e90bb3f0512",
      StagingToken: "0x9fe46736679d2d9a65f0992f2272de9f3c7fa6e0",
      RehearsalWETH: "0xcf7ed3acca5a467e9e704c703e8d87f634fb0fc9",
    });
  });

  it("belong to the keys, and every service has only its own", () => {
    const { secrets, addresses } = createWallets("staging");
    const secretOf = (service: string, name: string) => secrets.find((secret) => secret.service === service && secret.name === name)?.value as `0x${string}`;
    expect(secrets.map(({ service, name }) => `${service} ${name}`)).toEqual([
      "publisher PUBLISHER_PRIVATE_KEY", "attester ATTESTER_PRIVATE_KEY", "ops DEPLOYER_PRIVATE_KEY", "ops TEST_MNEMONIC",
    ]);
    expect(privateKeyToAccount(secretOf("publisher", "PUBLISHER_PRIVATE_KEY")).address.toLowerCase()).toBe(addresses.Publisher);
    expect(privateKeyToAccount(secretOf("attester", "ATTESTER_PRIVATE_KEY")).address.toLowerCase()).toBe(addresses.Attester);
    expect(privateKeyToAccount(secretOf("ops", "DEPLOYER_PRIVATE_KEY")).address.toLowerCase()).toBe(addresses.Treasury);
    expect(mnemonicToAccount(secretOf("ops", "TEST_MNEMONIC")).address).toMatch(/^0x/);
    expect(new Set(Object.values(addresses)).size).toBe(6);
  });

  it("of production have no test tokens, and its phrase is the one for the first payout", () => {
    const { secrets, addresses } = createWallets("production");
    expect(Object.keys(addresses)).toEqual(["Treasury", "Publisher", "Attester", "AzaraFactory"]);
    expect(secrets.map(({ name }) => name)).toContain("CANARY_MNEMONIC");
    expect(secrets.map(({ name }) => name)).not.toContain("TEST_MNEMONIC");
  });
});

describe("the backup", { timeout }, () => {
  it("opens with its password, and with nothing else", () => {
    const backup = encrypt("the keys", "right", "staging wallets");
    expect(backup).not.toContain("the keys");
    expect(decrypt(backup, "right")).toBe("the keys");
    expect(() => decrypt(backup, "wrong")).toThrow("the password is not the right one");
    expect(encrypt("the keys", "right", "staging wallets")).not.toBe(backup);
  });

  it("is refused after any change", () => {
    const backup = JSON.parse(encrypt("the keys", "right", "staging wallets")) as Record<"data" | "tag" | "iv" | "salt" | "label" | "format", string>;
    const flip = (text: string) => {
      const bytes = Buffer.from(text, "base64");
      bytes.writeUInt8(bytes.readUInt8(0) ^ 1, 0);
      return bytes.toString("base64");
    };
    const changes = [
      { data: flip(backup.data) }, { tag: flip(backup.tag) }, { iv: flip(backup.iv) }, { salt: flip(backup.salt) },
      { label: "production wallets" }, { tag: Buffer.from(backup.tag, "base64").subarray(0, 4).toString("base64") },
    ];
    for (const change of changes) expect(() => decrypt(JSON.stringify({ ...backup, ...change }), "right")).toThrow("or the backup was changed");
    expect(() => decrypt(JSON.stringify({ ...backup, format: "zip" }), "right")).toThrow("not a backup");
  });
});

describe("create-wallets.mjs", { timeout }, () => {
  it("writes a folder and a backup that opens again, and prints addresses only", () => {
    const target = path.join(folder, "files");
    const backups = path.join(folder, "backups");
    const args = ["--environment", "staging", "--to-folder", target, "--backups", backups];
    const first = runScript("create-wallets", args);
    expect(first.status).toBe(0);
    const publisher = valuesOf(target, "publisher");
    const attester = valuesOf(target, "attester");
    const ops = valuesOf(target, "ops");
    expect(Object.keys(publisher)).toEqual(["PUBLISHER_PRIVATE_KEY"]);
    expect(Object.keys(attester)).toEqual(["ATTESTER_PRIVATE_KEY"]);
    expect(Object.keys(ops).sort()).toEqual(["ATTESTER_ADDRESS", "DEPLOYER_PRIVATE_KEY", "PUBLISHER_ADDRESS", "TEST_MNEMONIC"]);
    expect(privateKeyToAccount(publisher.PUBLISHER_PRIVATE_KEY as `0x${string}`).address.toLowerCase()).toBe(ops.PUBLISHER_ADDRESS);

    const password = readFileSync(path.join(backups, "staging.password.txt"), "utf8").trim();
    const secrets = [publisher.PUBLISHER_PRIVATE_KEY, attester.ATTESTER_PRIVATE_KEY, ops.DEPLOYER_PRIVATE_KEY, ops.TEST_MNEMONIC, password];
    for (const secret of secrets) expect(first.output).not.toContain(secret);
    expect(first.output).toContain(ops.PUBLISHER_ADDRESS);
    const list = () => readFileSync(path.join(target, "wallets.txt"), "utf8");
    const listed = list();
    expect(listed.trim().split("\n").map((line) => /^(\w+) +0x[0-9a-f]{40}$/.exec(line)?.[1])).toEqual([
      "Treasury", "Publisher", "Attester", "AzaraFactory", "StagingUSD", "StagingToken",
    ]);
    expect(first.output).toContain(listed);
    for (const file of ["staging.wallets.enc", "staging.password.txt"]) expect(statSync(path.join(backups, file)).mode & 0o777).toBe(0o600);

    const opened = path.join(folder, "opened.json");
    const files = [path.join(backups, "staging.wallets.enc"), path.join(backups, "staging.password.txt"), opened];
    const open = runScript("open-wallets", files);
    expect(open.status).toBe(0);
    const { secrets: restored } = JSON.parse(readFileSync(opened, "utf8")) as Wallets;
    expect(restored.map(({ value }) => value)).toEqual(secrets.slice(0, 4));
    for (const secret of secrets) expect(open.output).not.toContain(secret);
    expect(runScript("open-wallets", files).status).toBe(1); // it never writes over a file

    // Again: nothing is replaced, unless that is what somebody asks for.
    const before = readFileSync(path.join(target, "ops.env"), "utf8");
    const second = runScript("create-wallets", args);
    expect(second.status).toBe(1);
    expect(second.output).toContain("staging has wallets already, and nothing was changed: PUBLISHER_PRIVATE_KEY of publisher");
    expect([readFileSync(path.join(target, "ops.env"), "utf8"), list()]).toEqual([before, listed]);

    expect(runScript("create-wallets", [...args, "--rotate"]).status).toBe(0);
    expect(valuesOf(target, "ops").DEPLOYER_PRIVATE_KEY).not.toBe(ops.DEPLOYER_PRIVATE_KEY);
    const kept = readdirSync(backups).filter((name) => /^\d{4}-.*\.staging\./.test(name));
    expect(kept).toHaveLength(2);
    const old = kept.find((name) => name.endsWith(".enc")) ?? "";
    expect(decrypt(readFileSync(path.join(backups, old), "utf8"), password)).toContain(ops.DEPLOYER_PRIVATE_KEY);
  });

  it("replaces only the Treasury when another factory needs one", () => {
    const target = path.join(folder, "again");
    const backups = path.join(folder, "again-backups");
    const args = ["--environment", "production", "--to-folder", target, "--backups", backups];
    const files = ["production.wallets.enc", "production.password.txt"];
    const read = (service: string) => readFileSync(path.join(target, `${service}.env`), "utf8");
    const open = (): Wallets => {
      const [backup = "", password = ""] = files.map((file) => readFileSync(path.join(backups, file), "utf8").trim());
      return JSON.parse(decrypt(backup, password)) as Wallets;
    };
    const tooEarly = runScript("create-wallets", [...args, "--rotate-treasury"]);
    expect(tooEarly).toMatchObject({ status: 1 });
    expect(tooEarly.output).toContain("Nothing was changed");

    expect(runScript("create-wallets", args).status).toBe(0);
    const [publisher, attester, ops, before] = [read("publisher"), read("attester"), valuesOf(target, "ops"), open()];
    const { status, output } = runScript("create-wallets", [...args, "--rotate-treasury"]);
    expect(status).toBe(0);
    const after = open();
    expect([read("publisher"), read("attester")]).toEqual([publisher, attester]);
    expect(valuesOf(target, "ops")).toEqual({ ...ops, DEPLOYER_PRIVATE_KEY: after.secrets.find(({ name }) => name === "DEPLOYER_PRIVATE_KEY")?.value });
    expect(after.addresses).toMatchObject({ Publisher: before.addresses.Publisher, Attester: before.addresses.Attester });
    for (const name of ["Treasury", "AzaraFactory"] as const) {
      expect(after.addresses[name]).not.toBe(before.addresses[name]);
      expect(output).toContain(after.addresses[name]);
    }
    const changed = after.secrets.filter(({ value }) => !before.secrets.some((secret) => secret.value === value));
    expect(changed.map(({ service, name }) => `${name} of ${service}`)).toEqual(["DEPLOYER_PRIVATE_KEY of ops"]);
    for (const { value } of after.secrets) expect(output).not.toContain(value);
    // The key of the one before may still be worth something, so its backup stays.
    expect(readdirSync(backups).filter((name) => /^\d{4}-.*\.production\./.test(name))).toHaveLength(2);
  });

  /** Stands in for Railway's tool, notes how it was called and answers from files. */
  function fakeRailway(name: string, existing: Record<string, Record<string, string | null>>, failOn = "") {
    const bin = path.join(folder, name);
    mkdirSync(bin);
    writeFileSync(path.join(bin, "existing.json"), JSON.stringify(existing));
    writeFileSync(path.join(bin, "railway"), `#!${process.execPath}
      const fs = require("node:fs");
      const args = process.argv.slice(2);
      const service = args[args.indexOf("--service") + 1];
      const input = fs.readFileSync(0, "utf8");
      fs.appendFileSync(${JSON.stringify(path.join(bin, "calls.jsonl"))}, JSON.stringify({ args, input }) + "\\n");
      if (args[1] === "list") console.log("A new version is available\\n" + JSON.stringify(JSON.parse(fs.readFileSync(${JSON.stringify(path.join(bin, "existing.json"))}))[service] ?? {}, null, 2));
      if (args[2] === ${JSON.stringify(failOn)}) { console.error("could not set " + input); process.exit(1); }
    `);
    chmodSync(path.join(bin, "railway"), 0o755);
    const calls = () => readFileSync(path.join(bin, "calls.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { args: string[]; input: string });
    return { bin, calls };
  }

  it("hands every key to its service through the input of the tool", () => {
    const { bin, calls } = fakeRailway("railway-1", { publisher: { RPC_URLS_A: "https://rpc.example" } });
    const list = path.join(bin, "wallets.txt");
    const { status, output } = runScript("create-wallets", ["--environment", "production", "--backups", path.join(bin, "backups"), "--list", list], bin);
    expect(output).toContain(readFileSync(list, "utf8"));
    expect(output).toContain("AzaraFactory");
    expect(status).toBe(0);
    const sent = calls().filter(({ args }) => args[1] === "set");
    const setIn = (service: string, name: string) =>
      ["variable", "set", name, "--stdin", "--service", service, "--skip-deploys", "--environment", "production"];
    expect(sent.map(({ args }) => args)).toEqual([
      setIn("publisher", "PUBLISHER_PRIVATE_KEY"), setIn("attester", "ATTESTER_PRIVATE_KEY"), setIn("ops", "DEPLOYER_PRIVATE_KEY"),
      setIn("ops", "CANARY_MNEMONIC"), setIn("ops", "PUBLISHER_ADDRESS"), setIn("ops", "ATTESTER_ADDRESS"),
    ]);
    for (const { input } of sent.slice(0, 4)) {
      expect(input.length).toBeGreaterThan(40);
      expect(output).not.toContain(input);
      expect(JSON.stringify(calls().map(({ args }) => args))).not.toContain(input);
    }
    expect(output).toContain(sent[4]?.input);
    expect(output).not.toContain("rpc.example");
  });

  it("tells no other service about a new Treasury", () => {
    const { bin, calls } = fakeRailway("railway-4", {});
    const args = ["--environment", "staging", "--backups", path.join(bin, "backups"), "--list", path.join(bin, "wallets.txt")];
    expect(runScript("create-wallets", args, bin).status).toBe(0);
    const before = calls().length;
    expect(runScript("create-wallets", [...args, "--rotate-treasury"], bin).status).toBe(0);
    expect(calls().slice(before).filter(({ args: words }) => words[1] === "set").map(({ args: words }) => words.slice(1, 6))).toEqual([
      ["set", "DEPLOYER_PRIVATE_KEY", "--stdin", "--service", "ops"],
    ]);
  });

  it("changes nothing when a service has its key already, also when nobody can read it", () => {
    const { bin, calls } = fakeRailway("railway-2", { ops: { DEPLOYER_PRIVATE_KEY: null } });
    const backups = path.join(bin, "backups");
    const { status, output } = runScript("create-wallets", ["--environment", "production", "--backups", backups, "--list", path.join(bin, "wallets.txt")], bin);
    expect(status).toBe(1);
    expect(output).toContain("nothing was changed: DEPLOYER_PRIVATE_KEY of ops");
    expect(calls().map(({ args }) => args[1])).toEqual(["list", "list", "list"]);
    expect(readdirSync(bin).sort()).toEqual(["calls.jsonl", "existing.json", "railway"]);
  });

  it("says where it stopped without showing the key, and keeps the backup", () => {
    const { bin, calls } = fakeRailway("railway-3", {}, "ATTESTER_PRIVATE_KEY");
    const backups = path.join(bin, "backups");
    const { status, output } = runScript("create-wallets", ["--environment", "staging", "--backups", backups, "--list", path.join(bin, "wallets.txt")], bin);
    expect(status).toBe(1);
    expect(output).toContain("variable set ATTESTER_PRIVATE_KEY");
    expect(output).toContain("could not set (hidden)");
    const sent = calls().filter(({ args }) => args[1] === "set").map(({ input }) => input);
    expect(sent).toHaveLength(2);
    for (const value of sent) expect(output).not.toContain(value);
    const text = decrypt(readFileSync(path.join(backups, "staging.wallets.enc"), "utf8"), readFileSync(path.join(backups, "staging.password.txt"), "utf8").trim());
    for (const value of sent) expect(text).toContain(value);
  });

  it("asks for the environment", () => {
    expect(runScript("create-wallets", [])).toMatchObject({ status: 1 });
    expect(runScript("create-wallets", ["--environment", "mainnet"]).output).toContain("--environment rehearsal, staging or production");
  });
});
