// Compiles the contracts into one file that holds everything a deployment and its checks
// need. It is part of the image, so what gets deployed is exactly what was tested.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Address, Hex } from "@azara/protocol";
import { encodeDeployData, padHex, toHex } from "viem";
import type { Abi } from "viem";

const TOKENS = "test/mocks/Tokens.sol";
const WALLETS = "test/mocks/Wallets.sol";

/** Where each contract is written. The last four exist for the test suites only. */
const FILES = {
  AzaraFactory: "src/AzaraFactory.sol",
  AzaraDistributor: "src/AzaraDistributor.sol",
  RevenueSplitter: "src/RevenueSplitter.sol",
  StagingUSD: TOKENS,
  StagingToken: TOKENS,
  RehearsalWETH: TOKENS,
  SilentToken: TOKENS,
  BusyToken: TOKENS,
  LegacyPayer: WALLETS,
  RejectingWallet: WALLETS,
} as const;

export type ContractName = keyof typeof FILES;

export type ContractBuild = {
  abi: Abi;
  /** The creation code without the constructor arguments. */
  bytecode: Hex;
  /** The code that ends up on chain, with zeros where the immutable values go. */
  runtimeCode: Hex;
  /** Where the 32 bytes of each immutable value go, counted from the start of the runtime code. */
  immutables: Record<string, number[]>;
  /** What a block explorer needs to compile the contract once more. */
  standardJson: unknown;
  /** For example "src/AzaraFactory.sol:AzaraFactory". */
  source: string;
};

export type ContractBuilds = {
  /** For example "v0.8.30+commit.73712a01". */
  compiler: string;
  contracts: Record<ContractName, ContractBuild>;
};

const SOURCES = fileURLToPath(new URL("../../../../contracts/", import.meta.url));
const FILE = fileURLToPath(new URL("../../dist/contracts.json", import.meta.url));

type Artifact = {
  abi: Abi;
  ast: unknown;
  bytecode: { object: Hex };
  deployedBytecode: { object: Hex; immutableReferences?: Record<string, { start: number }[]> };
  metadata: { compiler: { version: string } };
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** The compiler refers to immutable variables by the ID of their declaration. */
function immutableNames(node: unknown, names = new Map<string, string>()): Map<string, string> {
  if (!isObject(node)) return names;
  if (node.nodeType === "VariableDeclaration" && node.mutability === "immutable") names.set(String(node.id), String(node.name));
  for (const child of Object.values(node)) immutableNames(child, names);
  return names;
}

/** Runs the compiler and writes the file that `loadBuilds` reads. */
export function buildContracts(): ContractBuilds {
  // A folder of its own, because tests build at the same time as others.
  const folder = mkdtempSync(path.join(tmpdir(), "azara-contracts-"));
  try {
    const builds = compile(folder);
    mkdirSync(path.dirname(FILE), { recursive: true });
    const part = `${FILE}.${process.pid}`;
    writeFileSync(part, JSON.stringify(builds));
    renameSync(part, FILE);
    return builds;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function compile(folder: string): ContractBuilds {
  // `forge inspect` compiles again without the syntax tree, so the two must not share their output.
  const outOf = (command: string) => path.join(folder, command, "out");
  const forge = (command: string, ...args: string[]) =>
    execFileSync("forge", [command, "--out", outOf(command), "--cache-path", path.join(folder, command, "cache"), ...args], {
      cwd: SOURCES, encoding: "utf8", maxBuffer: 1 << 28,
    });
  forge("build", "--ast", "src", TOKENS, WALLETS);

  const compilers = new Set<string>();
  const contracts = Object.fromEntries(
    Object.entries(FILES).map(([name, file]) => {
      const text = readFileSync(path.join(outOf("build"), path.basename(file), `${name}.json`), "utf8");
      const { abi, ast, bytecode, deployedBytecode, metadata } = JSON.parse(text) as Artifact;
      compilers.add(`v${metadata.compiler.version}`);
      const names = immutableNames(ast);
      const immutables = Object.entries(deployedBytecode.immutableReferences ?? {}).map(([id, places]) => {
        const variable = names.get(id);
        if (variable === undefined) throw new Error(`${name} has an immutable value without a name`);
        return [variable, places.map(({ start }) => start)];
      });
      const source = `${file}:${name}`;
      const build: ContractBuild = {
        abi, source,
        bytecode: bytecode.object,
        runtimeCode: deployedBytecode.object,
        immutables: Object.fromEntries(immutables) as ContractBuild["immutables"],
        standardJson: JSON.parse(forge("inspect", source, "standardJson")) as unknown,
      };
      return [name, build];
    }),
  ) as ContractBuilds["contracts"];
  const [compiler] = compilers;
  if (compiler === undefined || compilers.size !== 1) throw new Error("the contracts were built with several compilers");
  return { compiler, contracts };
}

export function loadBuilds(): ContractBuilds {
  if (!existsSync(FILE)) throw new Error("the contracts were not built yet, run contracts-build first");
  return JSON.parse(readFileSync(FILE, "utf8")) as ContractBuilds;
}

/** The data of the transaction that creates the contract. */
export function creationCode({ abi, bytecode }: ContractBuild, args: readonly unknown[]): Hex {
  return encodeDeployData({ abi, bytecode, args: [...args] });
}

/** The code that has to be on chain when the contract was created with these immutable values. */
export function expectedCode({ runtimeCode, immutables, source }: ContractBuild, values: Record<string, Address | bigint>): Hex {
  const missing = Object.keys(immutables).filter((name) => values[name] === undefined);
  const unknown = Object.keys(values).filter((name) => immutables[name] === undefined);
  if (missing.length + unknown.length > 0) {
    throw new Error(`${source} has other immutable values than expected: ${[...missing, ...unknown].join(", ")}`);
  }
  let code = runtimeCode.slice(2);
  for (const [name, value] of Object.entries(values)) {
    const word = padHex(typeof value === "bigint" ? toHex(value) : value, { size: 32 }).slice(2).toLowerCase();
    for (const start of immutables[name] ?? []) {
      code = code.slice(0, 2 * start) + word + code.slice(2 * (start + 32));
    }
  }
  return `0x${code}`;
}
