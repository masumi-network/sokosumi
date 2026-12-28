import { randomUUID } from "node:crypto";
import type { z } from "@hono/zod-openapi";
import type { Prisma } from "@sokosumi/database";
import { NEWSLETTER_BETA_ORGANIZATION_SLUG } from "@sokosumi/utils";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { workspaceCalendarQuerySchema } from "@/schemas/workspace-calendar.schema";
import { recordStatements } from "@/test/record-statements";
import {
  cleanScheduleReadersWorld,
  type ScheduleReadersWorld,
  seedScheduleReadersWorld,
} from "@/test-fixtures/schedule-readers-world";

import { parseWorkspaceCalendarQuery, readWorkspaceCalendar } from "./read";
import type { WorkspaceCalendarReadOptions } from "./read-shared";

const FROM = new Date("2026-06-03T00:00:00.000Z");
const TO = new Date("2026-06-08T00:00:00.000Z");
const DAY = 86_400_000;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

describe.runIf(enabled)("Calendar Layer visibility and entry details", () => {
  let world: ScheduleReadersWorld;
  let projectId: string;
  let otherProjectId: string;
  let newsletterId: string;

  beforeAll(async () => {
    world = await seedScheduleReadersWorld(FROM);
    await prisma.organization.update({
      where: { id: world.organizationId },
      data: { slug: NEWSLETTER_BETA_ORGANIZATION_SLUG },
    });
    const { workspaceId } = world;
    projectId = (
      await prisma.project.create({
        data: { workspaceId, name: "Launch project" },
      })
    ).id;
    otherProjectId = (
      await prisma.project.create({
        data: { workspaceId, name: "Other project" },
      })
    ).id;
    newsletterId = (
      await prisma.newsletter.create({
        data: {
          projectId,
          workspaceId,
          name: "Updates",
          senderName: "Calendar team",
          replyTo: "updates@example.test",
          publicSlug: randomUUID(),
        },
      })
    ).id;
  });

  afterAll(async () => {
    if (!world) return;
    await prisma.socialPost.deleteMany({
      where: { workspaceId: world.workspaceId },
    });
    await prisma.newsletter.deleteMany({
      where: { workspaceId: world.workspaceId },
    });
    await cleanScheduleReadersWorld(world, ["mainnet"]);
  });

  function read(
    query: Partial<z.infer<typeof workspaceCalendarQuerySchema>>,
    options?: WorkspaceCalendarReadOptions,
  ) {
    return readWorkspaceCalendar(
      world.workspaceId,
      world.memberId,
      parseWorkspaceCalendarQuery({
        from: FROM.toISOString(),
        to: TO.toISOString(),
        limit: 20,
        scope: "workspace",
        ...query,
      }),
      options,
    );
  }

  function post(input: Partial<Prisma.SocialPostUncheckedCreateInput> = {}) {
    return prisma.socialPost.create({
      data: {
        workspaceId: world.workspaceId,
        projectId,
        creatorUserId: world.memberId,
        provider: "x",
        text: "Release post",
        scheduledAt: FROM,
        status: "SCHEDULED",
        ...input,
      },
    });
  }

  function issue(
    input: Partial<Prisma.NewsletterIssueUncheckedCreateInput> = {},
  ) {
    return prisma.newsletterIssue.create({
      data: {
        workspaceId: world.workspaceId,
        projectId,
        newsletterId,
        publicSlug: randomUUID(),
        subject: "Newsletter",
        status: "SCHEDULED",
        scheduledAt: FROM,
        creatorUserId: world.memberId,
        ...input,
      },
    });
  }

  it("hides scheduled Newsletter issues when the workspace has no Newsletter access", async () => {
    const scheduled = await issue();
    const where = { id: world.organizationId };
    await prisma.organization.update({
      where,
      data: { slug: `calendar-${randomUUID()}` },
    });
    try {
      const result = await read({ types: ["newsletter"] });
      expect(result.items).toEqual([]);
      expect(result.pagination).toMatchObject({ total: 0, nextCursor: null });
    } finally {
      await prisma.organization.update({
        where,
        data: { slug: NEWSLETTER_BETA_ORGANIZATION_SLUG },
      });
      await prisma.newsletterIssue.delete({ where: { id: scheduled.id } });
    }
  });

  it("keeps newsletter issues off the Social Layer and returns scheduled or sent issues with their author", async () => {
    const scheduled = await issue({ sentAt: new Date(FROM.getTime() + DAY) });
    const sentAt = new Date(FROM.getTime() + 2 * DAY);
    const sent = await issue({
      scheduledAt: null,
      sentAt,
      status: "SENT",
      creatorUserId: world.otherId,
    });
    const canceled = await issue({ status: "CANCELED" });
    const draft = await issue({ status: "DRAFT" });
    try {
      const both = await read({
        types: ["newsletter"],
        includeSocialPosts: "true",
      });
      expect(both.pagination.total).toBe(2);
      expect(both.items).toMatchObject([
        {
          issueId: scheduled.id,
          scheduledAt: FROM.toISOString(),
          person: { id: world.memberId },
        },
        {
          issueId: sent.id,
          scheduledAt: sentAt.toISOString(),
          person: { id: world.otherId },
        },
      ]);
      expect(
        (await read({ types: ["newsletter"], scope: "owned" })).items,
      ).toMatchObject([{ issueId: scheduled.id }]);
      expect(
        (await read({ types: ["newsletter"], agendaOnly: "true" })).items,
      ).toMatchObject([{ issueId: scheduled.id }]);
      expect((await read({ types: ["social"] })).items).toEqual([]);
      expect(
        (await read({ types: ["newsletter"] }, { projectId: otherProjectId }))
          .items,
      ).toEqual([]);
    } finally {
      await prisma.newsletterIssue.deleteMany({
        where: { id: { in: [scheduled.id, sent.id, canceled.id, draft.id] } },
      });
    }
  });

  it("returns quote state, thread progress and the latest attempt without provider errors", async () => {
    const connection = await prisma.projectSocialConnection.create({
      data: {
        projectId,
        provider: "x",
        externalAccountId: randomUUID(),
        composioConnectedAccountId: randomUUID(),
        connectorUserId: world.memberId,
        externalHandle: "team",
        status: "ACTIVE",
      },
    });
    const target = await post({ scheduledAt: TO });
    const failed = await post({
      status: "FAILED",
      scheduledByUserId: world.otherId,
      publishedExternalId: "1907",
      quotedPostId: target.id,
      needsAttentionReason: "The post it quotes failed",
      socialConnectionId: connection.id,
      lastError: "Provider says duplicate",
    });
    const waiting = await post({
      quotedPostId: target.id,
      socialConnectionId: connection.id,
    });
    try {
      await prisma.socialPostThreadPart.createMany({
        data: [
          {
            postId: failed.id,
            position: 2,
            text: "Second",
            error: "Provider says duplicate",
          },
          { postId: failed.id, position: 3, text: "Third" },
        ],
      });
      await prisma.socialPostPublishAttempt.createMany({
        data: [
          {
            socialPostId: failed.id,
            attempt: 1,
            trigger: "scheduler",
            outcome: "failed_transient",
            errorKind: "timeout",
          },
          {
            socialPostId: failed.id,
            attempt: 2,
            trigger: "scheduler",
            outcome: "failed_permanent",
            errorKind: "rejected",
            providerOutcome: "Provider says duplicate",
          },
        ],
      });
      const result = await read({ types: ["social"] });
      expect(result.items).toMatchObject([
        {
          postId: failed.id,
          externalHandle: "team",
          quotedPostId: target.id,
          needsAttentionReason: "The post it quotes failed",
          threadPartCount: 3,
          publishedThreadPartCount: 1,
          failedThreadPartPosition: 2,
          partiallyPublished: true,
          lastAttempt: { outcome: "failed_permanent", errorKind: "rejected" },
        },
        {
          postId: waiting.id,
          waitingForQuotedPost: true,
          avatarUrl: null,
          scheduledByName: null,
          attachmentCount: 0,
          previewMedia: null,
          projectName: "Launch project",
        },
      ]);
      expect(JSON.stringify(result.items)).not.toContain(
        "Provider says duplicate",
      );
      const agenda = await read({ types: ["social"], agendaOnly: "true" });
      expect(agenda.items).toMatchObject([{ postId: waiting.id }]);
    } finally {
      await prisma.socialPost.deleteMany({
        where: { id: { in: [waiting.id, failed.id] } },
      });
      await prisma.socialPost.delete({ where: { id: target.id } });
      await prisma.projectSocialConnection.delete({
        where: { id: connection.id },
      });
    }
  });

  it("limits Social posts by ownership, Project, source, range, status and legacy opt-in", async () => {
    const inputs = [
      {
        scheduledByUserId: world.memberId,
        media: [
          {
            pathname: "drive/launch.png",
            fileUrl: "https://example.test/launch.png",
            name: "launch.png",
            size: 100,
            mimeType: "image/png",
            kind: "image",
          },
        ],
      },
      { scheduledByUserId: world.otherId, status: "NEEDS_APPROVAL" },
      {
        scheduledByUserId: world.memberId,
        projectId: otherProjectId,
        status: "PUBLISHING",
      },
      { scheduledByUserId: world.memberId, status: "DRAFT" },
      { scheduledByUserId: world.memberId, scheduledAt: TO },
    ] satisfies Partial<Prisma.SocialPostUncheckedCreateInput>[];
    const posts = [];
    for (const input of inputs) posts.push(await post(input));
    try {
      expect((await read({})).items).toEqual([]);
      expect((await read({ types: ["social"] })).items[0]).toMatchObject({
        attachmentCount: 1,
        previewMedia: {
          fileUrl: "https://example.test/launch.png",
          kind: "image",
        },
      });
      expect(
        (
          await read({ includeSocialPosts: "true", agendaOnly: "true" })
        ).items.map(({ id }) => id),
      ).toEqual(posts.slice(0, 3).map(({ id }) => `social:${id}`));
      expect(
        (
          await read({ types: ["social"], scope: "owned" }, { projectId })
        ).items.map(({ id }) => id),
      ).toEqual([`social:${posts[0]?.id}`]);
      expect(
        (
          await read(
            { types: ["social"] },
            { sourceId: `workspace:${world.workspaceId}` },
          )
        ).items,
      ).toEqual([]);
      expect(
        (await read({ types: ["social"], includeSocialPosts: "false" }))
          .pagination.total,
      ).toBe(3);
      // Force the SQL count query (rows > limit) and verify page + total match.
      const paged = await read({
        types: ["social"],
        agendaOnly: "true",
        limit: 1,
      });
      expect(paged.items).toHaveLength(1);
      expect(paged.pagination.total).toBe(3);
      expect(paged.pagination.nextCursor).not.toBeNull();
    } finally {
      await prisma.socialPost.deleteMany({
        where: { id: { in: posts.map(({ id }) => id) } },
      });
    }
  });

  it("extends browsing only for the selected Layer's eligible far-future plans", async () => {
    vi.setSystemTime(new Date("2026-01-01T12:00:00.000Z"));
    const far = new Date("2026-06-10T09:00:00.000Z");
    const range = {
      from: "2026-06-01T00:00:00.000Z",
      to: "2026-07-06T00:00:00.000Z",
    };
    const scheduled = await post({ scheduledAt: far, status: "PUBLISHING" });
    const canceled = await post({
      scheduledAt: new Date("2026-07-10T09:00:00.000Z"),
      status: "CANCELED",
    });
    const july = await issue({
      scheduledAt: new Date("2026-07-10T09:00:00.000Z"),
    });
    try {
      expect((await read({ ...range, types: ["social"] })).items).toMatchObject(
        [{ postId: scheduled.id }],
      );
      await expect(
        read({ ...range, types: ["social"], to: "2026-07-20T00:00:00.000Z" }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        read({ ...range, types: ["social"] }, { projectId: otherProjectId }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(read({ ...range, types: ["tasks"] })).rejects.toMatchObject({
        status: 400,
      });
      expect(
        (
          await read({
            ...range,
            types: ["newsletter"],
            to: "2026-07-15T00:00:00.000Z",
          })
        ).items,
      ).toMatchObject([{ issueId: july.id }]);
    } finally {
      vi.useRealTimers();
      await prisma.newsletterIssue.delete({ where: { id: july.id } });
      await prisma.socialPost.deleteMany({
        where: { id: { in: [scheduled.id, canceled.id] } },
      });
    }
  });

  it("places Follow-ups at local midnight and Marketing pieces at the plan's time", async () => {
    const contact = await prisma.contact.create({
      data: {
        workspaceId: world.workspaceId,
        name: "Ada",
        followUpAt: FROM,
        createdByUserId: world.memberId,
      },
    });
    const projectBot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId,
        versionId: "v36",
        status: "RUNNING",
      },
    });
    const scope = createNetworkScope("mainnet");
    const rhythm = await scope.networkDb.sokoBotSchedule.create({
      data: {
        workspaceId: world.workspaceId,
        network: "mainnet",
        sokoBotId: projectBot.id,
        name: "A rhythm",
        systemKey: "calendar-test",
        timezone: "America/New_York",
        cronExpression: "0 9 * * *",
        prompt: "Check the calendar",
        nextRunAt: FROM,
      },
    });
    const entry = (id: string, patch: Prisma.InputJsonObject = {}) => ({
      id,
      title: "A piece",
      channel: "newsletter",
      format: "newsletter",
      date: "2026-06-03",
      time: "00:00",
      status: "draft",
      ...patch,
    });
    const plan = (calendar: Prisma.InputJsonValue[]) => ({
      month: "2026-06",
      summary: "Plan",
      goals: ["Grow"],
      pillars: [],
      channels: [],
      calendar,
    });
    const strategy = await prisma.marketingStrategy.create({
      data: {
        projectId,
        approvedAt: FROM,
        approvedByUserId: world.memberId,
        plan: plan([
          entry("at-from"),
          entry("end", { date: "2026-06-08" }),
          entry("post", { channel: "linkedin", format: "post" }),
          entry("skipped", { status: "skipped" }),
          entry("default", {
            date: "2026-06-04",
            time: "09:00",
            fileId: randomUUID(),
          }),
        ]),
      },
    });
    const broken = await prisma.marketingStrategy.create({
      data: {
        projectId: otherProjectId,
        approvedAt: FROM,
        plan: { nope: true },
      },
    });
    const file = await prisma.fileResource.create({
      data: {
        workspaceId: world.workspaceId,
        sourceKind: "PROJECT_DOCUMENT",
        sourceScope: "ORGANIZATION",
        sourceId: randomUUID(),
        displayName: "First piece",
        normalizedName: "first piece",
        lifecycle: "ACTIVE",
      },
    });
    await prisma.marketingStrategyFile.create({
      data: {
        marketingStrategyId: strategy.id,
        entryId: "at-from",
        fileResourceId: file.id,
      },
    });
    try {
      const result = await read({
        types: ["contacts", "marketing"],
        timeZone: "America/Sao_Paulo",
      });
      expect(result.items).toMatchObject([
        {
          contactId: contact.id,
          allDay: true,
          date: "2026-06-03",
          scheduledAt: "2026-06-03T03:00:00.000Z",
          person: { id: world.memberId },
        },
        {
          entryId: "at-from",
          scheduledAt: "2026-06-03T04:00:00.000Z",
          fileId: file.id,
        },
        {
          entryId: "default",
          scheduledAt: "2026-06-04T13:00:00.000Z",
          fileId: null,
        },
      ]);
      const scoped = await read(
        { types: ["contacts", "marketing"] },
        { projectId },
      );
      expect(scoped.items.map((item) => item.kind)).toEqual([
        "marketingPiece",
        "marketingPiece",
      ]);
      expect(
        (await read({ types: ["marketing"], scope: "owned" })).items,
      ).toEqual([]);
      await scope.networkDb.sokoBotSchedule.delete({
        where: { id: rhythm.id },
      });
      const utc = await read({ types: ["marketing"] });
      expect(utc.items[0]).toMatchObject({
        entryId: "at-from",
        scheduledAt: FROM.toISOString(),
      });
    } finally {
      await prisma.marketingStrategy.deleteMany({
        where: { id: { in: [strategy.id, broken.id] } },
      });
      await scope.networkDb.sokoBotSchedule.deleteMany({
        where: { id: rhythm.id },
      });
      await prisma.sokoBot.delete({ where: { id: projectBot.id } });
      await prisma.contact.delete({ where: { id: contact.id } });
      await prisma.fileResource.delete({ where: { id: file.id } });
    }
  });

  it("places an impossible plan date where plannedAt rolls it, as before", async () => {
    // A canonical 2026-02-31 piece is March 3; no SQL date bound may drop it first.
    const strategy = await prisma.marketingStrategy.create({
      data: {
        projectId,
        approvedAt: FROM,
        approvedByUserId: world.memberId,
        plan: {
          month: "2026-02",
          summary: "Plan with a rolled-over date",
          goals: ["Grow"],
          pillars: [],
          channels: [],
          calendar: [
            {
              id: "feb-31",
              title: "Rolled newsletter piece",
              channel: "newsletter",
              format: "newsletter",
              date: "2026-02-31",
              time: "09:00",
              status: "draft",
            },
          ],
        },
      },
    });
    try {
      const result = await read({
        types: ["marketing"],
        from: "2026-03-03T00:00:00.000Z",
        to: "2026-03-04T00:00:00.000Z",
      });
      expect(result.items).toEqual([
        expect.objectContaining({
          kind: "marketingPiece",
          entryId: "feb-31",
          scheduledAt: "2026-03-03T09:00:00.000Z",
        }),
      ]);
    } finally {
      await prisma.marketingStrategy.delete({ where: { id: strategy.id } });
    }
  });

  it("reads an approved plan once per version and sees an edit at once", async () => {
    const entry = {
      id: "cached-piece",
      title: "First title",
      channel: "newsletter",
      format: "newsletter",
      date: "2026-06-04",
      time: "09:00",
      status: "draft",
    };
    const plan = {
      month: "2026-06",
      summary: "Plan read once",
      goals: ["Grow"],
      pillars: [],
      channels: [],
      calendar: [entry],
    };
    const strategy = await prisma.marketingStrategy.create({
      data: {
        projectId,
        approvedAt: FROM,
        approvedByUserId: world.memberId,
        plan,
      },
    });
    const planReads = (texts: string[]) =>
      texts.filter((text) => /SELECT id, "updatedAt", plan/.test(text)).length;
    try {
      const first = recordStatements();
      try {
        expect((await read({ types: ["marketing"] })).items).toEqual([
          expect.objectContaining({ title: "First title" }),
        ]);
        await read({ types: ["marketing"] });
        expect(planReads(first.texts)).toBe(1);
      } finally {
        first.restore();
      }

      await prisma.marketingStrategy.update({
        where: { id: strategy.id },
        data: { plan: { ...plan, calendar: [{ ...entry, title: "Edited" }] } },
      });
      const second = recordStatements();
      try {
        expect((await read({ types: ["marketing"] })).items).toEqual([
          expect.objectContaining({ title: "Edited" }),
        ]);
        expect(planReads(second.texts)).toBe(1);
      } finally {
        second.restore();
      }
    } finally {
      await prisma.marketingStrategy.delete({ where: { id: strategy.id } });
    }
  });

  it("drops an approved Marketing strategy when any calendar entry fails plan validation", async () => {
    const validEntry = {
      id: "valid-in-range",
      title: "Valid newsletter piece",
      channel: "newsletter",
      format: "newsletter",
      date: "2026-06-04",
      time: "09:00",
      status: "draft",
    };
    const badEntries: Prisma.InputJsonObject[] = [
      { ...validEntry, id: "short-script", script: "too short" },
      { ...validEntry, id: "long-headline", headline: "h".repeat(61) },
      { ...validEntry, id: "bad-time", time: "9:00" },
    ];
    for (const badEntry of badEntries) {
      const strategy = await prisma.marketingStrategy.create({
        data: {
          projectId,
          approvedAt: FROM,
          approvedByUserId: world.memberId,
          plan: {
            month: "2026-06",
            summary: "Plan with one invalid entry",
            goals: ["Grow"],
            pillars: [],
            channels: [],
            calendar: [validEntry, badEntry],
          },
        },
      });
      try {
        const result = await read({ types: ["marketing"] });
        expect(result.items).toEqual([]);
        expect(result.pagination.total).toBe(0);
      } finally {
        await prisma.marketingStrategy.delete({ where: { id: strategy.id } });
      }
    }
  });

  it("keeps Run at page filters and SQL total count aligned when paging", async () => {
    const first = await prisma.task.create({
      data: {
        workspaceId: world.workspaceId,
        projectId,
        ownerId: world.memberId,
        name: "First queued task",
        status: "QUEUED",
        runAt: FROM,
      },
    });
    const second = await prisma.task.create({
      data: {
        workspaceId: world.workspaceId,
        projectId,
        ownerId: world.memberId,
        name: "Second queued task",
        status: "QUEUED",
        runAt: new Date(FROM.getTime() + DAY),
      },
    });
    const otherProjectTask = await prisma.task.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: otherProjectId,
        ownerId: world.memberId,
        name: "Other project queued task",
        status: "QUEUED",
        runAt: FROM,
      },
    });
    try {
      const firstPage = await read(
        { types: ["tasks"], scope: "owned", limit: 1 },
        { projectId },
      );
      expect(firstPage.items).toMatchObject([{ id: first.id, kind: "RUN_AT" }]);
      expect(firstPage.pagination.total).toBe(2);
      expect(firstPage.pagination.nextCursor).not.toBeNull();
      const secondPage = await read(
        {
          types: ["tasks"],
          scope: "owned",
          limit: 1,
          cursor: firstPage.pagination.nextCursor ?? undefined,
        },
        { projectId },
      );
      expect(secondPage.items).toMatchObject([
        { id: second.id, kind: "RUN_AT" },
      ]);
      expect(secondPage.pagination.nextCursor).toBeNull();
    } finally {
      await prisma.task.deleteMany({
        where: { id: { in: [first.id, second.id, otherProjectTask.id] } },
      });
    }
  });
});
