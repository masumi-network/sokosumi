import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "pg";
import { rehearsalDestination } from "../network-rehearsal/destination.js";
import { repositoryRoot } from "./check-baseline-source.js";
import { replayHistoricalMigrations } from "./historical-replay.js";
import { archiveSource } from "./regenerate-baselines.js";

// Fills an empty local database with the migrations from before the Network
// move, as the rehearsal suites need: tsx <this file> <database URL>
const [input] = process.argv.slice(2);
const port = (input && new URL(input).port) || "5432";
const { url } = rehearsalDestination(input, [
  `localhost:${port}`,
  `127.0.0.1:${port}`,
]);
const { commit } = JSON.parse(
  await readFile(
    join(repositoryRoot, "packages/database/network-migrations/source.json"),
    "utf8",
  ),
);
// Inside the package, so the staged Prisma config resolves its imports.
const work = await mkdtemp(join(repositoryRoot, "packages/database/.legacy-"));
const db = new Client(url.href);
try {
  await db.connect();
  const { prisma, historical } = await archiveSource(
    repositoryRoot,
    commit,
    work,
  );
  const count = await replayHistoricalMigrations(
    db,
    url,
    join(prisma, "migrations"),
    historical,
    join(work, "stage"),
  );
  console.info(`Applied ${count} migrations.`);
} finally {
  await db.end();
  await rm(work, { recursive: true, force: true });
}
