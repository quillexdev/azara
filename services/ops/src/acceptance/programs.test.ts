import { expect, it } from "vitest";
import { runProgram } from "./programs.ts";

const { signal } = new AbortController();
const run = (script: string, change: Partial<Parameters<typeof runProgram>[2]> = {}) =>
  runProgram(process.execPath, ["-e", script], { signal, limitMs: 20_000, ...change });

it("returns what a program wrote and how it ended", async () => {
  const script = 'process.stdin.on("data", (part) => process.stdout.write(part)).on("end", () => { console.error("too long"); process.exitCode = 3; })';
  const input = new Uint8Array(300_000).fill(7);
  const { exitCode, output, complaint } = await run(script, { input });
  expect({ exitCode, complaint }).toEqual({ exitCode: 3, complaint: "too long\n" });
  expect(output.equals(input)).toBe(true);
});

it("doesn't mind a program that ends before it has read everything", async () => {
  expect(await run("process.exit(5)", { input: new Uint8Array(10_000_000) })).toMatchObject({ exitCode: 5 });
});

it("stops a program that takes too long, or that nobody wants any more", async () => {
  const forever = "setInterval(() => {}, 1_000)";
  await expect(run(forever, { limitMs: 300 })).rejects.toThrow("was stopped, at the latest after 0.3 seconds");
  await expect(run(forever, { signal: AbortSignal.timeout(300) })).rejects.toThrow();
  await expect(runProgram("no-such-program", [], { signal, limitMs: 1_000 })).rejects.toThrow("ENOENT");
});
