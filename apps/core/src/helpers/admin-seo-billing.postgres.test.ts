/**
 * Admin SEO billing evidence never matches a Task event tagged Preprod (slice
 * 29-2b): both debit-evidence lookups and the attempted-credits lookup in
 * `seoBillingCtes()` accept only events that count on Mainnet
 * (`network IS NULL OR network = 'mainnet'` via `taskEventCountsOnSql`). Runs
 * on real PostgreSQL on both layouts; equal-id Preprod transactions run on the
 * split layout only. Every row is this file's own.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/helpers/admin-seo-billing.postgres.test.ts
 *
 * The second suite approves a Light audit through the API, settles it through the worker's event
 * route, and reads the admin billing and alerts back.
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { seoFullAuditPrice } from "@sokosumi/utils";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

await vi.hoisted(async () => {
  const { useHistoricalTaskEventDatabase } = await import(
    "@/test/historical-task-event-database"
  );
  await useHistoricalTaskEventDatabase();
});

import { getEnv } from "@/config/env";
import mountTaskEvents from "@/routes/v1/tasks/[id]/events/post";
import {
  requestSeoAnalysisSchema,
  type SeoActor,
} from "@/schemas/project-seo.schema";
import { SEO_LIGHT_AUDIT_PRICE } from "@/schemas/seo-audit-price.schema";
import { addProjectSeoPage } from "@/services/project-seo.service";
import { requestProjectSeoAnalysis } from "@/services/project-seo-operations.service";
import { linkFixtureEvents, setHistoricalEventDebit } from "@/test/charge-link";
import { onSplitLayout } from "@/test/split-layout";
import {
  createTaskScheduleTestApp,
  jsonRequest,
} from "@/test-fixtures/task-schedule-app";

vi.mock("@/middleware/auth", async (original) => ({
  ...(await original<typeof import("@/middleware/auth")>()),
  authMiddleware: (await import("@/test-fixtures/auth-middleware"))
    .stubAuthMiddleware,
}));
vi.mock("@/clients/composio.client", async (original) => ({
  ...(await original<typeof import("@/clients/composio.client")>()),
  getComposio: () => ({}),
}));
vi.mock("@vercel/functions", async (original) => ({
  ...(await original<typeof import("@vercel/functions")>()),
  waitUntil: vi.fn(),
}));
// The flow publishes over Ably; the test env has no real key.
vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);

// Before any import reads the environment: Preprod is on on the split layout.
await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  vi.stubEnv(
    "NETWORK_PREPROD_ENABLED",
    isSplitLayout(process.env) ? "true" : "false",
  );
});

const onPostgres =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const SETUP_TIMEOUT = 120_000;
const CASE_TIMEOUT = 60_000;
const CREDIT = 10n ** 10n;

// Total 6,000,000 microUSD * 150 / 1,000,000 = 900 credits.
const COST_900 = {
  version: 1,
  gatewayMicroUsd: 1_500_000,
  directModelMicroUsd: 2_200_000,
  dataForSeoMicroUsd: 2_299_986,
  otherApiMicroUsd: 14,
};

describe.runIf(onPostgres)(
  "admin SEO billing debit evidence (PostgreSQL)",
  () => {
    let network: typeof import("@/lib/db/network-scope");
    let prisma: typeof import("@/lib/db/prisma").default;
    let createPersonalWorkspace: typeof import("@/helpers/personal-workspace").createPersonalWorkspace;
    let listAdminSeoAlerts: typeof import("@/services/admin-seo-alerts").listAdminSeoAlerts;
    let seoBillingCtes: typeof import("@/helpers/admin-seo-billing").seoBillingCtes;
    let SEO_PRICE_PENDING_COMMENT: string;

    const tag = randomUUID().slice(0, 8);
    const userId = `seo-bill-user-${tag}`;
    const vendorId = randomUUID();
    const coworkerId = `seo-bill-worker-${tag}`;
    const otherCoworkerId = `seo-bill-other-${tag}`;
    const auditIds: string[] = [];
    const runIds: string[] = [];
    const taskIds: string[] = [];
    const txIds: string[] = [];
    const preprodOnlyTxId = `seo-bill-preprod-only-${tag}`;
    let workspaceId = "";
    const fixtureNow = new Date();
    const at = (offsetSeconds: number) =>
      new Date(fixtureNow.getTime() + offsetSeconds * 1000);

    const ids = {
      untagged: `seo-bill-untagged-${tag}`,
      mainnet: `seo-bill-mainnet-${tag}`,
      multi: `seo-bill-multi-${tag}`,
      noTx: `seo-bill-notx-${tag}`,
      debitNoEvent: `seo-bill-debitnoev-${tag}`,
      unmatched: `seo-bill-unmatched-${tag}`,
      codex: `seo-bill-codex-${tag}`,
    };
    const tx = {
      untagged900: `seo-bill-tx-untagged-${tag}`,
      mainnet900: `seo-bill-tx-mainnet-${tag}`,
      multi900: `seo-bill-tx-multi-${tag}`,
      orphan500: `seo-bill-tx-orphan-${tag}`,
      unmatched900: `seo-bill-tx-unmatched-${tag}`,
      codex8: `seo-bill-tx-codex8-${tag}`,
      codex4: `seo-bill-tx-codex4-${tag}`,
      codex16: `seo-bill-tx-codex16-${tag}`,
      notx900: `seo-bill-tx-notx-${tag}`,
    };

    async function listAllOwnBilling(ownTasks: ReadonlySet<string>) {
      const billing: Record<
        string,
        {
          status: string;
          chargedCredits: number | null;
          attemptedCredits: number | null;
          cost: unknown;
        }
      > = {};
      for (let page = 1; ; page++) {
        const res = await listAdminSeoAlerts({
          period: "all",
          page,
          view: "billing",
        });
        for (const row of res.billing) {
          if (row.taskId !== null && ownTasks.has(row.taskId)) {
            billing[row.taskId] = {
              status: row.status,
              chargedCredits: row.chargedCredits,
              attemptedCredits: row.attemptedCredits,
              cost: row.cost,
            };
          }
        }
        if (
          Object.keys(billing).length >= ownTasks.size ||
          page * res.pageSize >= res.billingTotal ||
          res.billing.length === 0
        ) {
          break;
        }
      }
      return billing;
    }

    async function listAllOwnAlerts(ownTasks: ReadonlySet<string>) {
      const alerts: Record<string, { severity: string; reasons: string[] }> =
        {};
      for (let page = 1; ; page++) {
        const res = await listAdminSeoAlerts({ period: "all", page });
        for (const row of res.items) {
          if (row.taskId !== null && ownTasks.has(row.taskId)) {
            alerts[row.taskId] = {
              severity: row.severity,
              reasons: row.reasons,
            };
          }
        }
        if (page * res.pageSize >= res.total || res.items.length === 0) {
          break;
        }
      }
      return alerts;
    }

    async function snapshot() {
      const ownTasks = new Set(Object.values(ids));
      const [billing, alerts, directRows] = await Promise.all([
        listAllOwnBilling(ownTasks),
        listAllOwnAlerts(ownTasks),
        prisma.$queryRaw<
          Array<{
            run: string;
            charged_credits: string | null;
            attempted_credits: string | null;
            billing_status: string;
          }>
        >(PrismaRaw.sql`
        WITH progress AS (
          SELECT 'codex' AS run, 'RUNNING' AS task_status, false AS needs_credits, false AS retrying, false AS price_pending, '{}'::jsonb AS request, ${ids.codex}::text AS "taskId", ${coworkerId}::text AS approved_worker, true AS metered
          UNION ALL
          SELECT 'unmatched', 'COMPLETED', false, false, false, ${JSON.stringify({ price: seoFullAuditPrice(), fullAuditCost: COST_900 })}::jsonb, ${ids.unmatched}::text, ${coworkerId}::text, true
          UNION ALL
          SELECT 'untagged', 'COMPLETED', false, false, false, ${JSON.stringify({ price: seoFullAuditPrice(), fullAuditCost: COST_900 })}::jsonb, ${ids.untagged}::text, ${coworkerId}::text, true
          UNION ALL
          SELECT 'mainnet', 'COMPLETED', false, false, false, ${JSON.stringify({ price: seoFullAuditPrice(), fullAuditCost: COST_900 })}::jsonb, ${ids.mainnet}::text, ${coworkerId}::text, true
        ), ${seoBillingCtes()}
        SELECT run, charged_credits::text, attempted_credits::text, billing_status
        FROM billing_summary
        ORDER BY run ASC
      `),
      ]);
      return { billing, alerts, directRows };
    }

    beforeAll(async () => {
      network = await import("@/lib/db/network-scope");
      ({ default: prisma } = await import("@/lib/db/prisma"));
      ({ createPersonalWorkspace } = await import(
        "@/helpers/personal-workspace"
      ));
      ({ listAdminSeoAlerts } = await import("@/services/admin-seo-alerts"));
      ({ seoBillingCtes, SEO_PRICE_PENDING_COMMENT } = await import(
        "@/helpers/admin-seo-billing"
      ));

      const now = fixtureNow;
      await prisma.user.create({
        data: {
          id: userId,
          name: "SEO Billing Test",
          email: `seo-billing-${tag}@example.test`,
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        },
      });
      const workspace = await createPersonalWorkspace(userId);
      workspaceId = workspace.id;
      await prisma.vendor.create({
        data: {
          id: vendorId,
          name: `SEO Vendor ${tag}`,
          slug: `seo-vendor-${tag}`,
          trustTier: "FIRST_PARTY",
        },
      });
      await prisma.coworker.createMany({
        data: [
          {
            id: coworkerId,
            name: "SEO Approved Worker",
            slug: `seo-worker-${tag}`,
            vendorId,
          },
          {
            id: otherCoworkerId,
            name: "SEO Other Worker",
            slug: `seo-other-${tag}`,
            vendorId,
          },
        ],
      });

      const price = seoFullAuditPrice();
      const billingCtx = {
        ownerId: userId,
        workspaceId,
        organizationId: null,
        projectId: null,
        coworkerId,
      };

      const runs: Array<{
        key: keyof typeof ids;
        status: "COMPLETED" | "RUNNING" | "OUT_OF_CREDITS";
        request: Prisma.InputJsonObject;
        minute: number;
      }> = [
        {
          key: "untagged",
          status: "COMPLETED",
          request: {
            price,
            fullAuditBillingContext: billingCtx,
            fullAuditCost: COST_900,
          },
          minute: 1,
        },
        {
          key: "mainnet",
          status: "COMPLETED",
          request: {
            price,
            fullAuditBillingContext: billingCtx,
            fullAuditCost: COST_900,
          },
          minute: 2,
        },
        {
          key: "multi",
          status: "COMPLETED",
          request: {
            price,
            fullAuditBillingContext: billingCtx,
            fullAuditCost: COST_900,
          },
          minute: 3,
        },
        {
          key: "noTx",
          status: "OUT_OF_CREDITS",
          request: {
            price,
            fullAuditBillingContext: billingCtx,
            pendingFullAuditCost: COST_900,
          },
          minute: 4,
        },
        {
          key: "debitNoEvent",
          status: "RUNNING",
          request: { price, fullAuditBillingContext: billingCtx },
          minute: 5,
        },
        {
          key: "unmatched",
          status: "COMPLETED",
          request: {
            price,
            fullAuditBillingContext: billingCtx,
            fullAuditCost: COST_900,
          },
          minute: 6,
        },
        {
          key: "codex",
          status: "RUNNING",
          request: { price, fullAuditBillingContext: billingCtx },
          minute: 7,
        },
      ];

      for (const run of runs) {
        const createdAt = at(-60 + run.minute);
        const auditId = randomUUID();
        const runId = randomUUID();
        const taskId = ids[run.key];
        auditIds.push(auditId);
        runIds.push(runId);
        taskIds.push(taskId);

        await prisma.seoAudit.create({
          data: {
            id: auditId,
            workspaceId,
            name: `Audit ${run.key} ${tag}`,
            createdById: userId,
            createdAt,
            updatedAt: createdAt,
          },
        });
        await prisma.task.create({
          data: {
            id: taskId,
            ownerId: userId,
            creatorUserId: userId,
            workspaceId,
            assigneeId: coworkerId,
            name: `Task ${run.key} ${tag}`,
            status: run.status,
            createdAt,
            updatedAt: createdAt,
          },
        });
        await prisma.projectSeoAnalysis.create({
          data: {
            id: runId,
            auditId,
            idempotencyKey: `idem-${run.key}-${tag}`,
            requestHash: `hash-${run.key}-${tag}`,
            requestedBy: userId,
            kind: "audit_full",
            status: run.status === "COMPLETED" ? "completed" : "requested",
            taskId,
            request: run.request,
            createdAt,
            updatedAt: createdAt,
          },
        });
      }

      const mainnetDb = network.createNetworkScope("mainnet").networkDb;
      const mainnetTxs: Array<[string, bigint]> = [
        [tx.untagged900, -900n * CREDIT],
        [tx.mainnet900, -900n * CREDIT],
        [tx.multi900, -900n * CREDIT],
        [tx.orphan500, -500n * CREDIT],
        [tx.unmatched900, -900n * CREDIT],
        [tx.codex8, -8n * CREDIT],
        [tx.codex4, -4n * CREDIT],
        [tx.codex16, -16n * CREDIT],
        [tx.notx900, -900n * CREDIT],
      ];
      for (const [id, amount] of mainnetTxs) {
        txIds.push(id);
        await mainnetDb.transaction.create({
          data: { id, amount, userId, createdAt: now, updatedAt: now },
        });
      }

      await prisma.taskEvent.createMany({
        data: [
          {
            id: `ev-untagged-${tag}`,
            taskId: ids.untagged,
            status: "COMPLETED",
            coworkerId,
            cents: 900n * CREDIT,
            network: "mainnet",
            createdAt: at(-50),
          },
          {
            id: `ev-mainnet-${tag}`,
            taskId: ids.mainnet,
            status: "COMPLETED",
            coworkerId,
            cents: 900n * CREDIT,
            network: "mainnet",
            createdAt: at(-48),
          },
          {
            id: `ev-multi-1-${tag}`,
            taskId: ids.multi,
            status: "RUNNING",
            coworkerId,
            cents: null,
            network: "mainnet",
            createdAt: at(-46),
          },
          {
            id: `ev-multi-2-${tag}`,
            taskId: ids.multi,
            status: "COMPLETED",
            coworkerId: otherCoworkerId,
            cents: 900n * CREDIT,
            network: "mainnet",
            createdAt: at(-45),
          },
          {
            id: `ev-multi-3-${tag}`,
            taskId: ids.multi,
            status: "COMPLETED",
            coworkerId,
            cents: 900n * CREDIT,
            network: "mainnet",
            createdAt: at(-44),
          },
          {
            id: `ev-notx-1-${tag}`,
            taskId: ids.noTx,
            status: null,
            coworkerId,
            comment: SEO_PRICE_PENDING_COMMENT,
            cents: null,
            network: null,
            createdAt: at(-42),
          },
          {
            id: `ev-notx-2-${tag}`,
            taskId: ids.noTx,
            status: "OUT_OF_CREDITS",
            coworkerId,
            // A charge from before the link: its column alone is no charge.
            cents: 900n * CREDIT,
            network: "mainnet",
            createdAt: at(-40),
          },
          // Eligible mainnet event that does not match `matched` or `attempt` criteria (no COMPLETED/OUT_OF_CREDITS attempt).
          {
            id: `ev-unmatched-m-${tag}`,
            taskId: ids.unmatched,
            status: "RUNNING",
            coworkerId,
            cents: 100n * CREDIT,
            network: "mainnet",
            createdAt: at(-30),
          },
          // Codex collision fixture: 8 (mainnet, NULL status) + 4 (untagged, NULL status) = 12 credits.
          {
            id: `ev-codex-8-${tag}`,
            taskId: ids.codex,
            status: null,
            coworkerId,
            cents: 8n * CREDIT,
            network: "mainnet",
            createdAt: at(-25),
          },
          {
            id: `ev-codex-4-${tag}`,
            taskId: ids.codex,
            status: null,
            coworkerId,
            cents: 4n * CREDIT,
            network: "mainnet",
            createdAt: at(-20),
          },
        ],
      });
      await linkFixtureEvents(prisma, [
        [`ev-untagged-${tag}`, tx.untagged900],
        [`ev-mainnet-${tag}`, tx.mainnet900],
        [`ev-multi-1-${tag}`, tx.multi900],
        [`ev-multi-2-${tag}`, tx.multi900],
        [`ev-multi-3-${tag}`, tx.multi900],
        [`ev-unmatched-m-${tag}`, tx.unmatched900],
        [`ev-codex-8-${tag}`, tx.codex8],
        [`ev-codex-4-${tag}`, tx.codex4],
      ]);
      await setHistoricalEventDebit(prisma, `ev-notx-2-${tag}`, tx.notx900);
    }, SETUP_TIMEOUT);

    afterAll(async () => {
      await prisma.taskEvent.deleteMany({ where: { taskId: { in: taskIds } } });
      await prisma.projectSeoAnalysis.deleteMany({
        where: { id: { in: runIds } },
      });
      await prisma.seoAudit.deleteMany({ where: { id: { in: auditIds } } });
      await prisma.task.deleteMany({ where: { id: { in: taskIds } } });
      await network
        .createNetworkScope("mainnet")
        .networkDb.transaction.deleteMany({ where: { id: { in: txIds } } });
      if (onSplitLayout) {
        await network
          .createNetworkScope("preprod")
          .networkDb.transaction.deleteMany({
            where: { id: { in: [...txIds, preprodOnlyTxId] } },
          });
      }
      await prisma.coworker.deleteMany({
        where: { id: { in: [coworkerId, otherCoworkerId] } },
      });
      await prisma.vendor.deleteMany({ where: { id: vendorId } });
      if (workspaceId) {
        await prisma.workspace.deleteMany({ where: { id: workspaceId } });
      }
      await prisma.user.deleteMany({ where: { id: userId } });
      vi.unstubAllEnvs();
    }, SETUP_TIMEOUT);

    it(
      "counts untagged and mainnet receipts and ignores Preprod collisions in both debit-evidence lookups and both orders",
      async () => {
        const clean = await snapshot();

        expect(clean.billing).toEqual({
          [ids.untagged]: {
            status: "settled",
            chargedCredits: 900,
            attemptedCredits: 900,
            cost: COST_900,
          },
          [ids.mainnet]: {
            status: "settled",
            chargedCredits: 900,
            attemptedCredits: 900,
            cost: COST_900,
          },
          [ids.multi]: {
            status: "settled",
            chargedCredits: 900,
            attemptedCredits: 900,
            cost: COST_900,
          },
          [ids.noTx]: {
            status: "needsCredits",
            chargedCredits: null,
            attemptedCredits: 900,
            cost: COST_900,
          },
          [ids.debitNoEvent]: {
            status: "inProgress",
            chargedCredits: null,
            attemptedCredits: null,
            cost: null,
          },
          [ids.unmatched]: {
            status: "unverified",
            chargedCredits: 900,
            attemptedCredits: null,
            cost: null,
          },
          [ids.codex]: {
            status: "unverified",
            chargedCredits: 12,
            attemptedCredits: null,
            cost: null,
          },
        });
        expect(clean.alerts[ids.unmatched]).toEqual({
          severity: "critical",
          reasons: ["priceUnverified"],
        });
        expect(clean.directRows).toEqual([
          {
            run: "codex",
            charged_credits: "12.0000000000000000",
            attempted_credits: null,
            billing_status: "unverified",
          },
          {
            run: "mainnet",
            charged_credits: "900.0000000000000000",
            attempted_credits: "900.0000000000000000",
            billing_status: "settled",
          },
          {
            run: "unmatched",
            charged_credits: "900.0000000000000000",
            attempted_credits: null,
            billing_status: "unverified",
          },
          {
            run: "untagged",
            charged_credits: "900.0000000000000000",
            attempted_credits: "900.0000000000000000",
            billing_status: "settled",
          },
        ]);

        // Add Preprod collisions (Preprod events older than Mainnet/untagged events):
        // 1) Outer lookup: Preprod receipt on unattached 16-credit Mainnet debit (would raise 12 -> 28).
        // 2) Outer & attempt lookups: Preprod COMPLETED receipt on 4-credit Mainnet debit alongside untagged receipt (would raise attemptedCredits NULL -> 4).
        // 3) Inner `matched` & attempt lookups: Preprod COMPLETED receipt matching exact cents and approved worker
        //    on `unmatched` (would flip `unverified` -> `settled` and attemptedCredits NULL -> 900).
        const preprodEventIds = [
          `ev-preprod-codex16-${tag}`,
          `ev-preprod-codex4-${tag}`,
          `ev-preprod-unmatched-${tag}`,
        ];
        await prisma.taskEvent.createMany({
          data: [
            {
              id: preprodEventIds[0],
              taskId: ids.codex,
              status: "RUNNING",
              coworkerId,
              cents: 16n * CREDIT,
              network: "preprod",
              createdAt: at(-26),
            },
            {
              id: preprodEventIds[1],
              taskId: ids.codex,
              status: "COMPLETED",
              coworkerId,
              cents: 4n * CREDIT,
              network: "preprod",
              createdAt: at(-22),
            },
            {
              id: preprodEventIds[2],
              taskId: ids.unmatched,
              status: "COMPLETED",
              coworkerId,
              cents: 900n * CREDIT,
              network: "preprod",
              createdAt: at(-35),
            },
          ],
        });

        for (const [i, debit] of [
          tx.codex16,
          tx.codex4,
          tx.unmatched900,
        ].entries()) {
          await setHistoricalEventDebit(prisma, preprodEventIds[i], debit);
        }

        try {
          const preprodOlder = await snapshot();
          expect(preprodOlder).toEqual(clean);

          // Reverse order: Preprod events newer than Mainnet/untagged events.
          await prisma.taskEvent.update({
            where: { id: preprodEventIds[1] },
            data: { createdAt: at(-15) },
          });
          await prisma.taskEvent.update({
            where: { id: preprodEventIds[2] },
            data: { createdAt: at(-25) },
          });

          const preprodNewer = await snapshot();
          expect(preprodNewer).toEqual(clean);

          if (onSplitLayout) {
            // Equal-id Preprod transactions with different amounts and a Preprod-only debit.
            const preprodDb = network.createNetworkScope("preprod").networkDb;
            await preprodDb.transaction.createMany({
              data: [
                { id: tx.codex16, amount: -48n * CREDIT, userId },
                { id: tx.codex4, amount: -24n * CREDIT, userId },
                { id: tx.mainnet900, amount: -1200n * CREDIT, userId },
                { id: preprodOnlyTxId, amount: -33n * CREDIT, userId },
              ],
            });

            const withSplitPreprodTxs = await snapshot();
            expect(withSplitPreprodTxs).toEqual(clean);
          }
        } finally {
          await prisma.taskEvent.deleteMany({
            where: { id: { in: preprodEventIds } },
          });
        }
      },
      CASE_TIMEOUT,
    );
  },
);

/**
 * A Light audit approved through the API and settled by its assigned worker through the event route
 * bills at its stored terms: the settled charge is 150 credits, not the full audit's 750 minimum, and a
 * paused settlement shows the attempted charge. A Light audit has no Search Console step, so its
 * missing consent is not an alert.
 */
