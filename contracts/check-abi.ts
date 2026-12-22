// Compares the interfaces every service and the website use with the compiled
// contracts. Run it after `forge build`:  node check-abi.ts [<folder with the compiled contracts>]
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { distributorAbi, factoryAbi, splitterAbi } from "@azara/protocol/abi";

type Parameter = { type: string; name?: string; indexed?: boolean; components?: readonly Parameter[] };
type Item = {
  type: string;
  name?: string;
  stateMutability?: string;
  inputs?: readonly Parameter[];
  outputs?: readonly Parameter[];
};

function describe(parameters: readonly Parameter[] = []): string {
  return parameters
    .map((item) => {
      const type = item.components ? `(${describe(item.components)})${item.type.slice("tuple".length)}` : item.type;
      return `${type}${item.indexed === true ? " indexed" : ""} ${item.name ?? ""}`.trim();
    })
    .join(", ");
}

function signatures(abi: readonly Item[]): Set<string> {
  const parts = abi
    .filter((item) => item.type !== "constructor")
    .map((item) =>
      [
        `${item.type} ${item.name ?? ""}(${describe(item.inputs)})`,
        item.type === "function" ? `${item.stateMutability ?? ""} returns (${describe(item.outputs)})` : "",
      ].join(" ").trim(),
    );
  return new Set(parts);
}

const folder = path.resolve(process.argv[2] ?? fileURLToPath(new URL("out", import.meta.url)));
let differences = 0;
for (const [name, abi] of Object.entries({
  AzaraDistributor: distributorAbi,
  AzaraFactory: factoryAbi,
  RevenueSplitter: splitterAbi,
})) {
  const artifact = JSON.parse(readFileSync(path.join(folder, `${name}.sol`, `${name}.json`), "utf8")) as { abi: Item[] };
  const ours = signatures(abi);
  const compiled = signatures(artifact.abi);
  for (const signature of ours) if (!compiled.has(signature)) console.log(`${name}: only in abi.ts:       ${signature}`);
  for (const signature of compiled) if (!ours.has(signature)) console.log(`${name}: only in the contract: ${signature}`);
  differences += ours.symmetricDifference(compiled).size;
  console.log(`${name}: ${compiled.size} functions, events and errors compared`);
}
console.log(JSON.stringify({ differences }));
process.exitCode = differences === 0 ? 0 : 1;
