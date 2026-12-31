// What RPC servers really answer, seen through the client that reads it. A made-up error would not
// do, because viem adds the request and words of its own to every message.
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createPublicClient, http } from "viem";
import type { PublicClient } from "viem";
import { afterEach, expect, it } from "vitest";
import { hasTooManyAddresses, isFaultOfContract, isFeeTooLow, isRefusal, isTooBusy, isTooLong } from "./rpc-errors.ts";

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

/** A client whose RPC gives this answer to everything, asked only once. */
async function answering(status: number, body: string): Promise<PublicClient> {
  const type = body.startsWith("{") ? "application/json" : "text/html";
  const server = createServer((_, response) => void response.writeHead(status, { "content-type": type }).end(body));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return createPublicClient({ transport: http(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, { retryCount: 0 }) });
}

const KINDS = { busy: isTooBusy, refusal: isRefusal, long: isTooLong, addresses: hasTooManyAddresses, contract: isFaultOfContract, fee: isFeeTooLow };
const kindsOf = (error: unknown) => Object.entries(KINDS).filter(([, test]) => test(error)).map(([kind]) => kind);
const failure = (code: number, message: string) => JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code, message } });
const [ALICE, BOB] = [`0x${"a1".repeat(20)}`, `0x${"b0".repeat(20)}`] as const;

it.each<[number, string, string[]]>([
  [200, failure(-32_000, "query exceeds max block range 2000"), ["refusal"]],
  [200, failure(-32_602, "exceed maximum block range: 50000"), ["refusal"]],
  [200, failure(-32_005, "logs matched by query exceeds limit of 10000"), ["refusal"]],
  [200, failure(-32_701, "Please, specify an address in your request or, a maximum of 10 addresses is allowed."), ["refusal", "addresses"]],
  [200, failure(-32_000, "1001 address and topic selectors specified in query, but only 1000 are allowed"), ["refusal", "addresses"]],
  [200, failure(-32_603, "internal error"), ["refusal"]],
  [500, failure(-32_603, "Internal error"), ["refusal"]],
  [429, failure(-32_005, "Too Many Requests"), ["busy"]],
  [429, failure(429, "your address has exceeded its share"), ["busy"]],
  [429, "Too Many Requests", ["busy"]],
  [502, "<html>Bad Gateway</html>", []],
  [200, "x".repeat(11_000_000), ["long"]],
  [200, failure(3, "execution reverted"), ["refusal", "contract"]],
  [200, failure(-32_000, "out of gas"), ["refusal", "contract"]],
  [200, failure(-32_000, `nonce too low: address ${ALICE}, tx: 5 state: 6`), ["refusal"]],
  [200, failure(-32_000, `max fee per gas less than block base fee: address ${ALICE}, maxFeePerGas: 1, baseFee: 2`), ["refusal", "fee"]],
])("knows what is meant by status %i with %.200s", async (status, body, kinds) => {
  const client = await answering(status, body);
  const errorOf = (answer: Promise<unknown>) => answer.then(() => "no error", (error: unknown) => error);
  const logs = client.request({ method: "eth_getLogs", params: [{ address: [ALICE, BOB], fromBlock: "0x1", toBlock: "0x2" }] });
  expect(kindsOf(await errorOf(logs))).toEqual(kinds);
  expect(kindsOf(await errorOf(client.call({ to: ALICE, data: "0x18160ddd" })))).toEqual(kinds);
  expect(kindsOf(await errorOf(client.sendRawTransaction({ serializedTransaction: "0x02" })))).toEqual(kinds);
});

it("takes nothing else for an answer of an RPC", () => {
  expect(kindsOf(new Error("execution reverted, too many addresses, rate limit"))).toEqual([]);
  expect(kindsOf(undefined)).toEqual([]);
});
