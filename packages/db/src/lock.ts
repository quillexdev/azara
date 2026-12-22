import pg from "pg";

export type LockOptions = {
  /** Ends the wait, or the work, early. */
  signal?: AbortSignal;
  /** Called while another process still holds the lock. */
  onWaiting?: () => void;
};

const PULSE_MS = 10_000;

/**
 * Holds a Postgres advisory lock on a connection of its own while `run` works. The
 * signal given to `run` fires when that connection breaks, because from then on
 * another process may hold the lock.
 */
export async function holdLock<T>(
  connection: pg.ClientConfig,
  name: string,
  run: (signal: AbortSignal) => Promise<T>,
  { signal, onWaiting }: LockOptions = {},
): Promise<T> {
  signal?.throwIfAborted();
  const client = new pg.Client(connection);
  const lost = new AbortController();
  const lose = (reason: Error) => {
    if (!lost.signal.aborted) lost.abort(reason);
  };
  client.on("error", lose);
  client.on("end", () => {
    lose(new Error(`the connection holding the lock "${name}" ended`));
  });
  // Ending the connection is the only way to stop waiting for a lock.
  const stopWaiting = () => void client.end().catch(lose);

  await client.connect();
  let pulse: NodeJS.Timeout | undefined;
  try {
    const attempt = await client.query<{ held: boolean }>(
      "select pg_try_advisory_lock(hashtextextended($1, 0)) as held",
      [name],
    );
    if (attempt.rows[0]?.held !== true) {
      signal?.addEventListener("abort", stopWaiting, { once: true });
      onWaiting?.();
      signal?.throwIfAborted();
      await client.query("select pg_advisory_lock(hashtextextended($1, 0))", [name]);
      signal?.removeEventListener("abort", stopWaiting);
    }
    signal?.throwIfAborted();
    pulse = setInterval(() => void client.query("select 1").catch(lose), PULSE_MS);
    return await run(signal === undefined ? lost.signal : AbortSignal.any([signal, lost.signal]));
  } finally {
    clearInterval(pulse);
    signal?.removeEventListener("abort", stopWaiting);
    await client.end().catch(() => undefined); // it may already have ended
  }
}
