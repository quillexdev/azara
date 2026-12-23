// Alarms from docs/14 section 1. They always reach the log and the heartbeat, and a
// webhook when there is one.
import { censor, censorDeep } from "./log.ts";
import type { Logger } from "./log.ts";

const SEVERITY = {
  ATTESTER_REJECTED: "critical",
  UNEXPECTED_PROPOSAL: "critical",
  UNEXPECTED_ATTESTATION: "critical",
  DRIFT: "critical",
  RECOMPUTE_MISMATCH: "critical",
  ENGINE_HASH: "critical",
  EPOCH_HELD: "high",
  LOW_GAS: "high",
  LOW_SPACE: "high",
  INDEXER_LAG: "high",
  TASK_FAILING: "high",
  NO_VERDICT: "high",
  FEE_TOO_HIGH: "high",
  LAUNCH_STOPPED: "high",
  BACKUP_FAILED: "medium",
} as const;

export type AlertCode = keyof typeof SEVERITY;
export type Alert = { code: AlertCode; message: string; at: string };

const REPEAT_AFTER_MS = 6 * 3_600_000;
const KEPT = 20;

export class Alerts {
  /** Newest first. */
  readonly recent: Alert[] = [];
  readonly #lastSent = new Map<string, number>();
  readonly #log: Logger;
  readonly #webhook: string | null;
  readonly #origin: string;

  constructor(options: { log: Logger; webhook: string | null; origin: string }) {
    this.#log = options.log;
    this.#webhook = options.webhook;
    this.#origin = options.origin;
  }

  /** The same alarm about the same thing is raised again only after six hours. Its texts go to other places than the log, too. */
  raise(code: AlertCode, text: string, context: Record<string, unknown> = {}): void {
    const message = censor(text);
    const key = `${code} ${message}`;
    const now = Date.now();
    if (now - (this.#lastSent.get(key) ?? 0) < REPEAT_AFTER_MS) return;
    this.#lastSent.set(key, now);
    this.recent.unshift({ code, message, at: new Date(now).toISOString() });
    if (this.recent.length > KEPT) {
      // Strangers can cause some of them as often as they like. That must not push out any other kind.
      const counts = new Map<AlertCode, number>();
      for (const alert of this.recent) counts.set(alert.code, (counts.get(alert.code) ?? 0) + 1);
      const most = Math.max(...counts.values());
      this.recent.splice(this.recent.findLastIndex((alert) => counts.get(alert.code) === most), 1);
    }
    this.#log.error({ alert: code, severity: SEVERITY[code], ...(censorDeep(context) as Record<string, unknown>) }, message);
    if (this.#webhook !== null) void this.#send(this.#webhook, code, message);
  }

  async #send(url: string, code: AlertCode, message: string): Promise<void> {
    // `content` is what Discord shows, `text` is what Slack and most others show.
    const text = `[${this.#origin}] ${SEVERITY[code]}: ${code}. ${message}`;
    try {
      const response = await fetch(url, {
        body: JSON.stringify({ content: text, text }),
        headers: { "content-type": "application/json" },
        method: "POST",
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`the webhook answered with status ${response.status}`);
    } catch (error) {
      this.#log.warn({ err: error, alert: code }, "the alarm did not reach the webhook");
    }
  }
}
