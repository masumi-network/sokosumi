import { Client } from "pg";

/** Until a backend of this database waits for a lock another one holds. */
export async function untilABackendWaitsForALock(): Promise<void> {
  const observer = new Client({ connectionString: process.env.DATABASE_URL });
  await observer.connect();
  try {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const { rows } = await observer.query<{ waiting: boolean }>(
        "SELECT EXISTS (SELECT FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock') AS waiting",
      );
      if (rows[0]?.waiting) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("No backend waited for a lock");
  } finally {
    await observer.end();
  }
}
