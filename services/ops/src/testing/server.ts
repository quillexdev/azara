// Small servers for tests, on a port of their own.
import { createServer } from "node:http";
import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

/** An object leaves as JSON, bytes as they are. */
export type Answer = { status?: number; body: unknown };
export type TestServer = { url: string; stop: () => void };

/** Whoever asks while `answer` throws a `Gone` hears nothing. Any other error becomes a 500 with its text. */
export class Gone extends Error {}

export async function startServer(answer: (request: IncomingMessage, body: string) => Answer | Promise<Answer>): Promise<TestServer> {
  const server = createServer((request, response) => {
    readBody(request).then((body) => answer(request, body)).then(({ status = 200, body }) => {
      if (body instanceof Uint8Array) response.writeHead(status, { "content-type": "application/octet-stream" }).end(body);
      else if (typeof body === "string") response.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(body);
      else response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    }).catch((error: unknown) => {
      if (error instanceof Gone) response.destroy();
      else response.writeHead(500).end(String(error));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

async function readBody(request: IncomingMessage): Promise<string> {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  return Buffer.concat(parts).toString("utf8");
}

type Question = { id: number; method: string; params: unknown[] };
type Reply = { id: number; result?: unknown };

/** An RPC in front of a test chain. `change` gets every result and may answer something else, as a bad RPC does. */
export async function startRpc(chainUrl: string, change: (method: string, result: unknown) => unknown = (_, result) => result): Promise<TestServer> {
  return await startServer(async (_, body) => {
    const response = await fetch(chainUrl, { method: "POST", headers: { "content-type": "application/json" }, body });
    const [questions, replies] = [JSON.parse(body) as Question | Question[], await response.json() as Reply | Reply[]];
    const methods = new Map([questions].flat().map(({ id, method }) => [id, method]));
    const changed = [replies].flat().map((reply) => ("result" in reply ? { ...reply, result: change(methods.get(reply.id) ?? "", reply.result) } : reply));
    return { body: Array.isArray(replies) ? changed : changed[0] };
  });
}
