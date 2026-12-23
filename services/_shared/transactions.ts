import type { OutboxEvent } from "@azara/chain/tx";
import type { Service } from "./service.ts";

/** Writes down what happens to the transactions of a service. */
export function noteTransactions({ log, alert }: Pick<Service<unknown>, "log" | "alert">): (event: OutboxEvent) => void {
  return (event) => {
    const { type, purpose } = event;
    const about = "hash" in event ? { purpose, txHash: event.hash } : { purpose, error: event.error };
    // One alarm for all of them, because everything after the first one waits as well.
    if (event.type === "late") {
      log.info({ ...about, refusal: event.refusal }, "transaction late");
      const reason = event.refusal === null ? "" : `. The RPC says: ${event.refusal}`;
      alert("TASK_FAILING", `a transaction has been waiting to be mined for minutes${reason}`, about, "a late transaction");
      return;
    }
    log.info(about, `transaction ${type}`);
    if (event.type === "held") {
      alert("FEE_TOO_HIGH", "transactions wait, because one could cost more than MAX_TX_FEE_WEI", { purpose: event.purpose, reason: event.error });
    }
  };
}
