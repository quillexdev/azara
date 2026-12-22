// Runs while the image is built, so it needs neither variables nor a database.
import { createLogger } from "@azara/shared";
import { keccak256 } from "viem";
import type { Command } from "../command.ts";
import { buildContracts } from "../contracts/build.ts";

const contractsBuild: Command = () => {
  const { compiler, contracts } = buildContracts();
  const hashes = Object.fromEntries(Object.entries(contracts).map(([name, { bytecode }]) => [name, keccak256(bytecode)]));
  createLogger("ops", "none", "none").info({ compiler, creationCode: hashes }, "built the contracts");
  return Promise.resolve(true);
};

export default contractsBuild;
