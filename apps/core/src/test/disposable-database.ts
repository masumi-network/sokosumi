import { createRequire } from "node:module";

/** pg's own resolver: the host and database a `Pool` with this connection string would open. */
const ConnectionParameters = createRequire(import.meta.url)(
  "pg/lib/connection-parameters",
) as new (config: {
  connectionString?: string;
}) => { host?: string; database?: string };

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

/**
 * Refuses a database a benchmark must not seed: one that is not local, or not
 * named as disposable (`*_bench`). Reads the connection the way pg does, so a
 * `?host=` override or a `PGHOST` fallback cannot point the writes elsewhere.
 * Opens no connection.
 */
export function assertDisposableBenchDatabase(
  connectionString: string | undefined,
): void {
  if (!connectionString)
    throw new Error("Seeding refused: DATABASE_URL is not set.");
  const { host = "", database = "" } = new ConnectionParameters({
    connectionString,
  });
  // A path is a Unix socket on this machine.
  if (!LOCAL_HOSTS.has(host) && !host.startsWith("/"))
    throw new Error(`Seeding refused: ${host} is not a local database.`);
  if (!database.endsWith("_bench"))
    throw new Error(
      `Seeding refused: ${database} is not a disposable benchmark database (name it *_bench).`,
    );
}