describe.runIf(onPostgres)(
  "admin SEO billing of a settled Light audit (PostgreSQL)",
  () => {
    let network: typeof import("@/lib/db/network-scope");
    let prisma: typeof import("@/lib/db/prisma").default;
    let env: ReturnType<typeof getEnv>;
    const previous = {
      executor: getEnv().SEO_ANALYSIS_EXECUTOR,
      dispatch: getEnv().SEO_ANALYSIS_DISPATCH_ENABLED,
    };
    const userId = randomUUID();
    const workspaceId = randomUUID();
    const auditId = randomUUID();
    const vendorId = randomUUID();
    const coworkerId = randomUUID();
    const actor: SeoActor = {
      owner: { kind: "audit", id: auditId },
      userId,
      workspaceId,
      organizationId: null,
    };
    const expectedContext = {
      ownerId: userId,
      organizationId: null,
      workspaceId,
    };
    let pageId: string;
    const lightAudit = () =>
      requestSeoAnalysisSchema.parse({
        kind: "audit_lite",
        lightAudit: true,
        analyses: ["page.inspect", "links.refresh"],
        pageIds: [pageId],
        countryCode: "US",
        languageCode: "en",
        maxProviderCalls: 1,
        idempotencyKey: randomUUID(),
      });
    const lightCost = {
      version: 1,
      gatewayMicroUsd: 0,
      directModelMicroUsd: 0,
      dataForSeoMicroUsd: 1_000_000,
      otherApiMicroUsd: 0,
    };
    async function setBalance(credits: bigint) {
      const db = network.createNetworkScope("mainnet").networkDb;
      await db.creditBucket.deleteMany({ where: { userId } });
      if (credits === 0n) return;
      const topUp = await db.transaction.create({
        data: { amount: credits * CREDIT, userId },
        select: { id: true },
      });
      await db.creditBucket.create({
        data: {
          amount: credits * CREDIT,
          userId,
          sourceTransactionId: topUp.id,
        },
      });
    }
    const post = (
      taskId: string,
      path: string,
      body: Record<string, unknown>,
    ) =>
      createTaskScheduleTestApp(
        mountTaskEvents,
        { actor: "coworker", coworkerId, vendorId, trustTier: "FIRST_PARTY" },
        null,
      ).request(
        `http://localhost/${taskId}/events${path}`,
        jsonRequest("POST", { expectedContext, ...body }),
      );
    const billingRow = async (taskId: string) =>
      (
        await listAdminSeoAlerts({
          period: "all",
          page: 1,
          view: "billing",
        })
      ).billing.find((row) => row.taskId === taskId);
    const alertRow = async (taskId: string) =>
      (await listAdminSeoAlerts({ period: "all", page: 1 })).items.find(
        (row) => row.taskId === taskId,
      );
    let listAdminSeoAlerts: typeof import("@/services/admin-seo-alerts").listAdminSeoAlerts;

    beforeAll(async () => {
      network = await import("@/lib/db/network-scope");
      ({ default: prisma } = await import("@/lib/db/prisma"));
      ({ listAdminSeoAlerts: listAdminSeoAlerts } = await import(
        "@/services/admin-seo-alerts"
      ));
      env = getEnv();
      env.SEO_ANALYSIS_DISPATCH_ENABLED = true;
      env.SEO_ANALYSIS_EXECUTOR = {
        coworkerId,
        workspaceId,
        ownerId: userId,
        organizationId: null,
        canUsePaidSearchData: true,
        canSchedule: true,
      };
      await prisma.user.create({
        data: {
          id: userId,
          name: "SEO Light billing",
          email: `${userId}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
          workspace: { create: { id: workspaceId } },
        },
      });
      await prisma.seoAudit.create({
        data: { id: auditId, workspaceId, createdById: userId, name: "Light" },
      });
      await prisma.vendor.create({
        data: {
          id: vendorId,
          slug: vendorId,
          name: "SEO Light vendor",
          trustTier: "FIRST_PARTY",
        },
      });
      await prisma.coworker.create({
        data: {
          id: coworkerId,
          slug: coworkerId,
          name: "SEO checks",
          vendorId,
          isWhitelisted: true,
          capabilities: ["tasks"],
        },
      });
      pageId = (
        await addProjectSeoPage(actor, {
          url: "https://example.test/light",
          relationship: "primary",
        })
      ).id;
    }, SETUP_TIMEOUT);

    afterAll(async () => {
      env.SEO_ANALYSIS_EXECUTOR = previous.executor;
      env.SEO_ANALYSIS_DISPATCH_ENABLED = previous.dispatch;
      await prisma.projectSeoAnalysis.deleteMany({ where: { auditId } });
      await prisma.task.deleteMany({ where: { workspaceId } });
      const db = network.createNetworkScope("mainnet").networkDb;
      await db.creditBucket.deleteMany({ where: { userId } });
      await db.transaction.deleteMany({ where: { userId } });
      await prisma.workspace.deleteMany({ where: { id: workspaceId } });
      await prisma.user.deleteMany({ where: { id: userId } });
      await prisma.coworker.deleteMany({ where: { vendorId } });
      await prisma.vendor.deleteMany({ where: { id: vendorId } });
    }, SETUP_TIMEOUT);

    it(
      "settles at the approved Light minimum and shows a paused settlement as needing credits",
      async () => {
        await setBalance(150n);
        const settled = await requestProjectSeoAnalysis(actor, lightAudit());
        const settledTaskId = settled.taskId!;
        expect(settled.request).toMatchObject({
          lightAudit: true,
          price: SEO_LIGHT_AUDIT_PRICE,
        });
        expect(
          (await post(settledTaskId, "/context-v1", { status: "RUNNING" }))
            .status,
        ).toBe(201);
        const settledResponse = await post(
          settledTaskId,
          "/seo-settlement-v1",
          {
            status: "COMPLETED",
            credits: 150,
            fullAuditCost: lightCost,
          },
        );
        expect(settledResponse.status).toBe(201);
        expect((await settledResponse.json()).data).toMatchObject({
          status: "COMPLETED",
          credits: 150,
          transactionId: expect.any(String),
        });
        expect(await billingRow(settledTaskId)).toMatchObject({
          status: "settled",
          approvedMaxCredits: null,
          chargedCredits: 150,
          attemptedCredits: 150,
          cost: lightCost,
        });
        expect(await alertRow(settledTaskId)).toBeUndefined();

        await setBalance(150n);
        const paused = await requestProjectSeoAnalysis(actor, lightAudit());
        const pausedTaskId = paused.taskId!;
        expect(
          (await post(pausedTaskId, "/context-v1", { status: "RUNNING" }))
            .status,
        ).toBe(201);
        await setBalance(100n);
        expect(
          (
            await post(pausedTaskId, "/seo-settlement-v1", {
              status: "COMPLETED",
              credits: 150,
              fullAuditCost: lightCost,
            })
          ).status,
        ).toBe(422);
        expect(
          await prisma.projectSeoAnalysis.findUniqueOrThrow({
            where: { taskId: pausedTaskId },
          }),
        ).toMatchObject({
          request: { pendingFullAuditCost: lightCost },
        });
        expect(await billingRow(pausedTaskId)).toMatchObject({
          status: "needsCredits",
          chargedCredits: null,
          attemptedCredits: 150,
          cost: lightCost,
        });
        expect(await alertRow(pausedTaskId)).toMatchObject({
          severity: "warning",
          reasons: ["priceNeedsCredits"],
        });
      },
      CASE_TIMEOUT,
    );
  },
);
