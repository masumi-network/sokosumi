import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import { NEWSLETTER_BETA_ORGANIZATION_SLUG } from "@sokosumi/utils";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";

const mocks = vi.hoisted(() => ({
  hasAssignedOrganizationSeat: vi.fn(),
  resolveWorkspaceForContext: vi.fn(),
  coworkerFindFirst: vi.fn(),
  projectFindFirst: vi.fn(),
  runs: vi.fn(),
  runCount: vi.fn(),
  tasks: vi.fn(),
  taskCount: vi.fn(),
  posts: vi.fn(),
  postCount: vi.fn(),
  workspaceFindUnique: vi.fn(),
  issues: vi.fn(),
  contacts: vi.fn(),
  strategies: vi.fn(),
  strategyFiles: vi.fn(),
  botSchedules: vi.fn(),
  botRuns: vi.fn(),
  proactivePaused: false,
}));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      SOKO_BOT_PROACTIVE_PAUSED: mocks.proactivePaused,
    }),
  };
});

vi.mock("@/middleware/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/middleware/auth")>()),
  authMiddleware: (await import("@/test-fixtures/auth-middleware"))
    .stubAuthMiddleware,
}));
vi.mock("@sokosumi/database/helpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/database/helpers")>()),
  hasAssignedOrganizationSeat: mocks.hasAssignedOrganizationSeat,
}));
vi.mock("@sokosumi/database/repositories", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/database/repositories")>()),
  workspaceRepository: {
    resolveWorkspaceForContext: mocks.resolveWorkspaceForContext,
  },
}));
vi.mock(
  "@/helpers/coworker-user-context-binding",
  async () =>
    await vi.importActual<
      typeof import("@/helpers/coworker-user-context-binding")
    >("@/helpers/coworker-user-context-binding"),
);
vi.mock("@/lib/db/prisma", () => ({
  default: {
    coworker: { findFirst: mocks.coworkerFindFirst },
    member: { findFirst: async () => ({ id: "member_123" }) },
    vendorGrant: { findUnique: async () => null },
    project: { findFirst: mocks.projectFindFirst },
    taskScheduleRun: { findMany: mocks.runs, count: mocks.runCount },
    task: {
      findMany: mocks.tasks,
      count: mocks.taskCount,
      findFirst: async () => ({ id: "tsk_baseline" }),
    },
    socialPost: {
      findMany: mocks.posts,
      count: mocks.postCount,
      aggregate: async () => ({ _max: { scheduledAt: null } }),
    },
    workspace: { findUnique: mocks.workspaceFindUnique },
    newsletterIssue: { findMany: mocks.issues },
    contact: { findMany: mocks.contacts },
    marketingStrategy: { findMany: mocks.strategies },
    marketingStrategyFile: { findMany: mocks.strategyFiles },
    sokoBotSchedule: { findMany: mocks.botSchedules },
    sokoBotScheduleRun: { findMany: mocks.botRuns },
  },
}));

const WORKSPACE_ID = "11111111-1111-7111-8111-111111111111";
const PROJECT_ID = "22222222-2222-7222-8222-222222222222";
const RUN_ID = "00000000-0000-7000-8000-000000000001";
const POST_ID = "33333333-3333-7333-8333-333333333333";
const ISSUE_ID = "44444444-4444-7444-8444-444444444444";
const SENT_ISSUE_ID = "44444444-4444-7444-8444-444444444445";
const CONTACT_ID = "55555555-5555-7555-8555-555555555555";
const STRATEGY_ID = "66666666-6666-7666-8666-666666666666";
const FROM = "2026-06-01T00:00:00.000Z";
const TO = "2026-06-08T00:00:00.000Z";
const TIE = "2026-06-03T00:00:00.000Z";
const ALL_TYPES = "tasks,social,newsletter,contacts,marketing";

const USER: AuthenticationContext = {
  actor: "user",
  userId: "user_123",
  organizationId: null,
  role: "user",
  authenticationMethod: "session",
};
const COWORKER: AuthenticationContext = {
  actor: "coworker",
  coworkerId: "coworker_123",
  vendorId: "vendor_123",
  context: { userId: "user_123", organizationId: null },
};

