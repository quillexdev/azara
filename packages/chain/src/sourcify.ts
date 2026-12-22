// Sourcify, an open registry of verified source code. It serves both networks, hands what
// it has verified on to Blockscout, and also answers servers that an explorer turns away
// with a check for browsers.
import { setTimeout as sleep } from "node:timers/promises";
import type { Address } from "@azara/protocol";
import { z } from "zod";
import type { SourceSubmission } from "./explorer.ts";

const API = "https://sourcify.dev/server";
const TIMEOUT_MS = 30_000;
const ASK_EVERY_MS = 3_000;
const DONE_WITHIN_MS = 3 * 60_000;

const contractSchema = z.object({ match: z.string().nullable() });
const ticketSchema = z.object({ verificationId: z.string() });
const problemSchema = z.object({ customCode: z.string(), message: z.string() });
const jobSchema = z.object({
  isJobCompleted: z.boolean(),
  contract: contractSchema.optional(),
  error: problemSchema.optional(),
});

export class Sourcify {
  readonly #chainId: number;
  readonly #api: string;

  constructor(chainId: number, api = API) {
    this.#chainId = chainId;
    this.#api = api;
  }

  async #request(path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
    const response = await fetch(`${this.#api}${path}`, {
      headers: { "content-type": "application/json", "user-agent": "source-verifier/1.0" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    });
    const json: unknown = await response.json().catch(() => null);
    return { status: response.status, json };
  }

  async isVerified(address: Address): Promise<boolean> {
    const { status, json } = await this.#request(`/v2/contract/${this.#chainId}/${address}`);
    if (status === 404) return false;
    if (status !== 200) throw new Error(`Sourcify answered with status ${status}`);
    return contractSchema.parse(json).match !== null;
  }

  /** Hands in the source and waits for the result. Throws when the code on chain differs. */
  async verify({ address, contractName, compilerVersion, standardJson }: Omit<SourceSubmission, "constructorArgs">): Promise<void> {
    const { status, json } = await this.#request(`/v2/verify/${this.#chainId}/${address}`, {
      stdJsonInput: JSON.parse(standardJson) as unknown,
      compilerVersion: compilerVersion.replace(/^v/, ""),
      contractIdentifier: contractName,
    });
    if (status !== 202) {
      const problem = problemSchema.safeParse(json);
      if (problem.data?.customCode === "already_verified") return;
      throw new Error(`Sourcify refused the source: ${problem.data?.message ?? `status ${status}`}`);
    }
    const { verificationId } = ticketSchema.parse(json);
    const deadline = Date.now() + DONE_WITHIN_MS;
    for (;;) {
      await sleep(ASK_EVERY_MS);
      const job = jobSchema.parse((await this.#request(`/v2/verify/${verificationId}`)).json);
      if (typeof job.contract?.match === "string") return;
      if (job.isJobCompleted) throw new Error(`Sourcify could not verify the source: ${job.error?.message ?? "no reason given"}`);
      if (Date.now() > deadline) throw new Error("Sourcify is still working on the source");
    }
  }
}
