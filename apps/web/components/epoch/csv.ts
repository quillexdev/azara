// Turns the result of an epoch, as the API streams it, into a table for a spreadsheet. See
// `writeResult` in packages/protocol for the lines that come in.
import { formatAmount } from "@azara/protocol";

/** Neither a symbol nor a name, because strangers choose those, and a spreadsheet could run them as a formula. */
const HEADER = "address,amount,amount_in_smallest_unit,weight\r\n";

/** Fails when the result stops before its end, so that nobody takes a part of the payouts for all of them. */
export function toCsv(decimals: number): TransformStream<string, string> {
  let rest = "";
  let rows = 0;
  let isComplete = false;

  const convert = (line: string): string => {
    const [kind, ...values] = line.split(",");
    if (kind === "end") isComplete = values[0] === String(rows);
    const [account, weight, amount] = values;
    if (kind !== "a" || account === undefined || weight === undefined || amount === undefined) return "";
    rows += 1;
    return `${account},${formatAmount(BigInt(amount), decimals)},${amount},${weight}\r\n`;
  };

  return new TransformStream({
    start(controller) {
      controller.enqueue(HEADER);
    },
    transform(chunk, controller) {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop() ?? "";
      const text = lines.map(convert).join("");
      if (text !== "") controller.enqueue(text);
    },
    flush() {
      if (!isComplete) throw new Error("the result ended too early");
    },
  });
}
