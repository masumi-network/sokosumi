import { Client } from "pg";
import { afterAll, onTestFinished, vi } from "vitest";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { delegation, net } from "./delegation-job";

export const historicalDelegationJob = [
  `ALTER TABLE ${delegation} ADD COLUMN "jobId" text
   CONSTRAINT "soko_bot_delegation_jobId_fkey" REFERENCES ${net("mainnet", "Job")} (id)
   ON DELETE SET NULL ON UPDATE CASCADE`,
  `CREATE INDEX "soko_bot_delegation_jobId_idx" ON ${delegation} ("jobId")`,
];

// Some release comparisons require a physical column that the current reader never sees.
export async function useDelegationTestCopy(
  createCopy = (source: string) =>
    copyPostgresTestDatabase(source, "delegation_job_test"),
) {
  const source =
    process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
  if (
    process.env.RUN_DATABASE_INTEGRATION_TESTS !== "true" ||
    !source?.startsWith("postgres")
  )
    return;
  const copy = await createCopy(source);
  vi.stubEnv("DATABASE_URL", copy.url);
  vi.stubEnv("DATABASE_URL_UNPOOLED", copy.url);
  afterAll(() => copy.drop({ force: true }));
  return async function useHistoricalColumn() {
    const db = new Client({ connectionString: copy.url });
    await db.connect();
    try {
      await db.query(historicalDelegationJob.join(";"));
    } catch (error) {
      await db.end();
      throw error;
    }
    onTestFinished(async () => {
      try {
        await db.query(
          `ALTER TABLE ${delegation} DROP COLUMN "jobId" RESTRICT`,
        );
      } finally {
        await db.end();
      }
    });
  };
}
