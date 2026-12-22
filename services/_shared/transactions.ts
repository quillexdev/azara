import type { OutboxEvent } from "@azara/chain/tx";
import type { Service } from "./service.ts";

/** Writes down what happens to the transactions of a service. */
export function noteTransactions({ log, alert }: Pick<Service<unknown>, "log" | "alert">): (event: OutboxEvent) => void {
  return (event) => {
    log.info(event, `transaction ${event.type}`);
    // One alarm for all of them, because everything after the first one waits as well.
    if (event.type === "late") alert("TASK_FAILING", "a transaction has been waiting to be mined for minutes", { ...event });
    if (event.type === "held") {
      alert("FEE_TOO_HIGH", "transactions wait, because one could cost more than MAX_TX_FEE_WEI", { purpose: event.purpose, reason: event.error });
    }
  };
}
