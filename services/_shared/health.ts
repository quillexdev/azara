import { createServer } from "node:http";

export type Health = {
  /** Records whether something this service needs works. It is ready once everything does. */
  set(name: string, ok: boolean): void;
  close(): Promise<void>;
};

/** Serves /healthz and /readyz. `needs` names everything that has to work first. */
export async function startHealthServer(port: number, needs: readonly string[]): Promise<Health> {
  const states = new Map(needs.map((name) => [name, false]));
  const server = createServer((request, response) => {
    const path = request.url?.split("?")[0];
    const isReady = [...states.values()].every(Boolean);
    const status = path === "/healthz" ? 200 : path === "/readyz" ? (isReady ? 200 : 503) : 404;
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(path === "/readyz" ? Object.fromEntries(states) : { ok: status === 200 }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    // Railway's private network uses IPv6. This address takes both.
    server.listen(port, "::", resolve);
  });
  return {
    set: (name, ok) => void states.set(name, ok),
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}
