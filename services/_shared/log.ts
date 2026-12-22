import { pino, stdSerializers } from "pino";
import type { Logger } from "pino";

export type { Logger } from "pino";

/** Hides what a URL may carry besides its host: a password, or an API key in the path. */
export function censor(text: string): string {
  return text
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@"']+@/gi, "$1…@")
    .replace(/\b(https?:\/\/[^\s/"'?#]+)[/?#][^\s"']*/gi, "$1/…");
}

function censorDeep(value: unknown): unknown {
  if (typeof value === "string") return censor(value);
  if (Array.isArray(value)) return value.map(censorDeep);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, censorDeep(item)]));
  }
  return value;
}

export function createLogger(service: string, env: string, version: string): Logger {
  return pino({
    level: "info",
    base: { service, env, version },
    timestamp: () => `,"time":"${new Date().toISOString()}"`,
    formatters: { level: (label) => ({ level: label }) },
    redact: { paths: ["*.authorization", "*.cookie", "*.privateKey", "headers.authorization", "headers.cookie"], censor: "…" },
    serializers: {
      // Errors from viem and pg quote the address they were talking to.
      err: (error: Error) => {
        const { type, message, stack } = stdSerializers.err(error);
        return censorDeep({ type, message, stack, code: (error as { code?: unknown }).code });
      },
    },
  });
}
