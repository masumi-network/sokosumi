/**
 * SEO audits stay Mainnet's (ticket 29, slice 3c): their billing reads
 * Mainnet's ledger only. A credit charge on a Task that has a
 * `ProjectSeoAnalysis`, and a full audit's settlement through the
 * `seo-settlement` route (which needs one), answer `origin/main`'s 403 `network_mismatch` on Preprod before Preprod's
 * pause is read and before any write; the same charge on Mainnet then goes
 * through. On today's layout Preprod cannot be on (the deploy refuses it), so
 * the Preprod header gets `origin/main`'s answer there.
 *
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… [DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass] pnpm --filter core test src/routes/v1/tasks/[id]/events/post-preprod-seo.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomUUID } from "node:crypto";
import {
  SEO_FULL_AUDIT_CREDITS,
  SEO_FULL_AUDIT_MARKUP_PERCENT,
} from "@sokosumi/utils";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Before any import reads the environment: Preprod is on in the split run
// only, on a deployment whose `NETWORK` is Mainnet, as the unified one.
await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  vi.stubEnv(
    "NETWORK_PREPROD_ENABLED",
    isSplitLayout(process.env) ? "true" : "false",
  );
  vi.stubEnv("NETWORK", "Mainnet");
});

const outside = vi.hoisted(() => ({
  background: [] as Promise<unknown>[],
  stamps: 0,
}));
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: (promise: Promise<unknown>) => {
    outside.background.push(promise);
  },
}));
vi.mock("@/helpers/preprod-control", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/helpers/preprod-control")>();
  return {
    ...actual,
    networkStamp: (async (...args) => {
      if (args[0] !== "mainnet") outside.stamps += 1;
      return actual.networkStamp(...args);
    }) satisfies typeof actual.networkStamp,
  };
});
vi.mock("@/helpers/billing-notification-email", () => ({
  sendBillingNotificationEmail: vi.fn(async () => undefined),
}));
vi.mock("@/helpers/notification-publish-queue", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/helpers/notification-publish-queue")
  >()),
  scheduleNotificationPublish: vi.fn(),
}));
vi.mock("@/helpers/notification-email-dispatch", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/helpers/notification-email-dispatch")
  >()),
  dispatchNotificationEmail: vi.fn(async () => undefined),
}));
vi.mock("@/lib/ably/publish", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ably/publish")>()),
  publishTaskEventData: vi.fn(),
}));
vi.mock("@/helpers/calendar-invalidation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/calendar-invalidation")>()),
  deliverCalendarInvalidationsNow: vi.fn(),
}));
vi.mock("@/helpers/task-notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/task-notifications")>()),
  notifyTaskParticipantsAdded: vi.fn(),
  notifyTaskStatusEvent: vi.fn(),
}));

import prisma from "@/lib/db/prisma";
import type { Network } from "@/lib/network";
import { onSplitLayout } from "@/test/split-layout";
import { createCoreApp } from "@/test-fixtures/core-session";
import {
  coworkerOf,
  credits,
  keepControl,
  made,
  owner,
  removeMade,
  send,
  setControl,
  task,
  world,
} from "@/test-fixtures/preprod-task-payment";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = 60_000;

const record = made();
let app: ReturnType<typeof createCoreApp>;
let coworker: { id: string; token: string };

beforeAll(async () => {
  if (!enabled) return;
  app = createCoreApp();
  coworker = await coworkerOf(record);
  await keepControl(record);
}, SETUP_TIMEOUT);

afterAll(async () => {
  if (enabled) await removeMade(record);
}, SETUP_TIMEOUT);

/**
 * A Task's `ProjectSeoAnalysis`: a focused check with no price, or a full
 * audit at its approved cost-plus terms for this Task's billing context.
 */
