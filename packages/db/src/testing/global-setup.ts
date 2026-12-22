import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { TestProject } from "vitest/node";
import { startPostgres } from "./index.ts";

declare module "vitest" {
  export interface ProvidedContext {
    postgresPort: number;
  }
}

/** Compiles the contracts and starts Postgres before the first live test. */
export default async function setup(project: TestProject): Promise<() => void> {
  const contracts = fileURLToPath(new URL("../../../../contracts/", import.meta.url));
  execFileSync("forge", ["build", "--skip", "test"], { cwd: contracts, stdio: "inherit" });
  const { port, stop } = await startPostgres();
  project.provide("postgresPort", port);
  return stop;
}
