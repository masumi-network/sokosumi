import { globSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { configDefaults, defineConfig } from "vitest/config";

import postgresScheduling from "./src/test/postgres-scheduling.json" with {
  type: "json",
};

/**
 * Every Core test runs in UTC, as CI's runner does: set here, before Vitest
 * starts a worker, so no test file sees another zone. `pg` sends a JavaScript
 * Date in the process's zone and a `timestamp` column drops the offset, so a
 * run in Europe/Berlin records other times than CI. `PGOPTIONS` gives each
 * `pg` session CI's server zone too, for SQL that reads the clock.
 */
process.env.TZ = "UTC";
process.env.PGOPTIONS ??= "-c TimeZone=UTC";

/**
 * Opt-in Postgres / DB files skip in the unit run. Keep them out of collect
 * so Vitest does not load them. `admin.integration.test.ts` is a mocked
 * router test and is always collected, by the isolated `integration` project.
 *
 * Vitest applies `exclude` before the filename filter, so a CLI filter only
 * sees files that survived exclude. A filter that names one of these files
 * (full path or a stem such as `seat-assignment-concurrency`) drops the
 * exclude; the filter then narrows the run. Directory filters do not.
 */
const optInPostgresFiles = [
  "src/services/admin-seo-alert-handled.postgres.test.ts",
  "src/services/admin-seo-alerts.postgres.test.ts",
  "src/services/project-seo.postgres.test.ts",
  "src/services/project-seo-page-changes.postgres.test.ts",
  "src/services/image-studio-recovery.postgres.test.ts",
  "src/helpers/calendar-erasure.postgres.test.ts",
  "src/helpers/calendar-feature-invalidation.postgres.test.ts",
  "src/helpers/project-activity.postgres.test.ts",
  "src/routes/v1/projects/get.postgres.test.ts",
  "src/services/soko-bot-integrations.service.postgres.test.ts",
  "src/services/source-import-github.postgres.test.ts",
  "src/services/file-search.postgres.test.ts",
  "src/services/file-suggestions.postgres.test.ts",
  "src/services/file-suggestion-backfill.postgres.test.ts",
  "src/services/file-metadata-labels.postgres.test.ts",
  "src/services/file-table-index.postgres.test.ts",
  "src/services/file-collections.postgres.test.ts",
  "src/services/file-related.postgres.test.ts",
  "src/services/file-backfill.postgres.test.ts",
  "src/services/file-curated-vocabulary.postgres.test.ts",
  "src/helpers/transaction-history.postgres.test.ts",
  "src/helpers/history-sort-at.postgres.test.ts",
  "src/helpers/soko-bot-owner-scope.postgres.test.ts",
  "src/helpers/cuso-project-credits.postgres.test.ts",
  "src/routes/v1/webhooks/polar.postgres.test.ts",
  "src/routes/v1/webhooks/polar-refund.postgres.test.ts",
  "src/routes/v1/webhooks/polar.renewals.postgres.test.ts",
  "src/routes/v1/webhooks/polar-top-up.postgres.test.ts",
  "src/services/polar-credit-grant.postgres.test.ts",
  "src/services/cmo-free-hiring.postgres.test.ts",
  "src/services/cmo-month-calendar.postgres.test.ts",
  "src/services/cmo-tester-credits.postgres.test.ts",
  "src/services/cmo-test-copy.postgres.test.ts",
  "src/services/polar-plan-change.postgres.test.ts",
  "src/services/polar-subscription-end.postgres.test.ts",
  "src/services/polar-yearly-grant-sync.postgres.test.ts",
  "src/services/sync-lock.service.postgres.test.ts",
];

const optInIntegrationFiles = [
  "src/services/task-payment-claim.integration.test.ts",
  "src/helpers/vendor-grants.integration.test.ts",
  "src/helpers/chat-notification-preview.integration.test.ts",
  "src/routes/v1/organizations/seat-assignment-concurrency.integration.test.ts",
  "src/routes/v1/chats/rooms/self-direct.integration.test.ts",
  "src/routes/v1/chats/rooms/room-unread.mute.integration.test.ts",
];

export const optInDbExclude = [
  "src/**/*.postgres.test.ts",
  ...optInIntegrationFiles,
];

/**
 * A suite nothing provisions a database for.
 *
 * `push-device-consent.postgres.test.ts` does not use `DATABASE_URL` and
 * the `RUN_DATABASE_INTEGRATION_TESTS` gate the others share. It requires
 * `SOK939_TEST_DATABASE_URL`, pointed at a separate `sok_939` database on
 * `127.0.0.1`, and it reads that variable inside a `vi.mock` factory — so
 * without it the file **throws during collection** rather than skipping.
 * A suite that skips costs nothing; one that throws fails the run.
 *
 * `SOK939` appears nowhere in `.github/` and nowhere else in the
 * repository, so no CI job provisions it. It arrived with #5291 and
 * belongs to that work; the hole is named here rather than left as a
 * deletion somebody makes later to get a build green.
 *
 * Held out only while the variable is absent, so whoever owns it keeps
 * being able to run it. Set `SOK939_TEST_DATABASE_URL` and it collects
 * normally.
 *
 * Kept here rather than as `--exclude` on the CI command line so the
 * reason travels with the pattern and a local run behaves the way CI
 * does.
 */
export const unprovisionedDbFiles = process.env.SOK939_TEST_DATABASE_URL
  ? []
  : ["src/lib/ably/push-device-consent.postgres.test.ts"];

const vitestCommands = new Set([
  "run",
  "watch",
  "dev",
  "related",
  "list",
  "bench",
]);

export function cliSelectsOptInDbFile(
  argv: readonly string[],
  files: readonly string[] = [...optInPostgresFiles, ...optInIntegrationFiles],
): boolean {
  const names = files.map((file) => file.slice(file.lastIndexOf("/") + 1));

  return argv.slice(2).some((arg) => {
    const filter = arg.replace(/\\/g, "/").replace(/:\d+$/, "");
    if (
      filter.startsWith("-") ||
      filter.length < 3 ||
      vitestCommands.has(filter) ||
      filter.endsWith("admin.integration.test.ts")
    ) {
      return false;
    }
    if (filter.includes(".postgres.test.ts")) return true;
    return names.some((name) => filter.includes(name) || name.includes(filter));
  });
}

/**
 * A run that selects an opt-in PostgreSQL or integration file keeps
 * per-file isolation, as before.
 */
const optInDbRun = cliSelectsOptInDbFile(process.argv);

/**
 * Integration files open real databases when their env is set (most skip
 * without it), so their project keeps per-file isolation in every run.
 * `admin.integration.test.ts` is a mocked router test; it rides along.
 */
const integrationFiles = ["src/**/*.integration.test.ts"];

// Run TypeScript inventories in fresh workers so their syntax trees and
// type graphs stay off the shared unit heap.
const isolatedFiles = [
  ...integrationFiles,
  "src/lib/db/__tests__/credits-network-branch.test.ts",
  "src/lib/db/__tests__/delegation-job-sites.test.ts",
  "src/lib/db/__tests__/network-old-path.test.ts",
  "src/lib/db/__tests__/prepare-raw-sql.test.ts",
  "src/lib/hono-openapi-headers.test.ts",
  "src/test/owner-filter-guard.test.ts",
  "src/types/job-network-contract.test.ts",
];

/**
 * File order is shuffled across projects or not at all (Vitest has no
 * per-project file shuffle), so a run that selects an integration file
 * keeps the default order too.
 */
const shuffleFiles =
  !optInDbRun &&
  !cliSelectsOptInDbFile(
    process.argv,
    globSync(integrationFiles, {
      cwd: fileURLToPath(new URL(".", import.meta.url)),
    }),
  );

/**
 * CI's split-layout job runs the PostgreSQL files in two parts: `must-pass`
 * runs every file not in `src/test/split-layout-pending.txt` and Vitest's exit
 * code decides, `pending` runs only the listed ones, which
 * `scripts/split-layout-pending.mts` checks still fail. Both refuse to start
 * off the split layout, so a Preprod test cannot skip there.
 */
const splitLayoutRun = process.env.SPLIT_LAYOUT_RUN;
// The pending globs are computed only in that job. Vite's native config
// loader needs the file extension when importing the helper by URL.
const { literalGlob, splitLayoutPendingGlobs } = (await import(
  new URL("./src/test/split-layout-pending.ts", import.meta.url).href
)) as typeof import("./src/test/split-layout-pending");
const pendingFiles =
  splitLayoutRun === undefined
    ? []
    : splitLayoutPendingGlobs(splitLayoutRun, process.env);

// PostgreSQL retains predicate locks from these high-volume Serializable writes
// while another Serializable transaction is open, even on a different worker's
// database. Run these files alone so a lock-holding fixture cannot pin them.
// The parallel list records the other suites reviewed for this risk.
const serialPostgresFiles = postgresScheduling.serial.map(literalGlob);

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
    alias: {
      // Before the package root: a string alias also matches its subpaths.
      "@sokosumi/utils/test-console": fileURLToPath(
        new URL("../../packages/utils/src/test-console.ts", import.meta.url),
      ),
      "@sokosumi/utils/html": fileURLToPath(
        new URL("../../packages/utils/src/html.ts", import.meta.url),
      ),
      "@sokosumi/utils": fileURLToPath(
        new URL("../../packages/utils/src/index.ts", import.meta.url),
      ),
    },
  },
  test: {
    mockReset: true,
    restoreMocks: true,
    environment: "node",
    exclude: [
      ...configDefaults.exclude,
      // Unconditional: a CLI filter naming this file must not resurrect
      // it, because it throws rather than skipping. See above.
      ...unprovisionedDbFiles,
      ...(optInDbRun ? [] : optInDbExclude),
      ...(splitLayoutRun === "must-pass" ? pendingFiles : []),
    ],
    // One database per worker for the parallel PostgreSQL run in CI. See
    // `src/test/postgres-worker-databases.ts`. At the root, so it runs once
    // for whichever projects the run selects.
    globalSetup:
      process.env.POSTGRES_TEST_DATABASE_PER_WORKER === "true"
        ? ["src/test/postgres-worker-databases.ts"]
        : [],
    // The log prints the seed; `--sequence.seed=<seed>` replays the order.
    sequence: {
      shuffle: {
        files: shuffleFiles,
        tests: process.env.VITEST_SHUFFLE_TESTS === "true",
      },
    },
    /** Same cap as web, for the same reason — see `apps/web/vitest.config.mts`. */
    maxWorkers: process.env.CI ? undefined : "50%",
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include:
            splitLayoutRun === "pending" ? pendingFiles : ["src/**/*.test.ts"],
          exclude: [
            ...isolatedFiles,
            ...serialPostgresFiles,
            // The guard exercises the shared-worker setup installed below.
            ...(optInDbRun ? ["src/test/reset-per-file.test.ts"] : []),
          ],
          // Reuses workers across files, so each file must clean up after
          // itself: `src/test/reset-per-file.ts`. Shuffled file order makes
          // a file that leans on another's leftovers fail.
          isolate: optInDbRun,
          // Measured, not padding: of 4,199 PostgreSQL cases, the slowest on the
          // default limit took 24.8 s with +10 ms added per statement; 2x that.
          // CI is about +2 ms. Explicit per-case limits stay as they are.
          ...(optInDbRun ? { testTimeout: 50_000 } : {}),
          setupFiles: [
            ...(optInDbRun ? [] : ["src/test/reset-per-file.ts"]),
            "src/test/setup.ts",
          ],
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: isolatedFiles,
          setupFiles: ["src/test/setup.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "postgres-serial",
          include:
            splitLayoutRun === "pending"
              ? serialPostgresFiles.filter((file) =>
                  pendingFiles.includes(file),
                )
              : serialPostgresFiles,
          fileParallelism: false,
          sequence: { groupOrder: 1 },
          setupFiles: ["src/test/setup.ts"],
          testTimeout: 50_000,
        },
      },
    ],
  },
});