const run = {
  id: RUN_ID,
  originalScheduledAt: new Date(TIE),
  effectiveScheduledAt: new Date(TIE),
  state: "PLANNED",
  sourceWorkspaceId: WORKSPACE_ID,
  sourceType: "PROJECT",
  sourceProjectId: PROJECT_ID,
  schedule: {
    id: "77777777-7777-7777-8777-777777777777",
    name: "Weekly report",
    ownerId: "user_123",
    visibility: "PUBLIC",
    state: "ACTIVE",
    revision: 4,
    creatorCoworkerId: null,
    assigneeId: null,
    assigneeUserId: null,
    assignee: null,
  },
  releasedTask: null,
};
const post = {
  id: POST_ID,
  provider: "x",
  text: "Launch",
  status: "SCHEDULED",
  revision: 1,
  scheduledAt: new Date(TIE),
  projectId: PROJECT_ID,
  workspaceId: WORKSPACE_ID,
  socialConnection: null,
  project: { name: "Launch project" },
  scheduledByUser: null,
  attempts: [],
  threadParts: [],
  quotedPostId: null,
  quotedPost: null,
  needsAttentionReason: null,
  publishedExternalId: null,
  publishingThreadPartPosition: null,
  lastError: null,
  media: [],
};
const issue = {
  id: ISSUE_ID,
  subject: "June update",
  status: "SCHEDULED",
  scheduledAt: new Date(TIE),
  sentAt: null,
  projectId: PROJECT_ID,
  workspaceId: WORKSPACE_ID,
  project: { name: "Launch project" },
};
const contact = {
  id: CONTACT_ID,
  name: "Ada Lovelace",
  organization: "Analytical Engines",
  avatarUrl: null,
  nextStep: "Send the offer",
  followUpAt: new Date("2026-06-03"),
  workspaceId: WORKSPACE_ID,
};
const entry = (patch: Record<string, unknown>) => ({
  id: "e1",
  date: "2026-06-03",
  time: "00:00",
  channel: "newsletter",
  title: "June newsletter",
  format: "newsletter",
  status: "draft",
  ...patch,
});
const strategy = (calendar: unknown[]) => ({
  id: STRATEGY_ID,
  projectId: PROJECT_ID,
  project: { name: "Launch project" },
  plan: {
    month: "2026-06",
    summary: "Plan",
    goals: ["Grow"],
    pillars: [],
    channels: [],
    calendar,
  },
});

let mount: (app: OpenAPIHonoWithAuth) => void;

function createApp(authContext: AuthenticationContext = USER) {
  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  app.use("*", async (c, next) => {
    c.set("requestId", "req_calendar");
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    c.set("workspaceContext", {
      workspaceId: WORKSPACE_ID,
      userId: "user_123",
      organizationId: null,
    });
    return await next();
  });
  mount(app);
  return app;
}

async function get(query: string, authContext?: AuthenticationContext) {
  const response = await createApp(authContext).request(
    `http://localhost/calendar?from=${FROM}&to=${TO}&${query}`,
  );
  return { status: response.status, body: await response.json() };
}

const ids = (body: { data: { id: string }[] }) => body.data.map((i) => i.id);

