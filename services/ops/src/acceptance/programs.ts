// Runs the programs that the image of ops brings along. An exit code is an answer like any other,
// so only a program that can't be started, or that takes too long, throws.
import { spawn } from "node:child_process";

export type Answer = { exitCode: number; output: Buffer; complaint: string };

export type ProgramOptions = {
  signal: AbortSignal;
  limitMs: number;
  input?: Uint8Array;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
};

export async function runProgram(file: string, args: readonly string[], options: ProgramOptions): Promise<Answer> {
  const { signal, limitMs, input = new Uint8Array(), cwd, env = process.env } = options;
  const child = spawn(file, args, { cwd, env, signal, timeout: limitMs, killSignal: "SIGKILL" });
  const [output, complaint]: [Buffer[], Buffer[]] = [[], []];
  child.stdout.on("data", (part: Buffer) => void output.push(part));
  child.stderr.on("data", (part: Buffer) => void complaint.push(part));
  child.stdin.on("error", () => undefined); // a program may end before it has read everything
  child.stdin.end(input);
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  if (exitCode === null) throw new Error(`${file} was stopped, at the latest after ${limitMs / 1_000} seconds`);
  return { exitCode, output: Buffer.concat(output), complaint: Buffer.concat(complaint).toString("utf8") };
}
