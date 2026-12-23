import { DrizzleQueryError } from "drizzle-orm";
import { pino, stdSerializers } from "pino";
import type { Logger } from "pino";
import { BaseError } from "viem";

export type { Logger } from "pino";

const LONGEST_REASON = 500;

/** Hides what a URL may carry besides its host: a password, or an API key in the path. */
export function censor(text: string): string {
  return text
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@"']+@/gi, "$1…@")
    .replace(/\b(https?:\/\/[^\s/"'?#]+)[/?#][^\s"']*/gi, "$1/…");
}

/** Does the same with every text in lists and plain objects. Anything else stays as it is. */
export function censorDeep(value: unknown): unknown {
  if (typeof value === "string") return censor(value);
  if (Array.isArray(value)) return value.map(censorDeep);
  if (isPlain(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, censorDeep(item)]));
  return value;
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && [Object.prototype, null].includes(Object.getPrototypeOf(value) as object | null);
}

/**
 * What went wrong, in words that may leave the service: errors of viem and pg quote the address they were
 * talking to. Those of viem and drizzle also repeat the whole request, which can have hundreds of thousands
 * of characters, and what the other side has answered comes after that or not at all.
 */
export function reasonOf(error: unknown): string {
  if (error instanceof BaseError) return censor([error.shortMessage, error.details].filter(Boolean).join(" ").replace(/\s+/g, " ")).slice(0, LONGEST_REASON);
  if (error instanceof DrizzleQueryError && error.cause !== undefined) return censor(`the database: ${error.cause.message}`).slice(0, LONGEST_REASON);
  return censor(error instanceof Error ? error.message : String(error));
}

export function createLogger(service: string, env: string, version: string): Logger {
  return pino({
    level: "info",
    base: { service, env, version },
    timestamp: () => `,"time":"${new Date().toISOString()}"`,
    formatters: { level: (label) => ({ level: label }), log: (fields) => censorDeep(fields) as Record<string, unknown> },
    redact: { paths: ["*.authorization", "*.cookie", "*.privateKey", "headers.authorization", "headers.cookie"], censor: "…" },
    serializers: {
      err: (error: Error) => {
        const { type, message, stack } = stdSerializers.err(error);
        return censorDeep({ type, message, stack, code: (error as { code?: unknown }).code });
      },
    },
  });
}
