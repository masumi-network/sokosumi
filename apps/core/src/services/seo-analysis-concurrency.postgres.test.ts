import { randomUUID } from "node:crypto";
import { Prisma } from "@sokosumi/database";
import { netTable, sharedTable } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { getEnv } from "@/config/env";
import { lockTaskRows } from "@/helpers/calendar-locks";
import { SEO_REPORT_IMPORT_REJECTED } from "@/helpers/project-seo-public-report";
import { applyGuardedTaskStatusUpdate } from "@/helpers/task-event-charge";
import { moveTask } from "@/helpers/task-subtask-move";
import { applyUserRules } from "@/helpers/user-deletion-crossing-rules";
import prisma from "@/lib/db/prisma";
import {
  retriedTransaction,
  serializableTransaction,
} from "@/lib/db/transaction";
import { requireSeoTaskStartBalance } from "@/lib/seo/analysis-price";
import {
  requestSeoAnalysisSchema,
  type SeoActor,
} from "@/schemas/project-seo.schema";
import { testNetworkScope } from "@/test-fixtures/network-scope";
import {
  addProjectSeoPage,
  getProjectSeoWorkspace,
} from "./project-seo.service";
import {
  requireSeoDispatchSlot,
  SEO_SLOT_LEASE_MS,
  SEO_TASK_ENDED_WITHOUT_RESULT,
} from "./project-seo-analysis-concurrency";
import { failSeoAnalysesOfEndedTasks } from "./project-seo-import.service";
import { createProjectSeoMonitor } from "./project-seo-monitor.service";
import {
  requestProjectSeoAnalysis,
  requestProjectSeoAnalysisInTransaction,
} from "./project-seo-operations.service";
import { createSeoAudit } from "./seo-audit.service";
import { setSeoAuditArchived } from "./seo-audit-archive";
import { archiveTaskRecord, restoreTaskRecord } from "./task-domain-archive";
import { taskScheduleReleaseService } from "./task-schedule-runs.service";

vi.mock("@/lib/ably/publish", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ably/publish")>()),
  publishTaskEventData: vi.fn(async () => undefined),
}));
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");
const userId = randomUUID(),
  workspaceId = randomUUID(),
  auditId = randomUUID(),
  vendorId = randomUUID(),
  coworkerId = randomUUID();
const actor: SeoActor = {
  owner: { kind: "audit", id: auditId },
  userId,
  workspaceId,
  organizationId: null,
};
const env = getEnv(),
  previousExecutor = env.SEO_ANALYSIS_EXECUTOR,
  previousDispatch = env.SEO_ANALYSIS_DISPATCH_ENABLED;
