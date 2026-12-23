// What was proved while the release was built. No service can repeat that, so the repository says
// it in reports/run-1/gate.json, and every number links to its evidence.
//
// The file names the commit that it speaks for, so it can only be written after that commit
// exists. That is why it is read from the main branch and is not part of the image.
import { z } from "zod";

const REPOSITORY = "https://github.com/quillexdev/azara";
const SOURCE = "https://raw.githubusercontent.com/quillexdev/azara/main/reports/run-1/gate.json";
const LARGEST = 100_000;
const TIMEOUT_MS = 15_000;

const count = z.number().int().nonnegative();
const percent = z.number().min(0).max(100);
const evidence = z.url().refine((url) => url.startsWith(`${REPOSITORY}/`), "must be a page of the repository");

/** The format of the file. services/ops/README.md describes every field. */
export const evidenceSchema = z.strictObject({
  tag: z.string().regex(/^run-\d+-rc\d+$/, "must be a release tag such as run-1-rc1"),
  commit: z.string().regex(/^[0-9a-f]{40}$/, "must be the full hash of the release commit"),
  rehearsal: z.strictObject({
    /** Every run of `acceptance all` with this commit, oldest first. */
    runs: z.array(z.strictObject({ finishedAt: z.iso.datetime(), passed: z.boolean(), evidence })).min(1),
  }),
  contracts: z.strictObject({
    slither: z.strictObject({ high: count, medium: count }),
    coverage: z.strictObject({ lines: percent, statements: percent, branches: percent, functions: percent }),
    mutations: z.strictObject({ planted: count, caught: count }),
    evidence,
  }),
  review: z.strictObject({ round: count, newFindings: count, evidence }),
  restore: z.strictObject({ passed: z.boolean(), evidence }),
});

export type Evidence = z.infer<typeof evidenceSchema>;

export async function readEvidence(signal: AbortSignal): Promise<unknown> {
  const response = await fetch(SOURCE, { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) });
  if (response.status === 404) throw new Error("reports/run-1/gate.json is not in the repository yet");
  if (!response.ok) throw new Error(`the repository answered with ${response.status}`);
  const text = await response.text();
  if (text.length > LARGEST) throw new Error("reports/run-1/gate.json is far too long");
  return JSON.parse(text) as unknown;
}

/** Fails for anything that is missing, unknown, or about another version. */
export function parseEvidence(file: unknown, commit: string): Evidence {
  const parsed = evidenceSchema.safeParse(file);
  if (!parsed.success) {
    const [first] = parsed.error.issues;
    throw new Error(`reports/run-1/gate.json, ${first?.path.join(".") || "the whole file"}: ${first?.message ?? "not valid"}`);
  }
  if (parsed.data.commit !== commit) throw new Error(`reports/run-1/gate.json is about ${parsed.data.commit.slice(0, 7)}, not about this version`);
  return parsed.data;
}
