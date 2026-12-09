// Session-scoped lock must stay on one dedicated connection for the ENTIRE paid job.
// Acquiring it proves no conforming worker still owns the queue; only then can an
// interrupted "running" job be marked failed. Pending jobs are never failed at boot.
export const ARTWORK_WORKER_LOCK = 8826711;
type LockClient = {
    query: (sql: string, values?: number[]) => Promise<{ rows: { locked?: boolean }[] }>;
    on: (event: "error", listener: (err: Error) => void) => unknown;
    removeListener: (event: "error", listener: (err: Error) => void) => unknown;
    release: (destroy?: boolean) => void;
};
export async function withArtworkWorkerLock<T, C extends LockClient>(
  connect: () => Promise<C>,
  work: (client: C, signal: AbortSignal) => Promise<T>,
): Promise<T | undefined> {
  const client = await connect();
  const abort = new AbortController();
  let locked = false;
  let lost = false;
  const disconnected = (err: Error) => { lost = true; abort.abort(err); };
  client.on("error", disconnected);
  try {
    const result = await client.query("select pg_try_advisory_lock($1) as locked", [ARTWORK_WORKER_LOCK]);
    locked = result.rows[0]?.locked === true;
    if (!locked) return undefined;
    return await work(client, abort.signal);
  } finally {
    if (locked && !lost) {
      try { await client.query("select pg_advisory_unlock($1)", [ARTWORK_WORKER_LOCK]); }
      catch { lost = true; }
    }
    client.removeListener("error", disconnected);
    client.release(lost);
  }
}