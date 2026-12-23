// Alarms from docs/14 section 1. They always reach the log and the heartbeat, and a
// webhook when there is one.
import { censor, censorDeep } from "./log.ts";
import type { Logger } from "./log.ts";

const SEVERITY = {
  ATTESTER_REJECTED: "critical",
  UNEXPECTED_PROPOSAL: "critical",
  UNEXPECTED_ATTESTATION: "critical",
  UNEXPECTED_CANCELLATION: "critical",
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
export type Alert = { code: AlertCode; message: string; at: string; about?: string };
/**
 * `about` says what an alarm is about when its text doesn't do that with the same words every time, for
 * example because it names an amount. Without it, every other text counts as another alarm.
 */
export type Raise = (code: AlertCode, message: string, context?: Record<string, unknown>, about?: string) => void;

const HOUR_MS = 3_600_000;
const REPEAT_AFTER_MS = 6 * HOUR_MS;
const KEPT = 20;
/** The pauses between the first attempts to reach the webhook. Discord, for one, refuses many messages at once. Later ones come every hour. */
const TRY_AGAIN_AFTER_MS = [5_000, 30_000, 2 * 60_000, 10 * 60_000];
/** Discord takes no longer texts, and the heartbeat carries all of them. */
const LONGEST_TEXT = 2_000;

export class Alerts {
  /** Newest first, and each one only once. */
  readonly recent: Alert[] = [];
  readonly #lastSent = new Map<string, number>();
  /** What the webhook hasn't taken yet. */
  readonly #onTheWay = new Set<string>();
  readonly #log: Logger;
  readonly #webhook: string | null;
  readonly #origin: string;

  constructor(options: { log: Logger; webhook: string | null; origin: string }) {
    this.#log = options.log;
    this.#webhook = options.webhook;
    this.#origin = options.origin;
  }

  /** Keeps what the process before this one has raised, so that a restart hides nothing. */
  restore(former: readonly { code: string; message: string; at: string; about?: string }[]): void {
    this.recent.push(...former.filter((alert): alert is Alert => Object.hasOwn(SEVERITY, alert.code)));
  }

  /** The same alarm about the same thing is raised again only after six hours. Its texts go to other places than the log, too. */
  raise(code: AlertCode, text: string, context: Record<string, unknown> = {}, about?: string): void {
    const now = Date.now();
    const message = censor(text).slice(0, LONGEST_TEXT);
    const alert: Alert = { code, message, at: new Date(now).toISOString(), ...(about === undefined ? {} : { about }) };
    const key = keyOf(alert);
    if (now - (this.#lastSent.get(key) ?? 0) < REPEAT_AFTER_MS) return;
    this.#lastSent.set(key, now);
    const before = this.recent.findIndex((other) => keyOf(other) === key);
    if (before !== -1) this.recent.splice(before, 1);
    this.recent.unshift(alert);
    if (this.recent.length > KEPT) {
      // Strangers can cause some of them as often as they like. That must not push out any other kind.
      const counts = new Map<AlertCode, number>();
      for (const other of this.recent) counts.set(other.code, (counts.get(other.code) ?? 0) + 1);
      const most = Math.max(...counts.values());
      this.recent.splice(this.recent.findLastIndex((other) => counts.get(other.code) === most), 1);
    }
    this.#log.error({ alert: code, severity: SEVERITY[code], ...(censorDeep(context) as Record<string, unknown>) }, message);
    if (this.#webhook !== null) void this.#deliver(this.#webhook, alert);
  }

  /** Tries until the webhook has taken it, because many alarms are raised only once. Gives up when newer ones have taken its place. */
  async #deliver(url: string, alert: Alert): Promise<void> {
    const { code, message, at } = alert;
    const key = keyOf(alert);
    if (this.#onTheWay.has(key)) return;
    this.#onTheWay.add(key);
    for (let attempt = 0; this.recent.some((other) => keyOf(other) === key); attempt += 1) {
      try {
        const since = attempt === 0 ? "" : ` (since ${at})`;
        await send(url, `[${this.#origin}] ${SEVERITY[code]}: ${code}${since}. ${message}`.slice(0, LONGEST_TEXT));
        this.#onTheWay.delete(key);
        return;
      } catch (error) {
        this.#log.warn({ err: error, alert: code }, "the alarm did not reach the webhook");
      }
      const pauseMs = TRY_AGAIN_AFTER_MS[attempt] ?? HOUR_MS;
      await new Promise((resolve) => setTimeout(resolve, pauseMs).unref());
    }
    // Nobody has read it, so the next one about the same thing doesn't wait for hours.
    this.#onTheWay.delete(key);
    this.#lastSent.delete(key);
  }
}

/** Tells one alarm from every other. */
const keyOf = ({ code, message, about = message }: Alert) => `${code} ${about}`;

async function send(url: string, text: string): Promise<void> {
  const response = await fetch(url, {
    body: JSON.stringify({ content: text, text }), // the first one is what Discord shows, the second one what Slack and most others show
    headers: { "content-type": "application/json" },
    method: "POST",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`the webhook answered with status ${response.status}`);
}