let pageId: string, secondPageId: string;
function request(kind: "page_check" | "audit_lite" = "page_check") {
  return requestSeoAnalysisSchema.parse({
    kind,
    pageIds: [pageId],
    countryCode: "US",
    languageCode: "en",
    maxProviderCalls: 0,
    idempotencyKey: randomUUID(),
  });
}
function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
describe.skipIf(!enabled)("concurrent SEO checks per audit", () => {
  beforeAll(async () => {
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
        name: "SEO credit owner",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        workspace: { create: { id: workspaceId } },
      },
    });
    await prisma.seoAudit.create({
      data: { id: auditId, workspaceId, createdById: userId, name: "Credits" },
    });
    await prisma.vendor.create({
      data: { id: vendorId, slug: vendorId, name: "SEO credit vendor" },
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
        url: "https://example.test/credits",
        relationship: "primary",
      })
    ).id;
    secondPageId = (
      await addProjectSeoPage(actor, {
        url: "https://example.test/credits/second",
        relationship: "related",
      })
    ).id;
  });
  beforeEach(async () => {
    await prisma.task.deleteMany({ where: { workspaceId } });
    await prisma.taskSchedule.deleteMany({ where: { workspaceId } });
    await prisma.projectSeoAnalysis.deleteMany({ where: { auditId } });
  });
  afterAll(async () => {
    env.SEO_ANALYSIS_EXECUTOR = previousExecutor;
    env.SEO_ANALYSIS_DISPATCH_ENABLED = previousDispatch;
    await prisma.task.deleteMany({ where: { workspaceId } });
    await prisma.workspace.delete({ where: { id: workspaceId } });
    await prisma.user.delete({ where: { id: userId } });
    await prisma.coworker.deleteMany({ where: { vendorId } });
    await prisma.vendor.delete({ where: { id: vendorId } });
  });
  it("prevents reopening an archived check and restores its analysis history", async () => {
    const saved = await createSeoAudit(actor, {
      name: "One-off check",
      firstPage: {
        url: "https://example.test/one-off",
        relationship: "primary",
      },
    });
    const id = saved.auditId!;
    const savedActor: SeoActor = { ...actor, owner: { kind: "audit", id } };
    const start = () =>
      requestProjectSeoAnalysis(savedActor, {
        ...request(),
        pageIds: [saved.pages[0].id],
      });
    const run = await start();
    await expect(setSeoAuditArchived(actor, id, true)).rejects.toMatchObject({
      status: 409,
      cause: { kind: CORE_API_ERROR_KINDS.SEO_AUDIT_ACTIVE_CHECK },
    });
    const taskId = run.taskId!;
    await prisma.task.update({
      where: { id: taskId },
      data: { status: "COMPLETED" },
    });
    await setSeoAuditArchived(actor, id, true);
    await expect(start()).rejects.toMatchObject({ status: 404 });
    await expect(
      prisma.$transaction((tx) =>
        applyGuardedTaskStatusUpdate({
          tx,
          taskId,
          expectedStatus: "COMPLETED",
          eventStatus: "READY",
        }),
      ),
    ).rejects.toMatchObject({ status: 404 });
    expect(
      await prisma.task.findUnique({ where: { id: taskId } }),
    ).toMatchObject({ status: "COMPLETED", archivedAt: expect.any(Date) });
    await setSeoAuditArchived(actor, id, false);
    expect((await getProjectSeoWorkspace(savedActor)).analyses).toMatchObject([
      { id: run.id, taskId },
    ]);
  });

  it("protects a paused monitor until it ends and ignores schedules for other audits", async () => {
    const saved = await createSeoAudit(actor, {
      name: "Paused checks",
      firstPage: {
        url: "https://example.test/paused",
        relationship: "primary",
      },
    });
    const id = saved.auditId!;
    const vars = {
      isAuthenticated: true,
      networkScope: testNetworkScope(),
      authContext: {
        actor: "user" as const,
        userId,
        organizationId: null,
        role: "user",
      },
      workspaceContext: { workspaceId, userId, organizationId: null },
    };
    const rule = {
      expr: "0 9 * * *",
      timezone: "UTC",
      endsMode: "AFTER" as const,
      targetRunCount: 2,
    };
    await createProjectSeoMonitor(vars, actor, {
      operationId: randomUUID(),
      rule,
      analysis: request(),
    });
    const monitor = await createProjectSeoMonitor(
      vars,
      { ...actor, owner: { kind: "audit", id } },
      {
        operationId: randomUUID(),
        rule,
        analysis: { ...request(), pageIds: [saved.pages[0].id] },
      },
    );
    await prisma.taskSchedule.update({
      where: { id: monitor.id },
      data: { state: "PAUSED", nextRunAt: null },
    });
    await expect(setSeoAuditArchived(actor, id, true)).rejects.toMatchObject({
      status: 409,
      cause: { kind: CORE_API_ERROR_KINDS.SEO_AUDIT_RESUMABLE_MONITOR },
    });
    await prisma.taskSchedule.update({
      where: { id: monitor.id },
      data: { state: "ENDED" },
    });
    await setSeoAuditArchived(actor, id, true);
    expect(
      await prisma.taskSchedule.findUnique({ where: { id: monitor.id } }),
    ).toMatchObject({ state: "ENDED" });
  });

  it("starts a second user check while the first Task is open", async () => {
    await requestProjectSeoAnalysis(actor, request());
    const second = await requestProjectSeoAnalysis(actor, {
      ...request("audit_lite"),
      pageIds: [secondPageId],
    });
    expect(second.taskId).not.toBeNull();
    expect(await prisma.projectSeoAnalysis.count({ where: { auditId } })).toBe(
      2,
    );
  });
  it("starts a new check while a FAILED Task reopened to READY stays open", async () => {
    const stuck = await requestProjectSeoAnalysis(actor, request());
    await prisma.task.update({
      where: { id: stuck.taskId! },
      data: { status: "FAILED" },
    });
    await prisma.$transaction((tx) =>
      applyGuardedTaskStatusUpdate({
        tx,
        taskId: stuck.taskId!,
        expectedStatus: "FAILED",
        eventStatus: "READY",
      }),
    );
    expect(
      (await requestProjectSeoAnalysis(actor, request("audit_lite"))).id,
    ).not.toBe(stuck.id);
  });
  it("returns an idempotent retry while the same Task is active", async () => {
    const input = request(),
      first = await requestProjectSeoAnalysis(actor, input);
    expect((await requestProjectSeoAnalysis(actor, input)).id).toBe(first.id);
  });
  it.each(["COMPLETED", "FAILED", "CANCELED"] as const)(
    "frees the slot for a %s Task even when analysis status is stale",
    async (status) => {
      const first = await requestProjectSeoAnalysis(actor, request());
      await prisma.task.update({
        where: { id: first.taskId! },
        data: { status },
      });
      expect((await requestProjectSeoAnalysis(actor, request())).id).not.toBe(
        first.id,
      );
    },
  );
  it("does not block another audit in the Workspace", async () => {
    await requestProjectSeoAnalysis(actor, request());
    const audit = await prisma.seoAudit.create({
        data: { workspaceId, createdById: userId, name: "Other" },
      }),
      otherActor: SeoActor = {
        ...actor,
        owner: { kind: "audit", id: audit.id },
      };
    const page = await addProjectSeoPage(otherActor, {
      url: "https://example.test/other",
      relationship: "primary",
    });
    expect(
      (
        await requestProjectSeoAnalysis(otherActor, {
          ...request(),
          pageIds: [page.id],
        })
      ).taskId,
    ).not.toBeNull();
  });
  it.each([
    Prisma.TransactionIsolationLevel.ReadCommitted,
    Prisma.TransactionIsolationLevel.Serializable,
  ])(
    "commits two concurrent user checks after a %s dispatch",
    async (isolationLevel) => {
      const holding = barrier(),
        release = barrier(),
        snapshot = barrier();
      let firstPid: number | undefined, secondPid: number | undefined;
      const first = prisma.$transaction(
        (tx) =>
          requestProjectSeoAnalysisInTransaction(actor, request(), tx, {
            authorize: async (current) => {
              firstPid = (
                await current.$queryRaw<
                  Array<{ pid: number }>
                >`SELECT pg_backend_pid() AS pid`
              )[0].pid;
              holding.resolve();
              await release.promise;
            },
          }),
        { isolationLevel, timeout: 10000 },
      );
      await holding.promise;
      const input = request("audit_lite");
      let attempt = 0;
      const second = serializableTransaction(async (tx) => {
        secondPid ??= (
          await tx.$queryRaw<
            Array<{ pid: number }>
          >`SELECT pg_backend_pid() AS pid`
        )[0].pid;
        await tx.$queryRaw`SELECT id FROM ${sharedTable("seo_audit")} WHERE id=${auditId}::uuid`;
        if (attempt++ === 0) snapshot.resolve();
        return requestProjectSeoAnalysisInTransaction(actor, input, tx);
      }, "Retry check");
      await snapshot.promise;
      release.resolve();
      const results = await Promise.allSettled([first, second]);
      expect(firstPid).not.toBe(secondPid);
      expect(results.map((result) => result.status)).toEqual([
        "fulfilled",
        "fulfilled",
      ]);
      expect(
        await prisma.projectSeoAnalysis.count({ where: { auditId } }),
      ).toBe(2);
    },
  );
  it("releases a monitor backlog one Run at a time without rolling back its first Task", async () => {
    const vars = {
      isAuthenticated: true,
      networkScope: testNetworkScope(),
      authContext: {
        actor: "user" as const,
        userId,
        organizationId: null,
        role: "user",
      },
      workspaceContext: { workspaceId, userId, organizationId: null },
    };
    const monitor = await createProjectSeoMonitor(vars, actor, {
      operationId: randomUUID(),
      rule: {
        expr: "0 9 * * *",
        timezone: "UTC",
        endsMode: "AFTER",
        targetRunCount: 2,
      },
      analysis: request(),
    });
    const runs = await prisma.taskScheduleRun.findMany({
      where: { scheduleId: monitor.id },
      orderBy: { effectiveScheduledAt: "asc" },
    });
    expect(runs).toHaveLength(2);
    const day = 86400000;
    for (const [index, run] of runs.entries()) {
      const at = new Date(Date.now() - (2 - index) * day);
      await prisma.taskScheduleRun.update({
        where: { id: run.id },
        data: { originalScheduledAt: at, effectiveScheduledAt: at },
      });
    }
    await prisma.taskSchedule.update({
      where: { id: monitor.id },
      data: { nextRunAt: new Date(Date.now() - 2 * day) },
    });
    const tick = () =>
      taskScheduleReleaseService.releaseDueSchedules({
        abortSignal: new AbortController().signal,
        deadlineMs: Date.now() + 10000,
        shouldContinue: () => true,
      });
    expect((await tick()).released).toBe(1);
    const released = await prisma.taskScheduleRun.findUniqueOrThrow({
      where: { id: runs[0].id },
    });
    expect(released.state).toBe("RELEASED");
    expect((await tick()).released).toBe(0);
    expect(
      (
        await prisma.taskScheduleRun.findUniqueOrThrow({
          where: { id: runs[1].id },
        })
      ).state,
    ).toBe("PLANNED");
    expect(
      (
        await prisma.taskScheduleRun.findUniqueOrThrow({
          where: { id: runs[0].id },
        })
      ).releasedTaskId,
    ).toBe(released.releasedTaskId);
    await prisma.task.update({
      where: { id: released.releasedTaskId! },
      data: { status: "COMPLETED" },
    });
    expect((await tick()).released).toBe(1);
    expect(
      (
        await prisma.taskSchedule.findUniqueOrThrow({
          where: { id: monitor.id },
        })
      ).state,
    ).toBe("ENDED");
  });
  const leaseExpired = (taskId: string) =>
    prisma.task.update({
      where: { id: taskId },
      data: { updatedAt: new Date(Date.now() - SEO_SLOT_LEASE_MS - 60000) },
    });
  it.each(["Asia/Tokyo", "America/New_York"])(
    "measures the lease in UTC under the session time zone %s",
    async (zone) => {
      const open = await requestProjectSeoAnalysis(actor, request());
      const slot = () =>
        prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT set_config('TimeZone', ${zone}, true)`;
          await requireSeoDispatchSlot(tx, actor, { humanOneOff: false });
        });
      await expect(slot()).rejects.toMatchObject({
        status: 409,
        cause: { kind: CORE_API_ERROR_KINDS.SEO_AUDIT_ACTIVE_CHECK },
      });
      await leaseExpired(open.taskId!);
      await expect(slot()).resolves.toBeUndefined();
    },
  );
  it("makes a Soko Bot check wait for an open check within its lease", async () => {
    await requestProjectSeoAnalysis(actor, request());
    await expect(
      requestProjectSeoAnalysis(
        { ...actor, sokoBotId: randomUUID() },
        request("audit_lite"),
      ),
    ).rejects.toMatchObject({
      status: 409,
      cause: { kind: CORE_API_ERROR_KINDS.SEO_AUDIT_ACTIVE_CHECK },
    });
  });
  it("refuses to reopen a monitor Task while another check is open within its lease", async () => {
    const monitor = await createProjectSeoMonitor(
      {
        isAuthenticated: true,
        networkScope: testNetworkScope(),
        authContext: {
          actor: "user" as const,
          userId,
          organizationId: null,
          role: "user",
        },
        workspaceContext: { workspaceId, userId, organizationId: null },
      },
      actor,
      {
        operationId: randomUUID(),
        rule: {
          expr: "0 9 * * *",
          timezone: "UTC",
          endsMode: "AFTER",
          targetRunCount: 1,
        },
        analysis: request(),
      },
    );
    const due = new Date(Date.now() - 60000);
    await prisma.taskScheduleRun.updateMany({
      where: { scheduleId: monitor.id },
      data: { originalScheduledAt: due, effectiveScheduledAt: due },
    });
    await prisma.taskSchedule.update({
      where: { id: monitor.id },
      data: { nextRunAt: due },
    });
    await taskScheduleReleaseService.releaseDueSchedules({
      abortSignal: new AbortController().signal,
      deadlineMs: Date.now() + 10000,
      shouldContinue: () => true,
    });
    const { releasedTaskId } = await prisma.taskScheduleRun.findFirstOrThrow({
      where: { scheduleId: monitor.id },
    });
    await prisma.task.update({
      where: { id: releasedTaskId! },
      data: { status: "FAILED" },
    });
    const open = await requestProjectSeoAnalysis(actor, request());
    const reopen = () =>
      prisma.$transaction((tx) =>
        applyGuardedTaskStatusUpdate({
          tx,
          taskId: releasedTaskId!,
          expectedStatus: "FAILED",
          eventStatus: "READY",
        }),
      );
    await expect(reopen()).rejects.toMatchObject({
      status: 409,
      cause: { kind: CORE_API_ERROR_KINDS.SEO_AUDIT_ACTIVE_CHECK },
    });
    await leaseExpired(open.taskId!);
    await reopen();
    expect(
      (await prisma.task.findUniqueOrThrow({ where: { id: releasedTaskId! } }))
        .status,
    ).toBe("READY");
  });
  it("refuses to reopen an automated check's Task while another check is open within its lease", async () => {
    // A CMO rankings check: no schedule and no Soko Bot on its Task.
    const automated = await requestProjectSeoAnalysis(
      { ...actor, automated: true },
      request(),
    );
    await prisma.task.update({
      where: { id: automated.taskId! },
      data: { status: "FAILED" },
    });
    const open = await requestProjectSeoAnalysis(actor, request());
    const reopen = () =>
      prisma.$transaction((tx) =>
        applyGuardedTaskStatusUpdate({
          tx,
          taskId: automated.taskId!,
          expectedStatus: "FAILED",
          eventStatus: "READY",
        }),
      );
    await expect(reopen()).rejects.toMatchObject({
      status: 409,
      cause: { kind: CORE_API_ERROR_KINDS.SEO_AUDIT_ACTIVE_CHECK },
    });
    await leaseExpired(open.taskId!);
    await reopen();
    // The stored mark stays out of the approved request the Task start compares.
    const task = await prisma.task.findUniqueOrThrow({
      where: { id: automated.taskId! },
    });
    await expect(
      prisma.$transaction((tx) => requireSeoTaskStartBalance(tx, task)),
    ).resolves.toBeUndefined();
  });
  it("releases a monitor Run past an open check whose Task left its lease", async () => {
    const stuck = await requestProjectSeoAnalysis(actor, request());
    await prisma.task.update({
      where: { id: stuck.taskId! },
      data: { updatedAt: new Date(Date.now() - SEO_SLOT_LEASE_MS - 60000) },
    });
    const monitor = await createProjectSeoMonitor(
      {
        isAuthenticated: true,
        networkScope: testNetworkScope(),
        authContext: {
          actor: "user" as const,
          userId,
          organizationId: null,
          role: "user",
        },
        workspaceContext: { workspaceId, userId, organizationId: null },
      },
      actor,
      {
        operationId: randomUUID(),
        rule: {
          expr: "0 9 * * *",
          timezone: "UTC",
          endsMode: "AFTER",
          targetRunCount: 1,
        },
        analysis: request(),
      },
    );
    const due = new Date(Date.now() - 60000);
    await prisma.taskScheduleRun.updateMany({
      where: { scheduleId: monitor.id },
      data: { originalScheduledAt: due, effectiveScheduledAt: due },
    });
    await prisma.taskSchedule.update({
      where: { id: monitor.id },
      data: { nextRunAt: due },
    });
    const result = await taskScheduleReleaseService.releaseDueSchedules({
      abortSignal: new AbortController().signal,
      deadlineMs: Date.now() + 10000,
      shouldContinue: () => true,
    });
    expect(result.released).toBe(1);
  });
  it("restores an archived waiting check while another check is open", async () => {
    const earlier = await requestProjectSeoAnalysis(actor, request());
    await prisma.task.update({
      where: { id: earlier.taskId! },
      data: { archivedAt: new Date() },
    });
    const current = await requestProjectSeoAnalysis(actor, request());
    const archived = await prisma.task.findUniqueOrThrow({
      where: { id: earlier.taskId! },
    });
    await prisma.$transaction((tx) =>
      restoreTaskRecord(tx, archived, { kind: "user", userId }),
    );
    expect(current.taskId).not.toBeNull();
    expect(
      await prisma.task.findUniqueOrThrow({ where: { id: earlier.taskId! } }),
    ).toMatchObject({ archivedAt: null, status: "DRAFT" });
  });
  it.each(["COMPLETED", "CANCELED", "FAILED"] as const)(
    "reopens a %s check while another check is open",
    async (status) => {
      const earlier = await requestProjectSeoAnalysis(actor, request());
      await prisma.task.update({
        where: { id: earlier.taskId! },
        data: { status },
      });
      await requestProjectSeoAnalysis(actor, request());
      await prisma.$transaction((tx) =>
        applyGuardedTaskStatusUpdate({
          tx,
          taskId: earlier.taskId!,
          expectedStatus: status,
          eventStatus: "READY",
        }),
      );
      expect(
        (
          await prisma.task.findUniqueOrThrow({
            where: { id: earlier.taskId! },
          })
        ).status,
      ).toBe("READY");
    },
  );
  const reopenCanceled = (taskId: string) =>
    prisma.$transaction((tx) =>
      applyGuardedTaskStatusUpdate({
        tx,
        taskId,
        expectedStatus: "CANCELED",
        eventStatus: "READY",
      }),
    );
  async function activeCheckOf(analysisId: string) {
    const workspace = await getProjectSeoWorkspace(
      actor,
      {},
      { includeActiveCheck: true },
    );
    return {
      active: workspace.activeCheck,
      row: await prisma.projectSeoAnalysis.findUniqueOrThrow({
        where: { id: analysisId },
      }),
    };
  }
  it("reopens a check the ended-Task sweep failed before any report", async () => {
    const check = await requestProjectSeoAnalysis(actor, request());
    await prisma.task.update({
      where: { id: check.taskId! },
      data: { status: "CANCELED" },
    });
    expect(await failSeoAnalysesOfEndedTasks()).toBe(1);
    expect(
      await prisma.projectSeoAnalysis.findUniqueOrThrow({
        where: { id: check.id },
      }),
    ).toMatchObject({
      status: "failed",
      failureReason: SEO_TASK_ENDED_WITHOUT_RESULT,
    });
    await reopenCanceled(check.taskId!);
    const { active, row } = await activeCheckOf(check.id);
    expect(row).toMatchObject({ status: "requested", failureReason: null });
    expect(active).toMatchObject({
      analysisId: check.id,
      status: "requested",
      needsAttention: false,
    });
  });
  it("keeps a rejected report failed when its Task reopens", async () => {
    const check = await requestProjectSeoAnalysis(actor, request());
    await prisma.task.update({
      where: { id: check.taskId! },
      data: { status: "CANCELED" },
    });
    await prisma.projectSeoAnalysis.update({
      where: { id: check.id },
      data: { status: "failed", failureReason: SEO_REPORT_IMPORT_REJECTED },
    });
    await reopenCanceled(check.taskId!);
    const { active, row } = await activeCheckOf(check.id);
    expect(row).toMatchObject({
      status: "failed",
      failureReason: SEO_REPORT_IMPORT_REJECTED,
    });
    expect(active).toMatchObject({ status: "failed", needsAttention: true });
  });
  it("does not fail a check whose Task reopens while the sweep runs", async () => {
    const check = await requestProjectSeoAnalysis(actor, request());
    await prisma.task.update({
      where: { id: check.taskId! },
      data: { status: "CANCELED" },
    });
    let sweep: Promise<number> | undefined;
    await prisma.$transaction(
      async (tx) => {
        await applyGuardedTaskStatusUpdate({
          tx,
          taskId: check.taskId!,
          expectedStatus: "CANCELED",
          eventStatus: "READY",
        });
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`
          SELECT pg_backend_pid() AS pid
        `;
        let done = false;
        sweep = failSeoAnalysesOfEndedTasks().finally(() => {
          done = true;
        });
        // The sweep skips this reopen's locked Task row, or finishes against the old status.
        const until = performance.now() + 5_000;
        let waiting = false;
        while (!waiting && !done && performance.now() < until) {
          const [{ blocked }] = await prisma.$queryRaw<{ blocked: boolean }[]>`
            SELECT EXISTS (
              SELECT 1 FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))
            ) AS blocked
          `;
          waiting = blocked;
        }
      },
      { timeout: 10_000 },
    );
    expect(await sweep).toBe(0);
    const { row } = await activeCheckOf(check.id);
    expect(row).toMatchObject({ status: "requested", failureReason: null });
  });
  /** Whether the sweep finishes before any backend waits on `holderPid`. */
  async function sweepWithoutWaitingOn(holderPid: number) {
    let done = false;
    const sweep = failSeoAnalysesOfEndedTasks().finally(() => {
      done = true;
    });
    const until = performance.now() + 5_000;
    let waiting = false;
    while (!waiting && !done && performance.now() < until) {
      const [{ blocked }] = await prisma.$queryRaw<{ blocked: boolean }[]>`
        SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE ${holderPid}::int = ANY(pg_blocking_pids(pid))
        ) AS blocked
      `;
      waiting = blocked;
    }
    return { waiting, sweep };
  }
  it("skips a Task that Audit archive holds and settles it on the next run", async () => {
    // "a" sorts first in the database collation and comes first in the heap; "B" sorts first bytewise, as archive locks.
    const ids = [`seo-sweep-a-${randomUUID()}`, `seo-sweep-B-${randomUUID()}`];
    for (const [index, status] of (["CANCELED", "FAILED"] as const).entries()) {
      const check = await requestProjectSeoAnalysis(actor, request());
      await prisma.task.update({
        where: { id: check.taskId! },
        data: { id: ids[index], status },
      });
      await prisma.projectSeoAnalysis.update({
        where: { id: check.id },
        data: { taskId: ids[index] },
      });
    }
    let run: Awaited<ReturnType<typeof sweepWithoutWaitingOn>> | undefined;
    await prisma.$transaction(
      async (tx) => {
        // Archive holds its first Task in `lockTaskRows` order while the sweep runs.
        await lockTaskRows(tx, [ids[1]]);
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`
          SELECT pg_backend_pid() AS pid
        `;
        run = await sweepWithoutWaitingOn(pid);
        expect(run.waiting).toBe(false);
        expect(await run.sweep).toBe(1);
        await lockTaskRows(tx, ids);
      },
      { timeout: 10_000 },
    );
    await run?.sweep;
    expect(await failSeoAnalysesOfEndedTasks()).toBe(1);
  });
  it("skips a check whose analysis row another writer holds", async () => {
    const check = await requestProjectSeoAnalysis(actor, request());
    await prisma.task.update({
      where: { id: check.taskId! },
      data: { status: "CANCELED" },
    });
    let run: Awaited<ReturnType<typeof sweepWithoutWaitingOn>> | undefined;
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM ${sharedTable("project_seo_analysis")} WHERE id = ${check.id}::uuid FOR UPDATE
        `;
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`
          SELECT pg_backend_pid() AS pid
        `;
        run = await sweepWithoutWaitingOn(pid);
        expect(run.waiting).toBe(false);
        expect(await run.sweep).toBe(0);
      },
      { timeout: 10_000 },
    );
    await run?.sweep;
    expect(await failSeoAnalysesOfEndedTasks()).toBe(1);
  });
  it("skips a Task that native archive holds while it waits for a sub-task", async () => {
    // The failed leaf sorts before its canceled root bytewise; archive locks the root first, then each level below.
    const tree = [
      [`seo-nested-z-${randomUUID()}`, "CANCELED"],
      [`seo-nested-m-${randomUUID()}`, "COMPLETED"],
      [`seo-nested-A-${randomUUID()}`, "FAILED"],
    ] as const;
    for (const [id, status] of tree) {
      const check = await requestProjectSeoAnalysis(actor, request());
      await prisma.task.update({
        where: { id: check.taskId! },
        data: { id, status },
      });
      await prisma.projectSeoAnalysis.update({
        where: { id: check.id },
        data: { taskId: id },
      });
    }
    const [root, bridge, leaf] = tree.map(([id]) => id);
    const auth = {
      source: "session" as const,
      actor: "user" as const,
      userId,
      role: "user" as const,
      organizationId: null,
    };
    for (const [taskId, parentTaskId] of [
      [bridge, root],
      [leaf, bridge],
    ])
      await serializableTransaction(
        (tx) => moveTask(tx, auth, { taskId, parentTaskId }),
        "Move Task",
      );
    const held = barrier(),
      release = barrier(),
      archiving = barrier();
    let blockerPid = 0,
      archivePid = 0;
    const blocker = prisma.$transaction(
      async (tx) => {
        await lockTaskRows(tx, [bridge]);
        [{ pid: blockerPid }] = await tx.$queryRaw<{ pid: number }[]>`
          SELECT pg_backend_pid() AS pid
        `;
        held.resolve();
        await release.promise;
      },
      { timeout: 10_000 },
    );
    await held.promise;
    const archive = retriedTransaction(async (tx) => {
      [{ pid: archivePid }] = await tx.$queryRaw<{ pid: number }[]>`
        SELECT pg_backend_pid() AS pid
      `;
      archiving.resolve();
      return archiveTaskRecord(
        tx,
        await tx.task.findUniqueOrThrow({ where: { id: root } }),
      );
    }, "Archive Task");
    let run: Awaited<ReturnType<typeof sweepWithoutWaitingOn>> | undefined;
    try {
      await archiving.promise;
      // Archive holds the root and waits for the sub-task the blocker holds.
      const until = performance.now() + 5_000;
      let archiveWaits = false;
      while (!archiveWaits && performance.now() < until) {
        const [{ blocked }] = await prisma.$queryRaw<{ blocked: boolean }[]>`
          SELECT ${blockerPid}::int = ANY(pg_blocking_pids(${archivePid}::int)) AS blocked
        `;
        archiveWaits = blocked;
      }
      expect(archiveWaits).toBe(true);
      run = await sweepWithoutWaitingOn(archivePid);
    } finally {
      release.resolve();
      await blocker;
    }
    const [swept, archived] = await Promise.allSettled([run.sweep, archive]);
    expect(run.waiting).toBe(false);
    expect(swept).toEqual({ status: "fulfilled", value: 1 });
    expect(archived).toMatchObject({ status: "fulfilled" });
    expect(await failSeoAnalysesOfEndedTasks()).toBe(1);
    expect(
      await prisma.task.count({
        where: { id: { in: [root, bridge, leaf] }, archivedAt: { not: null } },
      }),
    ).toBe(3);
    expect(
      await prisma.projectSeoAnalysis.count({
        where: { taskId: { in: [root, leaf] }, status: "requested" },
      }),
    ).toBe(0);
  });
  it.each(["debit deletion", "account deletion"])(
    "does not wait on a %s that holds Task History rows",
    async (writer) => {
      // Seeded Z, A, M: the old sweep wrote Z then A, and its History trigger locked them in that order.
      const tasks = new Map<string, { id: string; analysisId: string }>();
      for (const [name, status] of [
        ["Z", "CANCELED"],
        ["A", "FAILED"],
        ["M", "COMPLETED"],
      ] as const) {
        const check = await requestProjectSeoAnalysis(actor, request());
        const id = `seo-history-${name}-${randomUUID()}`;
        await prisma.task.update({
          where: { id: check.taskId! },
          data: { id, status },
        });
        await prisma.projectSeoAnalysis.update({
          where: { id: check.id },
          data: { taskId: id },
        });
        tasks.set(name, { id, analysisId: check.id });
      }
      const payer = randomUUID();
      // Account deletion removes the user first; its debits then go in `applyUserRules`.
      if (writer === "account deletion")
        await prisma.user.create({
          data: {
            id: payer,
            name: "SEO History payer",
            email: `${payer}@example.test`,
            emailVerified: true,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        });
      // The writer's event triggers lock History A, M, Z in this order.
      for (const name of ["A", "M", "Z"]) {
        const taskId = tasks.get(name)!.id;
        const eventId = randomUUID();
        if (writer === "debit deletion") {
          const debitId = randomUUID();
          await prisma.$transaction([
            prisma.$executeRaw`SET LOCAL session_replication_role = replica`,
            prisma.$executeRaw`
            INSERT INTO ${netTable("mainnet", "Transaction")} (id, amount, "updatedAt", "userId") VALUES (${debitId}, -1, now(), ${payer})
          `,
          ]);
          await prisma.$executeRaw`
          INSERT INTO ${sharedTable("taskEvent")} (id, "updatedAt", "taskId", cents, network)
          VALUES (${eventId}, now(), ${taskId}, 1, 'mainnet')
        `;
          await prisma.$executeRaw`
          INSERT INTO ${netTable("mainnet", "task_event_charge")} ("taskEventId", network, "transactionId") VALUES (${eventId}, 'mainnet', ${debitId})
        `;
        } else {
          await prisma.$executeRaw`
          INSERT INTO ${sharedTable("taskEvent")} (id, "updatedAt", "taskId", "userId", comment)
          VALUES (${eventId}, now(), ${taskId}, ${payer}, 'Comment')
        `;
        }
      }
      const gateHeld = barrier(),
        release = barrier(),
        writing = barrier();
      let gatePid = 0,
        writerPid = 0;
      const gate = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`
          SELECT id FROM ${sharedTable("history")} WHERE kind = 'TASK' AND "entityId" = ${tasks.get("M")!.id} FOR NO KEY UPDATE
        `;
          [{ pid: gatePid }] = await tx.$queryRaw<{ pid: number }[]>`
          SELECT pg_backend_pid() AS pid
        `;
          gateHeld.resolve();
          await release.promise;
        },
        { timeout: 10_000 },
      );
      await gateHeld.promise;
      const deletion = prisma.$transaction(
        async (tx) => {
          [{ pid: writerPid }] = await tx.$queryRaw<{ pid: number }[]>`
          SELECT pg_backend_pid() AS pid
        `;
          writing.resolve();
          if (writer === "debit deletion")
            await applyUserRules(tx, payer, {
              taskIds: [],
              taskEventIds: [],
              projectIds: [],
              sokoBotIds: [],
            });
          else
            await tx.$executeRaw`DELETE FROM ${sharedTable("user")} WHERE id = ${payer}`;
        },
        { timeout: 10_000 },
      );
      let run: Awaited<ReturnType<typeof sweepWithoutWaitingOn>> | undefined;
      try {
        await writing.promise;
        // The writer holds History A and waits for the gate on History M.
        const until = performance.now() + 5_000;
        let writerWaits = false;
        while (!writerWaits && performance.now() < until) {
          const [{ blocked }] = await prisma.$queryRaw<{ blocked: boolean }[]>`
          SELECT ${gatePid}::int = ANY(pg_blocking_pids(${writerPid}::int)) AS blocked
        `;
          writerWaits = blocked;
        }
        expect(writerWaits).toBe(true);
        run = await sweepWithoutWaitingOn(writerPid);
      } finally {
        release.resolve();
        await gate;
      }
      const [swept, deleted] = await Promise.allSettled([run.sweep, deletion]);
      await prisma.$executeRaw`DELETE FROM ${netTable("mainnet", "Transaction")} WHERE "userId" = ${payer}`;
      await prisma.user.deleteMany({ where: { id: payer } });
      expect(run.waiting).toBe(false);
      expect(swept).toEqual({ status: "fulfilled", value: 2 });
      expect(deleted).toMatchObject({ status: "fulfilled" });
      expect(
        await prisma.projectSeoAnalysis.count({
          where: {
            id: {
              in: [tasks.get("A")!.analysisId, tasks.get("Z")!.analysisId],
            },
            status: "failed",
          },
        }),
      ).toBe(2);
    },
    15_000,
  );
  it("revives a check when a reopen read before the sweep failed it", async () => {
    const check = await requestProjectSeoAnalysis(actor, request());
    await prisma.task.update({
      where: { id: check.taskId! },
      data: { status: "CANCELED" },
    });
    const snapshot = barrier(),
      swept = barrier();
    let attempts = 0;
    const reopen = serializableTransaction(async (tx) => {
      await tx.$queryRaw`SELECT 1`;
      if (attempts++ === 0) {
        snapshot.resolve();
        await swept.promise;
      }
      await applyGuardedTaskStatusUpdate({
        tx,
        taskId: check.taskId!,
        expectedStatus: "CANCELED",
        eventStatus: "READY",
      });
    }, "Retry reopen");
    await snapshot.promise;
    expect(await failSeoAnalysesOfEndedTasks()).toBe(1);
    swept.resolve();
    await reopen;
    expect(attempts).toBe(2);
    const { row } = await activeCheckOf(check.id);
    expect(row).toMatchObject({ status: "requested", failureReason: null });
    expect(
      (await prisma.task.findUniqueOrThrow({ where: { id: check.taskId! } }))
        .status,
    ).toBe("READY");
  });
});
