// Many problems pass by themselves, for example when an RPC left something out for a
// moment. An alarm is only raised about one that lasts.
import type { AlertCode } from "./alerts.ts";
import type { Service } from "./service.ts";

export type Watch = {
  /** Call this every time `subject` fails. `message` becomes the alarm. */
  failed(subject: string, message: string, context?: Record<string, unknown>): void;
  worked(subject: string): void;
};

export function createWatch(alert: Service<unknown>["alert"], code: AlertCode, lastsMs = 5 * 60_000): Watch {
  const since = new Map<string, number>();
  return {
    failed(subject, message, context = {}) {
      const first = since.get(subject) ?? Date.now();
      since.set(subject, first);
      if (Date.now() - first >= lastsMs) alert(code, message, { subject, ...context });
    },
    worked(subject) {
      since.delete(subject);
    },
  };
}