async function seoAnalysisOf(
  kind: "focused" | "audit_full",
  taskId: string,
  payer: { id: string; workspaceId: string },
) {
  // An analysis belongs to a Project or an audit: an audit in the payer's
  // Workspace, removed with it.
  const audit = await prisma.seoAudit.create({
    data: {
      workspaceId: payer.workspaceId,
      createdById: payer.id,
      name: "Preprod SEO fixture",
    },
  });
  const { id } = await prisma.projectSeoAnalysis.create({
    data: {
      auditId: audit.id,
      taskId,
      kind,
      idempotencyKey: randomUUID(),
      requestHash: randomUUID(),
      request:
        kind === "focused"
          ? {}
          : {
              price: {
                kind: "cost_plus",
                version: 1,
                minimumCredits: SEO_FULL_AUDIT_CREDITS,
                markupPercent: SEO_FULL_AUDIT_MARKUP_PERCENT,
              },
              fullAuditBillingContext: {
                ownerId: payer.id,
                workspaceId: payer.workspaceId,
                organizationId: null,
                projectId: null,
                coworkerId: coworker.id,
              },
            },
      requestedBy: payer.id,
    },
  });
  record.removals.push(async () => {
    await prisma.projectSeoAnalysis.deleteMany({ where: { id } });
    await prisma.seoAudit.deleteMany({ where: { id: audit.id } });
  });
}

describe.runIf(enabled)("SEO audit charges on Preprod", () => {
  it.each([
    ["a credit charge on a Task with a ProjectSeoAnalysis", "focused", 2],
    ["a full audit's settlement", "audit_full", SEO_FULL_AUDIT_CREDITS],
  ] as const)(
    "refuses %s on Preprod before the pause and any write; Mainnet's goes through",
    async (_label, kind, charge) => {
      await setControl("open", "4");
      const payer = await owner(record, SEO_FULL_AUDIT_CREDITS);
      const taskId = await task(record, payer, coworker.id);
      await seoAnalysisOf(kind, taskId, payer);
      const settles = kind === "audit_full";
      const body = {
        credits: charge,
        ...(settles && {
          status: "COMPLETED",
          // No costs: the charge is the terms' minimum.
          fullAuditCost: {
            version: 1,
            gatewayMicroUsd: 0,
            directModelMicroUsd: 0,
            dataForSeoMicroUsd: 0,
            otherApiMicroUsd: 0,
          },
          expectedContext: {
            ownerId: payer.id,
            organizationId: null,
            workspaceId: payer.workspaceId,
          },
        }),
      };
      const post = async (network: Network) => {
        const answer = await send(
          app,
          coworker.token,
          taskId,
          body,
          network,
          settles ? "/seo-settlement-v1" : "",
        );
        while (outside.background.length > 0) {
          await Promise.allSettled(outside.background.splice(0));
        }
        return answer;
      };
      const before = await world(payer.id, taskId);
      const analysis = () =>
        prisma.projectSeoAnalysis.findUniqueOrThrow({ where: { taskId } });
      const request = (await analysis()).request;
      outside.stamps = 0;

      const refused = await post("preprod");
      expect([refused.status, refused.body.kind, refused.body.message]).toEqual(
        onSplitLayout
          ? [
              403,
              "network_mismatch",
              "This payment operation is only available on Mainnet",
            ]
          : [422, undefined, "Preprod is switched off"],
      );
      expect(outside.stamps).toBe(0);
      // Every row of the payer and the Task in all three schemas, and the
      // audit's receipt.
      expect(await world(payer.id, taskId)).toEqual(before);
      expect((await analysis()).request).toEqual(request);

      const mainnet = await post("mainnet");
      expect(mainnet.status).toBe(201);
      const after = await world(payer.id, taskId);
      expect(after.mainnet.transactions.map((row) => row.amount)).toEqual([
        credits(SEO_FULL_AUDIT_CREDITS),
        -credits(charge),
      ]);
      expect(after.preprod.transactions).toEqual([]);
      expect(after.events).toMatchObject([{ network: "mainnet" }]);
      if (settles) {
        expect(after.task.status).toBe("COMPLETED");
        expect((await analysis()).request).toHaveProperty("fullAuditCost");
      }
    },
    CASE_TIMEOUT,
  );
});