describe("GET /workspaces/calendar types", () => {
  beforeAll(async () => {
    mount = (await import("./get")).default;
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-01T12:00:00.000Z"));
    mocks.hasAssignedOrganizationSeat.mockResolvedValue(true);
    mocks.resolveWorkspaceForContext.mockResolvedValue({ id: WORKSPACE_ID });
    mocks.coworkerFindFirst.mockResolvedValue({ id: "coworker_123" });
    mocks.projectFindFirst.mockResolvedValue({ id: PROJECT_ID });
    mocks.runs.mockResolvedValue([]);
    mocks.runCount.mockResolvedValue(0);
    mocks.tasks.mockResolvedValue([]);
    mocks.taskCount.mockResolvedValue(0);
    mocks.posts.mockResolvedValue([]);
    mocks.postCount.mockResolvedValue(0);
    mocks.workspaceFindUnique.mockResolvedValue({
      organization: { slug: NEWSLETTER_BETA_ORGANIZATION_SLUG },
    });
    mocks.issues.mockResolvedValue([]);
    mocks.contacts.mockResolvedValue([]);
    mocks.strategies.mockResolvedValue([]);
    mocks.strategyFiles.mockResolvedValue([]);
    mocks.botSchedules.mockResolvedValue([]);
    mocks.botRuns.mockResolvedValue([]);
    mocks.proactivePaused = false;
  });

  const featureReads = () => [
    mocks.posts,
    mocks.issues,
    mocks.contacts,
    mocks.strategies,
  ];

  it("reads only Tasks without types, and Social posts when asked as before", async () => {
    mocks.runs.mockResolvedValue([run]);
    mocks.runCount.mockResolvedValue(1);
    const tasksOnly = await get("");
    expect(tasksOnly.status).toBe(200);
    expect(ids(tasksOnly.body)).toEqual([RUN_ID]);
    featureReads().forEach((read) => expect(read).not.toHaveBeenCalled());

    mocks.posts.mockResolvedValue([post]);
    mocks.postCount.mockResolvedValue(1);
    const withPosts = await get("includeSocialPosts=true");
    expect(ids(withPosts.body)).toEqual([RUN_ID, `social:${POST_ID}`]);
    expect(mocks.issues).not.toHaveBeenCalled();
    expect(mocks.contacts).not.toHaveBeenCalled();
    expect(mocks.strategies).not.toHaveBeenCalled();
  });

  it("returns exactly the requested types and ignores includeSocialPosts", async () => {
    mocks.runs.mockResolvedValue([run]);
    mocks.posts.mockResolvedValue([post]);
    const { body } = await get("types=social&includeSocialPosts=false");
    expect(ids(body)).toEqual([`social:${POST_ID}`]);
    expect(mocks.runs).not.toHaveBeenCalled();
    expect(mocks.tasks).not.toHaveBeenCalled();
  });

  it("shows Newsletter issues at their scheduled time, else their sent time", async () => {
    mocks.issues.mockResolvedValue([
      {
        ...issue,
        id: SENT_ISSUE_ID,
        status: "SENT",
        scheduledAt: null,
        sentAt: new Date("2026-06-02T08:00:00.000Z"),
      },
      issue,
    ]);
    const { status, body } = await get("types=newsletter");
    expect(status).toBe(200);
    expect(body.data).toEqual([
      {
        kind: "newsletterIssue",
        id: `newsletter:${SENT_ISSUE_ID}`,
        issueId: SENT_ISSUE_ID,
        subject: "June update",
        status: "SENT",
        projectName: "Launch project",
        sourceId: `project:${PROJECT_ID}`,
        sourceProjectId: PROJECT_ID,
        sourceWorkspaceId: WORKSPACE_ID,
        sourceType: "PROJECT",
        scheduledAt: "2026-06-02T08:00:00.000Z",
        person: null,
      },
      expect.objectContaining({
        id: `newsletter:${ISSUE_ID}`,
        status: "SCHEDULED",
        scheduledAt: TIE,
      }),
    ]);
    expect(body.meta.pagination.total).toBe(2);
    expect(mocks.issues.mock.lastCall?.[0].where).toEqual({
      workspaceId: WORKSPACE_ID,
      status: { notIn: ["DRAFT", "CANCELED"] },
      OR: [
        { scheduledAt: { gte: new Date(FROM), lt: new Date(TO) } },
        {
          scheduledAt: null,
          sentAt: { gte: new Date(FROM), lt: new Date(TO) },
        },
      ],
    });
  });

  it("returns no Newsletter issues when the workspace has no Newsletter", async () => {
    mocks.workspaceFindUnique.mockResolvedValue({
      organization: { slug: "other" },
    });
    mocks.issues.mockResolvedValue([issue]);
    const { body } = await get("types=newsletter");
    expect(body.data).toEqual([]);
    expect(body.meta.pagination.total).toBe(0);
    expect(mocks.issues).not.toHaveBeenCalled();
  });

  it("shows Contact follow-ups as all-day items at the start of their day", async () => {
    mocks.contacts.mockResolvedValue([contact]);
    const { body } = await get("types=contacts");
    expect(body.data).toEqual([
      {
        kind: "contactFollowUp",
        id: `followup:${CONTACT_ID}`,
        contactId: CONTACT_ID,
        name: "Ada Lovelace",
        organization: "Analytical Engines",
        avatarUrl: null,
        nextStep: "Send the offer",
        date: "2026-06-03",
        allDay: true,
        sourceId: `workspace:${WORKSPACE_ID}`,
        sourceType: "WORKSPACE",
        sourceProjectId: null,
        sourceWorkspaceId: WORKSPACE_ID,
        person: null,
        scheduledAt: TIE,
      },
    ]);
    expect(mocks.contacts.mock.lastCall?.[0].where).toEqual({
      workspaceId: WORKSPACE_ID,
      archivedAt: null,
      mergedIntoId: null,
      followUpAt: { gte: new Date("2026-06-01"), lte: new Date("2026-06-07") },
    });
  });

  it("places Contact follow-ups on the days of the requested timeZone", async () => {
    const dates = ["2026-05-30", "2026-05-31", "2026-06-07", "2026-06-08"];
    mocks.contacts.mockImplementation(async ({ where }) =>
      dates
        .map((d, i) => ({
          ...contact,
          id: `55555555-5555-7555-8555-55555555555${i}`,
          followUpAt: new Date(d),
        }))
        .filter(
          (c) =>
            c.followUpAt >= where.followUpAt.gte &&
            c.followUpAt <= where.followUpAt.lte,
        ),
    );
    const { body } = await get("types=contacts&timeZone=America/Sao_Paulo");
    expect(body.data.map((c: { date: string }) => c.date)).toEqual([
      "2026-05-31",
      "2026-06-07",
    ]);
    // Midnight in Sao Paulo is 03:00 UTC.
    expect(body.data[1].scheduledAt).toBe("2026-06-07T03:00:00.000Z");

    const utc = await get("types=contacts");
    expect(utc.body.data.map((c: { date: string }) => c.date)).toEqual([
      "2026-06-07",
    ]);
  });

  it("shows approved Marketing strategy pieces at the plan's time zone", async () => {
    mocks.strategies.mockResolvedValue([
      strategy([
        entry({
          id: "late",
          time: "10:30",
          channel: "seo",
          format: "article",
          status: "idea",
        }),
        entry({ id: "default-time", date: "2026-06-04", time: undefined }),
        entry({ id: "outside", date: "2026-06-09" }),
      ]),
    ]);
    mocks.botSchedules.mockResolvedValue([
      { timezone: "America/New_York", sokoBot: { projectId: PROJECT_ID } },
    ]);
    mocks.strategyFiles.mockResolvedValue([
      {
        marketingStrategyId: STRATEGY_ID,
        entryId: "late",
        fileResourceId: "file-1",
      },
    ]);
    const { body } = await get("types=marketing");
    expect(body.data).toEqual([
      {
        kind: "marketingPiece",
        id: `marketing:${STRATEGY_ID}:late`,
        strategyId: STRATEGY_ID,
        entryId: "late",
        title: "June newsletter",
        channel: "seo",
        format: "article",
        status: "idea",
        fileId: "file-1",
        projectName: "Launch project",
        sourceId: `project:${PROJECT_ID}`,
        sourceProjectId: PROJECT_ID,
        sourceWorkspaceId: WORKSPACE_ID,
        sourceType: "PROJECT",
        scheduledAt: "2026-06-03T14:30:00.000Z",
        person: null,
      },
      expect.objectContaining({
        entryId: "default-time",
        fileId: null,
        scheduledAt: "2026-06-04T13:00:00.000Z",
      }),
    ]);
    expect(body.meta.pagination.total).toBe(2);
    expect(mocks.strategies.mock.lastCall?.[0].where).toEqual({
      approvedAt: { not: null },
      project: { workspaceId: WORKSPACE_ID },
    });
    // One lookup for every Project, not one per entry.
    expect(mocks.botSchedules).toHaveBeenCalledTimes(1);
  });

  it("falls back to UTC and links only an active file for Marketing pieces", async () => {
    mocks.strategies.mockResolvedValue([
      strategy([entry({ id: "written", fileId: "deleted-file" })]),
    ]);
    const { body } = await get("types=marketing");
    expect(body.data[0]).toMatchObject({
      fileId: null,
      scheduledAt: TIE,
    });
  });

  it("includes a Marketing piece at from and leaves one at to out", async () => {
    mocks.strategies.mockResolvedValue([
      strategy([
        entry({ id: "at-from", date: "2026-06-01" }),
        entry({ id: "at-to", date: "2026-06-08" }),
      ]),
    ]);
    const { body } = await get("types=marketing");
    expect(body.data).toEqual([
      expect.objectContaining({ entryId: "at-from", scheduledAt: FROM }),
    ]);
  });

  it("leaves Social posts, skipped pieces and invalid plans out of the Marketing plan", async () => {
    mocks.strategies.mockResolvedValue([
      strategy([
        entry({ id: "piece" }),
        entry({ id: "made", socialPostId: POST_ID }),
        entry({ id: "post", channel: "linkedin", format: "post" }),
        entry({ id: "skipped", status: "skipped" }),
      ]),
      {
        ...strategy([entry({ id: "broken" })]),
        id: "broken",
        plan: { nope: 1 },
      },
    ]);
    const { body } = await get("types=marketing");
    expect(body.data.map((p: { entryId: string }) => p.entryId)).toEqual([
      "piece",
    ]);
  });

  it("merges every type in time order across pages, ties broken by id", async () => {
    mocks.runs.mockResolvedValue([run]);
    mocks.runCount.mockResolvedValue(1);
    mocks.posts.mockResolvedValue([post]);
    mocks.postCount.mockResolvedValue(1);
    mocks.issues.mockResolvedValue([issue]);
    mocks.contacts.mockResolvedValue([contact]);
    mocks.strategies.mockResolvedValue([strategy([entry({})])]);
    const query = `types=${ALL_TYPES}&limit=2`;

    const first = await get(query);
    expect(ids(first.body)).toEqual([RUN_ID, `followup:${CONTACT_ID}`]);
    expect(first.body.meta.pagination.total).toBe(5);

    // The databases hand back only what follows each cursor.
    mocks.runs.mockResolvedValue([]);
    const second = await get(
      `${query}&cursor=${first.body.meta.pagination.nextCursor}`,
    );
    expect(ids(second.body)).toEqual([
      `marketing:${STRATEGY_ID}:e1`,
      `newsletter:${ISSUE_ID}`,
    ]);
    expect(mocks.runs.mock.lastCall?.[0].where.AND.at(-1)).toEqual({
      OR: [{ effectiveScheduledAt: { gt: new Date(TIE) } }],
    });
    expect(mocks.posts.mock.lastCall?.[0].where.OR[1]).toEqual({
      scheduledAt: new Date(TIE),
    });

    const third = await get(
      `${query}&cursor=${second.body.meta.pagination.nextCursor}`,
    );
    expect(ids(third.body)).toEqual([`social:${POST_ID}`]);
    expect(third.body.meta.pagination.nextCursor).toBeNull();
  });

  const BOT_SCHEDULE_ID = "88888888-8888-7888-8888-888888888888";
  const ONCE_SCHEDULE_ID = "88888888-8888-7888-8888-888888888889";
  const SHARED_SCHEDULE_ID = "88888888-8888-7888-8888-88888888888a";
  const BOT_ID = "99999999-9999-7999-8999-999999999999";
  const SHARED_BOT_ID = "99999999-9999-7999-8999-99999999999a";
  const personalBot = {
    id: BOT_ID,
    name: "Pip",
    userId: "user_123",
    projectId: null,
    versionId: null,
    status: "IDLE",
    proactivePaused: false,
    project: null,
  };
  const projectBot = {
    ...personalBot,
    id: SHARED_BOT_ID,
    name: "Launch bot",
    userId: null,
    projectId: PROJECT_ID,
    project: { name: "Launch" },
  };
  const botSchedule = (patch: Record<string, unknown>) => ({
    id: BOT_SCHEDULE_ID,
    name: "Morning brief",
    enabled: true,
    timezone: "Europe/Berlin",
    cronExpression: "0 9 * * 1-5",
    runOnce: false,
    nextRunAt: new Date("2026-06-02T07:00:00.000Z"),
    runChanges: [],
    sokoBot: personalBot,
    ...patch,
  });
  const scheduledAts = (body: { data: { scheduledAt: string }[] }) =>
    body.data.map((item) => item.scheduledAt);

  it("shows the member's own bot and the workspace's shared bots, never a teammate's personal bot", async () => {
    mocks.botSchedules.mockResolvedValue([
      botSchedule({}),
      botSchedule({
        id: ONCE_SCHEDULE_ID,
        name: "Remind me about the offer",
        timezone: "UTC",
        cronExpression: "30 10 3 6 *",
        runOnce: true,
        nextRunAt: new Date("2026-06-03T10:30:00.000Z"),
      }),
      botSchedule({
        id: SHARED_SCHEDULE_ID,
        name: "Launch check",
        timezone: "UTC",
        cronExpression: "0 16 * * 3",
        nextRunAt: new Date("2026-06-03T16:00:00.000Z"),
        sokoBot: projectBot,
      }),
    ]);
    const { body } = await get("types=sokoBot");
    expect(body.data[0]).toEqual({
      kind: "sokoBotRun",
      automation: true,
      id: `sokobot:${BOT_SCHEDULE_ID}:2026-06-02T07:00:00.000Z`,
      scheduleId: BOT_SCHEDULE_ID,
      name: "Morning brief",
      sokoBotId: BOT_ID,
      botName: "Pip",
      shared: false,
      projectName: null,
      runState: "upcoming",
      originalAt: "2026-06-02T07:00:00.000Z",
      canChange: true,
      sourceId: `workspace:${WORKSPACE_ID}`,
      sourceType: "WORKSPACE",
      sourceProjectId: null,
      sourceWorkspaceId: WORKSPACE_ID,
      scheduledAt: "2026-06-02T07:00:00.000Z",
      person: null,
    });
    expect(
      body.data.find(
        (item: { scheduleId: string }) =>
          item.scheduleId === SHARED_SCHEDULE_ID,
      ),
    ).toMatchObject({
      sokoBotId: SHARED_BOT_ID,
      botName: "Launch bot",
      shared: true,
      projectName: "Launch",
      sourceType: "PROJECT",
      sourceProjectId: PROJECT_ID,
      canChange: true,
    });
    // Weekdays at 09:00 Berlin from the next run on; Monday 06-01 is past.
    expect(scheduledAts(body)).toEqual([
      "2026-06-02T07:00:00.000Z",
      "2026-06-03T07:00:00.000Z",
      "2026-06-03T10:30:00.000Z",
      "2026-06-03T16:00:00.000Z",
      "2026-06-04T07:00:00.000Z",
      "2026-06-05T07:00:00.000Z",
    ]);
    // Every run still to come moves or skips, not only the next one.
    expect(
      body.data.every((item: { canChange: boolean }) => item.canChange),
    ).toBe(true);
    // The caller's personal bot, or a shared bot of an Organization
    // workspace. Never a built-in rhythm or a follow-up of a Task or Job.
    expect(mocks.botSchedules.mock.lastCall?.[0].where).toEqual({
      workspaceId: WORKSPACE_ID,
      systemKey: null,
      taskId: null,
      jobId: null,
      sokoBot: {
        workspaceId: WORKSPACE_ID,
        archivedAt: null,
        deletedAt: null,
        OR: [
          { userId: "user_123" },
          { userId: null, workspace: { organizationId: { not: null } } },
        ],
      },
    });
  });

  it("shows past runs from the bot's run history, with how they went", async () => {
    mocks.botSchedules.mockResolvedValue([
      botSchedule({ enabled: false }),
      botSchedule({
        id: SHARED_SCHEDULE_ID,
        sokoBot: { ...projectBot, status: "PAUSED" },
      }),
    ]);
    mocks.botRuns.mockResolvedValue([
      {
        scheduleId: BOT_SCHEDULE_ID,
        scheduledFor: new Date("2026-06-01T07:00:00.000Z"),
        status: "COMPLETED",
      },
      {
        scheduleId: SHARED_SCHEDULE_ID,
        scheduledFor: new Date("2026-06-01T08:00:00.000Z"),
        status: "DEAD_LETTER",
      },
      {
        scheduleId: SHARED_SCHEDULE_ID,
        scheduledFor: new Date("2026-06-01T11:59:00.000Z"),
        status: "RUNNING",
      },
    ]);
    const { body } = await get("types=sokoBot");
    // A switched-off schedule and a paused bot keep their history, and have
    // nothing still to come.
    expect(
      body.data.map((item: { runState: string; canChange: boolean }) => [
        item.runState,
        item.canChange,
      ]),
    ).toEqual([
      ["done", false],
      ["failed", false],
      ["running", false],
    ]);
    expect(mocks.botRuns.mock.lastCall?.[0]).toMatchObject({
      where: {
        scheduleId: { in: [BOT_SCHEDULE_ID, SHARED_SCHEDULE_ID] },
        scheduledFor: { gte: new Date(FROM), lt: new Date(TO) },
      },
      orderBy: [{ scheduledFor: "asc" }, { scheduleId: "asc" }],
    });
  });

  it("keeps Cuso's runs read-only, as his console is", async () => {
    mocks.botSchedules.mockResolvedValue([
      botSchedule({
        sokoBot: { ...projectBot, versionId: CMO_SOKO_BOT_VERSION_IDS[0] },
      }),
    ]);
    const { body } = await get("types=sokoBot");
    expect(body.data[0]).toMatchObject({ shared: true, canChange: false });
  });

  it("shows past runs but none to come while the platform kill switch is on", async () => {
    mocks.proactivePaused = true;
    mocks.botSchedules.mockResolvedValue([botSchedule({})]);
    mocks.botRuns.mockResolvedValue([
      {
        scheduleId: BOT_SCHEDULE_ID,
        scheduledFor: new Date("2026-06-01T07:00:00.000Z"),
        status: "FAILED",
      },
    ]);
    const { body } = await get("types=sokoBot");
    expect(scheduledAts(body)).toEqual(["2026-06-01T07:00:00.000Z"]);
  });

  it("shows a moved run at its new time and leaves a skipped one out, as the scheduler fires them", async () => {
    mocks.botSchedules.mockResolvedValue([
      botSchedule({
        runChanges: [
          // Wednesday's run moved to Tuesday afternoon; Thursday's skipped.
          {
            originalAt: new Date("2026-06-03T07:00:00.000Z"),
            scheduledAt: new Date("2026-06-02T13:15:00.000Z"),
          },
          {
            originalAt: new Date("2026-06-04T07:00:00.000Z"),
            scheduledAt: null,
          },
        ],
      }),
    ]);
    const { body } = await get("types=sokoBot");
    expect(
      body.data.map((item: { scheduledAt: string; originalAt: string }) => [
        item.scheduledAt,
        item.originalAt,
      ]),
    ).toEqual([
      ["2026-06-02T07:00:00.000Z", "2026-06-02T07:00:00.000Z"],
      ["2026-06-02T13:15:00.000Z", "2026-06-03T07:00:00.000Z"],
      ["2026-06-05T07:00:00.000Z", "2026-06-05T07:00:00.000Z"],
    ]);
  });

  it("pages through every run of a frequent schedule", async () => {
    mocks.botSchedules.mockResolvedValue([
      botSchedule({
        name: "Hourly check",
        timezone: "UTC",
        cronExpression: "0 * * * *",
        nextRunAt: new Date("2026-06-01T13:00:00.000Z"),
      }),
    ]);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const { body } = await get(
        `types=sokoBot&limit=50${cursor ? `&cursor=${cursor}` : ""}`,
      );
      seen.push(...scheduledAts(body));
      cursor = body.meta.pagination.nextCursor;
    } while (cursor);
    // 13:00 on 06-01 through 23:00 on 06-07: 11 + 6 × 24 hourly runs.
    expect(seen).toHaveLength(155);
    expect(new Set(seen).size).toBe(155);
    expect(seen.at(-1)).toBe("2026-06-07T23:00:00.000Z");
  });

  it("limits Soko Bot runs to a Project's bot, or to the workspace's, by scope", async () => {
    await get(`types=sokoBot&projectId=${PROJECT_ID}`);
    expect(mocks.botSchedules.mock.lastCall?.[0].where.sokoBot).toMatchObject({
      projectId: PROJECT_ID,
    });
    await get(`types=sokoBot&sourceId=workspace:${WORKSPACE_ID}`);
    expect(mocks.botSchedules.mock.lastCall?.[0].where.sokoBot).toMatchObject({
      projectId: null,
    });
    mocks.botSchedules.mockClear();
    await get("types=tasks,sokoBot&status=READY");
    expect(mocks.botSchedules).not.toHaveBeenCalled();
    expect((await get("types=sokoBot", COWORKER)).status).toBe(403);
  });

  it("limits Project-scoped types to the Project and drops Contacts", async () => {
    mocks.posts.mockResolvedValue([post]);
    mocks.issues.mockResolvedValue([issue]);
    mocks.strategies.mockResolvedValue([strategy([entry({})])]);
    mocks.contacts.mockResolvedValue([contact]);
    const { body } = await get(
      `types=social,newsletter,contacts,marketing&projectId=${PROJECT_ID}`,
    );
    expect(body.data).toHaveLength(3);
    expect(mocks.contacts).not.toHaveBeenCalled();
    expect(mocks.posts.mock.lastCall?.[0].where.projectId).toBe(PROJECT_ID);
    expect(mocks.issues.mock.lastCall?.[0].where.projectId).toBe(PROJECT_ID);
    expect(mocks.strategies.mock.lastCall?.[0].where.project).toEqual({
      workspaceId: WORKSPACE_ID,
      id: PROJECT_ID,
    });
  });

  it("shows only workspace-sourced items for a workspace source", async () => {
    mocks.contacts.mockResolvedValue([contact]);
    const { body } = await get(
      `types=${ALL_TYPES}&sourceId=workspace:${WORKSPACE_ID}`,
    );
    expect(ids(body)).toEqual([`followup:${CONTACT_ID}`]);
    expect(mocks.posts).not.toHaveBeenCalled();
    expect(mocks.issues).not.toHaveBeenCalled();
    expect(mocks.strategies).not.toHaveBeenCalled();
    expect(mocks.runs).toHaveBeenCalled();
  });

  it("rejects a foreign source for every type", async () => {
    const { status } = await get(
      "types=contacts&sourceId=workspace:44444444-4444-7444-8444-444444444445",
    );
    expect(status).toBe(404);
    expect(mocks.contacts).not.toHaveBeenCalled();
  });

  it("reads the caller's own items for scope=owned and no Marketing plan", async () => {
    await get(`types=${ALL_TYPES}&scope=owned`);
    expect(mocks.posts.mock.lastCall?.[0].where.scheduledByUserId).toBe(
      "user_123",
    );
    expect(mocks.issues.mock.lastCall?.[0].where.creatorUserId).toBe(
      "user_123",
    );
    // Contacts are workspace-shared; owned scope does not narrow them.
    expect(
      mocks.contacts.mock.lastCall?.[0].where.createdByUserId,
    ).toBeUndefined();
    expect(mocks.strategies).not.toHaveBeenCalled();
  });

  it.each([
    "status=READY",
    "assigneeId=22222222-2222-7222-8222-222222222223",
    "assigneeUserId=user_456",
  ])(
    "leaves every type but Tasks out for the task-only filter %s",
    async (filter) => {
      const { status } = await get(`types=${ALL_TYPES}&${filter}`);
      expect(status).toBe(200);
      featureReads().forEach((read) => expect(read).not.toHaveBeenCalled());
      expect(
        mocks.runs.mock.calls.length + mocks.tasks.mock.calls.length,
      ).toBeGreaterThan(0);
    },
  );

  it("shows only what is still to come in the agenda", async () => {
    mocks.issues.mockResolvedValue([issue]);
    mocks.strategies.mockResolvedValue([
      strategy([
        entry({ id: "idea", status: "idea" }),
        entry({ id: "out", status: "published" }),
      ]),
    ]);
    const { body } = await get("types=newsletter,marketing&agendaOnly=true");
    expect(body.data.map((i: { id: string }) => i.id)).toEqual([
      `marketing:${STRATEGY_ID}:idea`,
      `newsletter:${ISSUE_ID}`,
    ]);
    expect(mocks.issues.mock.lastCall?.[0].where.status).toEqual({
      in: ["NEEDS_APPROVAL", "SCHEDULED", "SENDING"],
    });
  });

  it("requires an interactive session for any type but tasks", async () => {
    for (const types of ["newsletter", "tasks,contacts", "marketing"]) {
      const { status } = await get(`types=${types}`, COWORKER);
      expect(status).toBe(403);
    }
    expect((await get("types=tasks", COWORKER)).status).toBe(200);
    expect((await get("types=contacts")).status).toBe(200);
  });

  it.each([
    ["types=events", 400],
    ["types=", 400],
    ["types=tasks,events", 400],
    ["types=tasks&timeZone=Mars/Base", 422],
  ])("rejects the invalid query %s with %i", async (query, expected) => {
    const { status } = await get(query);
    expect(status).toBe(expected);
    expect(mocks.runs).not.toHaveBeenCalled();
  });
});
