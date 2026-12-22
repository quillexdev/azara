// What the steps can't do on their own. The tests put something simpler in its place.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type * as Browser from "./browser.ts";
import { readEvidence } from "./evidence.ts";

const MAIN = fileURLToPath(new URL("../main.ts", import.meta.url));

export type Tools = {
  /** Runs a command of `ops` in a process of its own, and answers whether it succeeded. */
  run: (words: readonly string[], signal: AbortSignal) => Promise<boolean>;
  readEvidence: typeof readEvidence;
  claimOnSite: typeof Browser.claimOnSite;
  recomputeOnSite: typeof Browser.recomputeOnSite;
};

/** The command stops when `signal` fires, and also when this process dies, because it loses the channel between them. */
async function run(words: readonly string[], signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted();
  const child = spawn(process.execPath, [MAIN, ...words], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
  const stop = () => void child.kill("SIGTERM");
  signal.addEventListener("abort", stop, { once: true });
  try {
    const code = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", resolve);
    });
    signal.throwIfAborted();
    return code === 0;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export const TOOLS: Tools = {
  run,
  readEvidence,
  // A whole browser is only loaded for the few minutes that need it.
  claimOnSite: async (...args) => (await import("./browser.ts")).claimOnSite(...args),
  recomputeOnSite: async (...args) => (await import("./browser.ts")).recomputeOnSite(...args),
};
