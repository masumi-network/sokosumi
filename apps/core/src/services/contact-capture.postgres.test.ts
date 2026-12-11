/**
 * Automatic capture against a real database: recorded Gmail, Google Calendar
 * and Slack payloads go in through mocked Composio reads, and contacts,
 * channels, interactions, "known by" and the derived dates come out. Covers
 * idempotency, a backfill that resumes after a failure, merges and the
 * enrichment pass. No Composio or model call leaves the process.
 *
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter @sokosumi/core test src/services/contact-capture.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import { ComposioConnectedAccountNotFoundError } from "@composio/core";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import gmailReceived from "@/lib/contacts/__fixtures__/gmail-received.json";
import gmailSent from "@/lib/contacts/__fixtures__/gmail-sent.json";
import googleEvents from "@/lib/contacts/__fixtures__/googlecalendar-events.json";
import slack from "@/lib/contacts/__fixtures__/slack.json";

const mocks = vi.hoisted(() => ({
  fetchInboxPage: vi.fn(),
  fetchCalendarPage: vi.fn(),
  runIntegrationTool: vi.fn(),
  getComposioAccount: vi.fn(),
  judgeRoleInboxes: vi.fn(),
  judgeListMemberships: vi.fn(),
  generateText: vi.fn(),
  judgeWorkspaceImportance: vi.fn(),
}));
vi.mock("@/clients/composio.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/composio.client")>()),
  getComposio: () => ({ connectedAccounts: { get: mocks.getComposioAccount } }),
}));
// Importance is judged by Jev after capture, through the AI Gateway; this
// suite covers capture, and `contact-scores.service.test.ts` the judging.
vi.mock("@/services/contact-scores.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/contact-scores.service")
  >()),
  judgeWorkspaceImportance: mocks.judgeWorkspaceImportance,
}));
vi.mock("@/lib/contacts/list-judge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/contacts/list-judge")>()),
  judgeListMemberships: mocks.judgeListMemberships,
}));
vi.mock("@/services/soko-bot-integrations.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/soko-bot-integrations.service")
  >()),
  fetchInboxPage: mocks.fetchInboxPage,
  fetchCalendarPage: mocks.fetchCalendarPage,
}));
vi.mock(
  "@/services/composio-integration-tools.service",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/services/composio-integration-tools.service")
    >()),
    runIntegrationTool: mocks.runIntegrationTool,
  }),
);
vi.mock("@/lib/contacts/capture-judge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/contacts/capture-judge")>()),
  judgeRoleInboxes: mocks.judgeRoleInboxes,
}));
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: mocks.generateText,
}));
// The real inbox write, unless a case makes it fail.
const inbox = vi.hoisted(() => ({ fail: false }));
vi.mock("@/lib/soko-bot/x-inbox", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/lib/soko-bot/x-inbox")>();
  return {
    ...original,
    keepXDms: (...args: Parameters<typeof original.keepXDms>) =>
      inbox.fail
        ? Promise.reject(new Error("inbox write failed"))
        : original.keepXDms(...args),
  };
});

import type { Prisma } from "@sokosumi/database";
import prisma from "@/lib/db/prisma";
import { coreLogEvents, expectCoreLog } from "@/test/core-log";
import { SokoBotIntegrationError } from "./composio-integration-tools.service";
import {
  ContactCaptureService,
  DEFAULT_CAPTURE_LIMITS,
  scheduleContactCapture,
  X_DM_ACCESS_ERROR,
} from "./contact-capture.service";
import {
  emptyEnrichmentStats,
  enrichWorkspaceContacts,
} from "./contact-enrichment.service";
import { createContactList } from "./contact-lists.service";
import {
  type ContactActor,
  findDuplicateContacts,
  inContactTransaction,
  upsertContact,
} from "./contacts.service";
import { contactLinesByEmail } from "./contacts-context.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const NOW = new Date("2026-10-21T12:00:00Z");
const alice = randomUUID();
const bob = randomUUID();
const organizationId = randomUUID();
const workspaceId = randomUUID();
const backfillWorkspaceId = randomUUID();
const mergeWorkspaceId = randomUUID();
const classifyWorkspaceId = randomUUID();
const classifyOrganizationId = randomUUID();
const guardWorkspaceId = randomUUID();
const guardOrganizationId = randomUUID();
const xWorkspaceId = randomUUID();
const xOrganizationId = randomUUID();
const OWNER_EMAIL = "patrick@yellowhouse.gmbh";
const TEAMMATE_EMAIL = "bob@yellowhouse.gmbh";

function service(
  limits: Record<string, number | boolean> = {},
  now: () => Date = () => NOW,
) {
  return new ContactCaptureService({
    now,
    sleep: async () => undefined,
    // Other suites' queued contacts are not this run's to enrich.
    limits: {
      backfillDays: 30,
      pagesPerIntegration: 20,
      enrichmentWorkspaces: 0,
      embeddingsPerWorkspace: 0,
      companiesPerWorkspace: 0,
      xFollowingWalk: true,
      ...limits,
    },
  });
}

function gmailPage(options: { query?: string; pageToken?: string }) {
  if (options.query?.startsWith("in:sent"))
    return options.pageToken
      ? { messages: [], raw: [], nextPageToken: null }
      : {
          messages: [],
          raw: gmailSent.messages,
          nextPageToken: gmailSent.nextPageToken,
        };
  return { messages: [], raw: gmailReceived.messages, nextPageToken: null };
}

function slackTool(
  _integration: unknown,
  tool: string,
  args: { channel?: string; user?: string },
) {
  switch (tool) {
    case "SLACK_TEST_AUTH":
      return slack.authTest;
    case "SLACK_LIST_CONVERSATIONS":
      return slack.conversations;
    case "SLACK_RETRIEVE_CONVERSATION_MEMBERS_LIST":
      return slack.members[args.channel as keyof typeof slack.members];
    case "SLACK_FETCH_CONVERSATION_HISTORY":
      return (
        slack.history[args.channel as keyof typeof slack.history] ?? {
          messages: [],
        }
      );
    case "SLACK_RETRIEVE_DETAILED_USER_INFORMATION":
      return slack.users[args.user as keyof typeof slack.users];
    default:
      throw new Error(`unexpected tool ${tool}`);
  }
}

async function contactsOf(id: string) {
  return prisma.contact.findMany({
    where: { workspaceId: id, mergedIntoId: null },
    include: {
      channels: { orderBy: { createdAt: "asc" } },
      interactions: { orderBy: { occurredAt: "asc" } },
    },
    orderBy: { name: "asc" },
  });
}

async function addBot(
  workspace: string,
  providers: string[],
  versionId?: string,
) {
  const bot = await prisma.sokoBot.create({
    data: {
      userId: alice,
      workspaceId: workspace,
      ...(versionId ? { versionId } : {}),
    },
  });
  for (const provider of providers)
    await prisma.sokoBotIntegration.create({
      data: {
        sokoBotId: bot.id,
        provider,
        composioAccountId: `ca_${randomUUID()}`,
        status: "ACTIVE",
      },
    });
  return bot;
}

describe.runIf(enabled)("contact capture on PostgreSQL", () => {
  let botId: string;

  beforeAll(async () => {
    await prisma.user.deleteMany({
      where: { email: { in: [OWNER_EMAIL, TEAMMATE_EMAIL] } },
    });
    for (const [id, name, email] of [
      [alice, "Alice Owner", OWNER_EMAIL],
      [bob, "Bob Teammate", TEAMMATE_EMAIL],
    ])
      await prisma.user.create({
        data: {
          id,
          name,
          email,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: "Capture",
        slug: `capture-${organizationId}`,
      },
    });
    await prisma.member.createMany({
      data: [alice, bob].map((userId) => ({ userId, organizationId })),
    });
    await prisma.workspace.create({
      data: { id: workspaceId, organizationId },
    });
    await prisma.workspace.create({
      data: { id: backfillWorkspaceId, userId: alice },
    });
    await prisma.workspace.create({
      data: { id: mergeWorkspaceId, userId: bob },
    });
    await prisma.organization.create({
      data: {
        id: classifyOrganizationId,
        name: "Classify",
        slug: `classify-${classifyOrganizationId}`,
      },
    });
    await prisma.member.create({
      data: { userId: bob, organizationId: classifyOrganizationId },
    });
    await prisma.workspace.create({
      data: { id: classifyWorkspaceId, organizationId: classifyOrganizationId },
    });
    botId = (await addBot(workspaceId, ["gmail", "googlecalendar", "slack"]))
      .id;
  });

  afterAll(async () => {
    const workspaces = [
      workspaceId,
      backfillWorkspaceId,
      mergeWorkspaceId,
      classifyWorkspaceId,
      guardWorkspaceId,
      xWorkspaceId,
    ];
    await prisma.sokoBot.deleteMany({
      where: { workspaceId: { in: workspaces } },
    });
    await prisma.contactList.deleteMany({
      where: { workspaceId: { in: workspaces } },
    });
    await prisma.contact.deleteMany({
      where: { workspaceId: { in: workspaces } },
    });
    await prisma.workspace.deleteMany({ where: { id: { in: workspaces } } });
    await prisma.organization.deleteMany({
      where: {
        id: {
          in: [
            organizationId,
            guardOrganizationId,
            classifyOrganizationId,
            xOrganizationId,
          ],
        },
      },
    });
    await prisma.user.deleteMany({ where: { id: { in: [alice, bob] } } });
  });

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.fetchInboxPage.mockImplementation(async (_integration, options) =>
      gmailPage(options),
    );
    mocks.fetchCalendarPage.mockImplementation(async (_integration, options) =>
      options.pageToken
        ? { events: [], raw: [], nextPageToken: null }
        : {
            events: [],
            raw: googleEvents.items,
            nextPageToken: googleEvents.nextPageToken,
          },
    );
    mocks.runIntegrationTool.mockImplementation(async (...args: unknown[]) =>
      slackTool(
        args[0],
        args[1] as string,
        args[2] as { channel?: string; user?: string },
      ),
    );
    // support@ is a queue, not a person.
    mocks.judgeRoleInboxes.mockImplementation(async (samples: unknown[]) =>
      samples.map(() => 0.2),
    );
    mocks.generateText.mockResolvedValue({ text: "{}", providerMetadata: {} });
    mocks.judgeListMemberships.mockResolvedValue(new Map());
  });

  it("captures people from sent and answered mail, meetings and Slack, with the teammate who had them", async () => {
    const run = await service().captureWorkspace(workspaceId, () => true);
    expect(run.capture).toMatchObject({
      integrations: 3,
      failed: 0,
      errors: [],
      unsupported: [],
      backfillsCompleted: 3,
    });

    const contacts = await contactsOf(workspaceId);
    expect(contacts.map((contact) => contact.name).sort()).toEqual(
      ["Lukas Meier", "Max Muster", "Nina Keller", "Tom Berger", "Sara"].sort(),
    );
    const nina = contacts.find((contact) => contact.name === "Nina Keller");
    expect(nina).toMatchObject({
      organization: "Acme Robotics AG",
      role: "Head of Partnerships",
      createdBySokoBotId: botId,
      createdByUserId: alice,
      interactionCount: 4,
      firstContactAt: new Date("2026-10-14T08:00:00Z"),
      lastContactAt: new Date("2026-10-20T12:00:00Z"),
    });
    // One person, every way to reach them, each marked with where it came from.
    // The signature's channels share one `createdAt`, so compare without order.
    expect(
      nina?.channels
        .map(({ type, value, source, verified }) => ({
          type,
          value,
          source,
          verified,
        }))
        .sort((a, b) => a.type.localeCompare(b.type)),
    ).toEqual([
      {
        type: "EMAIL",
        value: "nina.keller@acme-robotics.com",
        source: "EMAIL",
        verified: false,
      },
      {
        type: "LINKEDIN",
        value: "https://www.linkedin.com/in/ninakeller",
        source: "EMAIL",
        verified: false,
      },
      {
        type: "PHONE",
        value: "+41791234567",
        source: "EMAIL",
        verified: false,
      },
      {
        type: "SLACK",
        value: "T0ACME:U0NINA",
        source: "SLACK",
        verified: true,
      },
    ]);
    expect(
      nina?.interactions.map(
        ({ channel, direction, summary, userId, sokoBotId }) => ({
          channel,
          direction,
          summary,
          userId,
          sokoBotId,
        }),
      ),
    ).toEqual([
      {
        channel: "MEETING",
        direction: "BOTH",
        summary: "Pilot kickoff with Acme",
        userId: alice,
        sokoBotId: botId,
      },
      {
        channel: "EMAIL",
        direction: "IN",
        summary: "Pilot pricing for Q3",
        userId: alice,
        sokoBotId: botId,
      },
      {
        channel: "EMAIL",
        direction: "OUT",
        summary: "Pilot pricing for Q3",
        userId: alice,
        sokoBotId: botId,
      },
      {
        channel: "SLACK",
        direction: "BOTH",
        summary: "Slack direct message",
        userId: alice,
        sokoBotId: botId,
      },
    ]);
    const lukas = contacts.find((contact) => contact.name === "Lukas Meier");
    expect(lukas).toMatchObject({ role: "CTO" });
    // One capture transaction creates both, so `createdAt` ties: no order.
    expect(lukas?.channels.map((channel) => channel.type).sort()).toEqual([
      "PHONE",
      "SLACK",
    ]);
    expect(lukas?.interactions[0]).toMatchObject({
      channel: "SLACK",
      summary: "Slack in #acme-pilot",
    });

    const addresses = (
      await prisma.contactChannel.findMany({
        where: { workspaceId, type: "EMAIL" },
      })
    ).map((channel) => channel.value);
    for (const never of [
      OWNER_EMAIL,
      TEAMMATE_EMAIL,
      "support@vendor-saas.io",
      "hello@weeklyfounder.com",
      "lena@shopper-deals.com",
      "cold@prospecting-agency.com",
      "notifications@github.com",
      "mailer-daemon@googlemail.com",
      "c_1888abc@resource.calendar.google.com",
      "lukas@acme-robotics.com",
      "p01@bigpartner.com",
      "a01@x.com",
      "anna@client.ch",
      "organizer@partner.org",
      "rep@vendor.com",
      "investor@vc.fund",
    ])
      expect(addresses).not.toContain(never);
    expect(mocks.judgeRoleInboxes).toHaveBeenCalledWith([
      expect.objectContaining({ email: "support@vendor-saas.io" }),
    ]);

    const state = await prisma.contactCaptureState.findMany({
      where: { integration: { sokoBotId: botId } },
    });
    expect(state).toHaveLength(3);
    expect(state.every((row) => row.backfillCompletedAt !== null)).toBe(true);

    const lines = await contactLinesByEmail({
      workspaceId,
      emails: ["Nina.Keller@acme-robotics.com", "stranger@x.com"],
      timeZone: "Europe/Zurich",
    });
    expect([...lines.keys()]).toEqual(["nina.keller@acme-robotics.com"]);
    expect(lines.get("nina.keller@acme-robotics.com")).toMatch(
      /^Nina Keller — Head of Partnerships @ Acme Robotics AG · contact · known by Alice Owner \(4\) · last: 20 Oct 2026, Alice Owner, Slack "Slack direct message" \(contact [0-9a-f-]+\)$/,
    );
  });

  it("captures nothing twice when the same mail, meetings and Slack are read again", async () => {
    const before = await prisma.contactInteraction.count({
      where: { workspaceId },
    });
    const contactCount = (await contactsOf(workspaceId)).length;
    await service().sync({ shouldContinue: () => true });
    await service().sync({ shouldContinue: () => true });
    expect(
      await prisma.contactInteraction.count({ where: { workspaceId } }),
    ).toBe(before);
    expect((await contactsOf(workspaceId)).length).toBe(contactCount);
    const nina = (await contactsOf(workspaceId)).find(
      (c) => c.name === "Nina Keller",
    );
    expect(nina?.interactionCount).toBe(4);
  });

  it.each([
    {
      provider: "gmail",
      status: 410,
      body: { error: { message: "Gone" } },
      reason: "connected_account_not_found",
    },
    {
      provider: "gmail",
      status: 200,
      body: {
        successful: false,
        error: JSON.stringify({
          error: "invalid_grant",
          error_description: "private upstream text",
        }),
      },
      reason: "invalid_grant",
    },
    {
      provider: "slack",
      status: 200,
      body: {
        successful: false,
        error: "Tool execution failed",
        data: { ok: false, error: "token_revoked" },
      },
      reason: "token_revoked",
    },
  ])(
    "stops capture for a $provider connection with $reason while calendar keeps running",
    async ({ provider, status, body, reason }) => {
      const warnings = expectCoreLog(
        "warn",
        "Contact capture connection needs reconnection",
      );
      const integration = await prisma.sokoBotIntegration.findUniqueOrThrow({
        where: { sokoBotId_provider: { sokoBotId: botId, provider } },
      });
      if (provider === "gmail") {
        const { fetchInboxPage } = await vi.importActual<
          typeof import("@/services/soko-bot-integrations.service")
        >("@/services/soko-bot-integrations.service");
        mocks.fetchInboxPage.mockImplementation(fetchInboxPage);
      } else {
        const { runIntegrationTool } = await vi.importActual<
          typeof import("@/services/composio-integration-tools.service")
        >("@/services/composio-integration-tools.service");
        mocks.runIntegrationTool.mockImplementation(runIntegrationTool);
      }
      mocks.getComposioAccount.mockRejectedValue(
        new ComposioConnectedAccountNotFoundError(),
      );
      using fetch = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => Response.json(body, { status }));

      try {
        const now = new Date(NOW.getTime() + 1_000);
        const capture = service({}, () => now);
        await capture.captureWorkspace(workspaceId, () => true);
        const failed = await prisma.sokoBotIntegration.findUniqueOrThrow({
          where: { id: integration.id },
        });
        expect(failed.status).toBe("FAILED");
        expect(failed.lastError).toBe(
          "Reconnect this account to resume contact capture.",
        );
        const captureState = await prisma.contactCaptureState.findUniqueOrThrow(
          {
            where: { integrationId: integration.id },
          },
        );
        expect(captureState).toMatchObject({
          lastRunAt: now,
          lastError: "Reconnect this account to resume contact capture.",
        });
        expect(warnings[0]?.event).toMatchObject({
          failure: { status, connectionReason: reason },
        });
        expect(JSON.stringify(coreLogEvents())).not.toContain(
          "private upstream text",
        );

        mocks.fetchCalendarPage.mockClear();
        fetch.mockClear();
        await capture.captureWorkspace(workspaceId, () => true);
        expect(fetch).not.toHaveBeenCalled();
        expect(mocks.fetchCalendarPage).toHaveBeenCalled();
      } finally {
        await prisma.sokoBotIntegration.update({
          where: { id: integration.id },
          data: { status: "ACTIVE", lastError: null, lastErrorAt: null },
        });
      }
    },
  );

  it("keeps a Gmail account active when a reconnect wins during a failed read", async () => {
    const integration = await prisma.sokoBotIntegration.findUniqueOrThrow({
      where: { sokoBotId_provider: { sokoBotId: botId, provider: "gmail" } },
    });
    const reconnectedAt = new Date("2026-10-21T12:01:00Z");
    mocks.fetchInboxPage.mockImplementationOnce(async () => {
      await prisma.sokoBotIntegration.update({
        where: { id: integration.id },
        data: { connectedAt: reconnectedAt },
      });
      throw new SokoBotIntegrationError("Old grant expired", "UPSTREAM", {
        operation: "GMAIL_FETCH_EMAILS",
        status: 410,
        connectionReason: "auth_refresh_required",
      });
    });

    await service().captureWorkspace(workspaceId, () => true);

    expect(
      await prisma.sokoBotIntegration.findUniqueOrThrow({
        where: { id: integration.id },
      }),
    ).toMatchObject({ status: "ACTIVE", connectedAt: reconnectedAt });
    expect(mocks.fetchCalendarPage).toHaveBeenCalled();
  });

  it("backs off after an unclassified account lookup 404 and keeps the integration active", async () => {
    expectCoreLog("warn", "Contact capture source will retry", 2);
    const integration = await prisma.sokoBotIntegration.findUniqueOrThrow({
      where: { sokoBotId_provider: { sokoBotId: botId, provider: "gmail" } },
    });
    mocks.getComposioAccount.mockRejectedValue(
      Object.assign(new Error("Route not found"), { status: 404 }),
    );
    mocks.fetchInboxPage.mockRejectedValue(
      new SokoBotIntegrationError("Gone", "UPSTREAM", {
        operation: "GMAIL_FETCH_EMAILS",
        status: 410,
      }),
    );
    const capture = service();
    await capture.captureWorkspace(workspaceId, () => true);

    expect(
      await prisma.sokoBotIntegration.findUniqueOrThrow({
        where: { id: integration.id },
      }),
    ).toMatchObject({ status: "ACTIVE", lastError: null });
    expect(mocks.fetchCalendarPage).toHaveBeenCalled();

    mocks.fetchInboxPage.mockClear();
    await capture.captureWorkspace(workspaceId, () => true);
    expect(mocks.fetchInboxPage).not.toHaveBeenCalled();
  });

  it("backs off a failed mail source, then resumes its interrupted backfill once", async () => {
    const sourceErrors = expectCoreLog(
      "warn",
      "Contact capture source will retry",
      2,
    );
    const bot = await addBot(backfillWorkspaceId, ["gmail"]);
    const sentCalls: string[] = [];
    let clock = NOW;
    let failOnCall = 3;
    let receivedReads = 0;
    mocks.getComposioAccount.mockImplementation(async (id) => ({
      id,
      status: "ACTIVE",
      toolkit: { slug: "gmail" },
    }));
    mocks.fetchInboxPage.mockImplementation(async (_integration, options) => {
      const before: Date = options.before;
      const forward =
        before.getTime() === clock.getTime() &&
        !options.pageToken &&
        options.since.getTime() > clock.getTime() - 86_400_000;
      if (!options.query?.startsWith("in:sent")) {
        receivedReads += 1;
        return { messages: [], raw: [], nextPageToken: null };
      }
      if (forward) return { messages: [], raw: [], nextPageToken: null };
      const key = `${before.toISOString().slice(0, 10)}:${options.pageToken ?? "p1"}`;
      sentCalls.push(key);
      if (sentCalls.length === failOnCall)
        throw new SokoBotIntegrationError("Composio timeout", "UPSTREAM", {
          operation: "GMAIL_FETCH_EMAILS",
          status: 200,
        });
      const at = new Date(
        before.getTime() - (options.pageToken ? 2 : 1) * 86_400_000,
      );
      return {
        messages: [],
        raw: [
          {
            messageId: `m-${key}`,
            messageTimestamp: at.toISOString(),
            sender: OWNER_EMAIL,
            to: `Pat Partner <pat@partner-${before.toISOString().slice(0, 10)}.com>`,
            subject: `Window ${key}`,
          },
        ],
        nextPageToken: options.pageToken ? null : "p2",
      };
    });
    const capture = service({ backfillDays: 60, windowDays: 30 }, () => clock);
    await capture.captureWorkspace(backfillWorkspaceId, () => true);
    const afterFailure = await prisma.contactCaptureState.findFirstOrThrow({
      where: { integration: { sokoBotId: bot.id } },
    });
    const cursor = afterFailure.cursor as Record<
      string,
      { backfillUntil: string | null; pageToken: string | null }
    >;
    // Window one is done; window two failed on its first page and waits.
    expect(cursor["mail.sent"]).toMatchObject({ pageToken: null });
    expect(cursor["mail.sent"]?.backfillUntil).not.toBeNull();
    expect(afterFailure.lastError).toBe("Contact capture provider read failed");
    expect(afterFailure.backfillCompletedAt).toBeNull();
    // The provider's error can quote a mail: the log carries only safe fields.
    expect(sourceErrors[0]).toMatchObject({
      why: "Reading the source from its provider failed",
    });
    expect(sourceErrors[0]?.cause).toBeUndefined();
    expect(sourceErrors[0]?.event).toMatchObject({
      contactCaptureSource: { provider: "gmail", source: "mail.sent" },
      failure: {
        errorName: "Error",
        operation: "GMAIL_FETCH_EMAILS",
        status: 200,
      },
    });
    expect(JSON.stringify(coreLogEvents())).not.toContain("Composio timeout");
    expect(
      await prisma.contactInteraction.count({
        where: { workspaceId: backfillWorkspaceId },
      }),
    ).toBe(2);

    const receivedBeforeRetry = receivedReads;
    clock = new Date("2026-10-21T12:15:00Z");
    await capture.captureWorkspace(backfillWorkspaceId, () => true);
    expect(sentCalls).toHaveLength(3);
    expect(receivedReads).toBeGreaterThan(receivedBeforeRetry);

    clock = new Date("2026-10-21T12:30:00Z");
    failOnCall = 4;
    await capture.captureWorkspace(backfillWorkspaceId, () => true);
    expect(sentCalls).toHaveLength(4);
    expect(sourceErrors[1]?.event).toMatchObject({
      contactCaptureSource: { retryAt: "2026-10-21T13:30:00.000Z" },
    });

    clock = new Date("2026-10-21T13:00:00Z");
    await capture.captureWorkspace(backfillWorkspaceId, () => true);
    expect(sentCalls).toHaveLength(4);

    clock = new Date("2026-10-21T13:30:00Z");
    failOnCall = 0;
    await capture.captureWorkspace(backfillWorkspaceId, () => true);
    await capture.captureWorkspace(backfillWorkspaceId, () => true);
    const done = await prisma.contactCaptureState.findFirstOrThrow({
      where: { integration: { sokoBotId: bot.id } },
    });
    expect(done.backfillCompletedAt).not.toBeNull();
    expect(done.lastError).toBeNull();
    const refs = (
      await prisma.contactInteraction.findMany({
        where: { workspaceId: backfillWorkspaceId },
      })
    ).map((interaction) => interaction.sourceRef);
    // Two windows of two pages, each once, the failed page included.
    expect(refs).toHaveLength(4);
    expect(new Set(refs).size).toBe(4);
    // Nothing older than the floor was asked for.
    expect(sentCalls.at(-1)).toMatch(/^2026-09-21:p2$/);
  });

  it("merges two contacts a Slack profile shows are one person", async () => {
    const actor: ContactActor = {
      workspaceId: mergeWorkspaceId,
      userId: bob,
      sokoBotId: null,
    };
    const byEmail = await inContactTransaction((tx) =>
      upsertContact(tx, actor, {
        name: "Nina Keller",
        channels: [{ type: "EMAIL", value: "nina.keller@acme-robotics.com" }],
        upsert: false,
      }),
    );
    const bySlack = await inContactTransaction((tx) =>
      upsertContact(tx, actor, {
        name: "N. Keller",
        channels: [{ type: "SLACK", value: "T0ACME:U0NINA" }],
        upsert: false,
      }),
    );
    const bot = await prisma.sokoBot.create({
      data: { userId: bob, workspaceId: mergeWorkspaceId },
    });
    await prisma.sokoBotIntegration.create({
      data: {
        sokoBotId: bot.id,
        provider: "slack",
        composioAccountId: `ca_${randomUUID()}`,
        status: "ACTIVE",
      },
    });
    // Bob is the owner here; Patrick's address is just another person.
    await service().captureWorkspace(mergeWorkspaceId, () => true);
    const live = await contactsOf(mergeWorkspaceId);
    const nina = live.find((contact) => contact.id === byEmail.contact.id);
    expect(nina?.channels.map((channel) => channel.value).sort()).toEqual([
      "T0ACME:U0NINA",
      "nina.keller@acme-robotics.com",
    ]);
    const loser = await prisma.contact.findUniqueOrThrow({
      where: { id: bySlack.contact.id },
    });
    expect(loser.mergedIntoId).toBe(byEmail.contact.id);
  });

  it("merges certain duplicates, suggests the rest, and enriches without overwriting", async () => {
    const actor: ContactActor = {
      workspaceId: mergeWorkspaceId,
      userId: bob,
      sokoBotId: null,
    };
    const create = (
      name: string,
      channels: { type: "EMAIL" | "PHONE"; value: string }[],
      organization?: string,
    ) =>
      inContactTransaction((tx) =>
        upsertContact(tx, actor, {
          name,
          organization,
          channels,
          upsert: false,
        }),
      );
    const tom = await create(
      "Tom Berger",
      [
        { type: "EMAIL", value: "tom@acme.test" },
        { type: "PHONE", value: "+41 79 111 22 33" },
      ],
      "Acme",
    );
    const twin = await create("Tom Berger", [
      { type: "EMAIL", value: "t.berger@acme.test" },
      { type: "PHONE", value: "079 111 22 33" },
    ]);
    const thomas = await create("Thomas Berger", [
      { type: "EMAIL", value: "thomas@acme.test" },
    ]);
    await inContactTransaction((tx) =>
      createContactList(tx, actor, {
        name: "Pilots",
        color: "blue",
        description: "Running a pilot",
      }),
    );
    await prisma.contactInteraction.create({
      data: {
        workspaceId: mergeWorkspaceId,
        contactId: thomas.contact.id,
        userId: bob,
        occurredAt: new Date("2026-10-01T10:00:00Z"),
        channel: "EMAIL",
        direction: "OUT",
        summary: "Pilot scope",
        sourceRef: "gmail:test:thomas-1",
      },
    });
    mocks.generateText.mockResolvedValue({
      text: 'Here: {"organization": "Acme Test AG", "role": null, "summary": "Runs the Acme pilot with Bob.", "evidence": [1]}',
      providerMetadata: { gateway: { cost: "0.0002" } },
    });
    mocks.judgeListMemberships.mockImplementation(
      async (_contact: unknown, lists: { id: string; name: string }[]) =>
        new Map(
          lists.map((list) => [list.id, list.name === "Pilots" ? 0.9 : 0.3]),
        ),
    );
    const stats = emptyEnrichmentStats();
    await enrichWorkspaceContacts({
      workspaceId: mergeWorkspaceId,
      budget: { enrichments: 20, usd: 0.05 },
      stats,
      shouldContinue: () => true,
    });
    expect(stats.merged).toBe(1);
    expect(stats.mergeSuggestions).toBeGreaterThan(0);
    const merged = await prisma.contact.findUniqueOrThrow({
      where: { id: twin.contact.id },
    });
    expect(merged.mergedIntoId).toBe(tom.contact.id);

    const enriched = await prisma.contact.findUniqueOrThrow({
      where: { id: thomas.contact.id },
      include: {
        listMemberships: { include: { list: true } },
        activities: true,
      },
    });
    expect(enriched).toMatchObject({
      organization: "Acme Test AG",
      role: null,
      summary: "Runs the Acme pilot with Bob.",
    });
    expect(enriched.enrichedAt).not.toBeNull();
    expect(
      enriched.listMemberships.map((membership) => [
        membership.list.name,
        membership.addedAutomatically,
      ]),
    ).toEqual([["Pilots", true]]);
    const update = enriched.activities.find(
      (activity) => activity.kind === "UPDATED",
    );
    expect(update?.changes).toMatchObject({
      organization: {
        before: null,
        after: "Acme Test AG",
        source: "enrichment:google/gemini-3.8-flash",
        evidence: ["gmail:test:thomas-1"],
      },
    });
    // Tom kept the organization a person set; the model's guess did not win.
    const kept = await prisma.contact.findUniqueOrThrow({
      where: { id: tom.contact.id },
    });
    expect(kept.organization).toBe("Acme");
    expect(stats.costUsd).toBeGreaterThan(0);

    const groups = await findDuplicateContacts(actor, {
      contactId: thomas.contact.id,
    });
    expect(
      groups.map((group) => group.contacts.map((contact) => contact.id).sort()),
    ).toContainEqual([tom.contact.id, thomas.contact.id].sort());
  });

  it("classifies a contact once, and never asks again for a missing role", async () => {
    const actor: ContactActor = {
      workspaceId: mergeWorkspaceId,
      userId: bob,
      sokoBotId: null,
    };
    await inContactTransaction((tx) =>
      upsertContact(tx, actor, {
        name: "Imported Person",
        organization: "Imported AG",
        summary: "Met at the fair.",
        channels: [{ type: "EMAIL", value: "imported@imported.test" }],
        upsert: false,
      }),
    );
    mocks.generateText.mockReset();
    mocks.generateText.mockResolvedValue({ text: "{}", providerMetadata: {} });
    const run = () =>
      enrichWorkspaceContacts({
        workspaceId: mergeWorkspaceId,
        budget: { enrichments: 20, usd: 0.05 },
        stats: emptyEnrichmentStats(),
        shouldContinue: () => true,
      });
    await run();
    await run();
    const prompts = mocks.generateText.mock.calls.map(
      ([request]) => (request as { prompt: string }).prompt,
    );
    expect(
      prompts.filter((prompt) => prompt.includes("Imported Person")),
    ).toHaveLength(1);
  });

  it("classifies captured entries, files them on lists and proposes at most one new list a day", async () => {
    // Captured by a Soko Bot, so the classifier may rename and reclassify.
    const actor: ContactActor = {
      workspaceId: classifyWorkspaceId,
      userId: bob,
      sokoBotId: randomUUID(),
    };
    const people = [
      ["Praxis", "info@praxis-weber.test", "Terminanfrage"],
      ["Omar Haddad", "omar@seedfund.test", "Monthly investor update"],
      ["Ines Fund", "ines@angelfund.test", "Seed round intro"],
      ["Paul Capital", "paul@capitalpartners.test", "Term sheet"],
      ["Vera Seed", "vera@seedvc.test", "Pitch deck"],
      ["Kai Other", "kai@other.test", "Lunch"],
      ["Lea Other", "lea@other2.test", "Coffee"],
    ] as const;
    const ids = new Map<string, string>();
    for (const [name, email, topic] of people) {
      const { contact } = await inContactTransaction((tx) =>
        upsertContact(tx, actor, {
          name,
          channels: [{ type: "EMAIL", value: email }],
          upsert: false,
        }),
      );
      ids.set(name, contact.id);
      await prisma.contactInteraction.create({
        data: {
          workspaceId: classifyWorkspaceId,
          contactId: contact.id,
          userId: bob,
          occurredAt: new Date("2026-10-01T10:00:00Z"),
          channel: "EMAIL",
          direction: "OUT",
          summary: topic,
          sourceRef: `gmail:classify:${email}`,
        },
      });
    }
    const human: ContactActor = { ...actor, sokoBotId: null };
    const zurich = await inContactTransaction((tx) =>
      createContactList(tx, human, {
        name: "Zurich",
        color: "blue",
        description: "People in Zurich",
      }),
    );
    const smart = await inContactTransaction((tx) =>
      createContactList(tx, human, {
        name: "Stale",
        color: "gray",
        smartFilter: { lastContactOlderThanDays: 90 },
      }),
    );
    mocks.generateText.mockImplementation(
      async (request: { system: string; prompt: string }) => {
        if (request.system.includes("contact lists tidy"))
          return {
            text: JSON.stringify({
              lists: [
                {
                  name: "Investors",
                  description: "Funds and angels we talk to about raising.",
                  members: request.prompt
                    .split("\n")
                    .flatMap((line) =>
                      /(Omar|Ines|Paul|Vera)/.test(line)
                        ? [Number(/^\[(\d+)\]/.exec(line)?.[1])]
                        : [],
                    ),
                },
                {
                  name: "Angel investors",
                  description: "Too close to the first one.",
                  members: [1, 2, 3],
                },
              ],
            }),
            providerMetadata: {},
          };
        return {
          text: request.prompt.includes("Name: Praxis")
            ? '{"kind":"organization","name":"Praxis Weber","organization":"Praxis Weber","relationship":null,"evidence":[1]}'
            : '{"kind":"person","name":null,"relationship":"investor","evidence":[1]}',
          providerMetadata: {},
        };
      },
    );
    // Jev is sure about nothing except, wrongly, the smart list.
    mocks.judgeListMemberships.mockImplementation(
      async (_contact: unknown, lists: { id: string }[]) =>
        new Map(lists.map((list) => [list.id, list.id === smart.id ? 1 : 0.5])),
    );
    const stats = emptyEnrichmentStats();
    await enrichWorkspaceContacts({
      workspaceId: classifyWorkspaceId,
      budget: { enrichments: 20, usd: 0.05 },
      stats,
      shouldContinue: () => true,
    });
    // The smart list is never asked about or filled.
    for (const [, lists] of mocks.judgeListMemberships.mock.calls)
      expect((lists as { id: string }[]).map((list) => list.id)).not.toContain(
        smart.id,
      );
    const praxisId = ids.get("Praxis");
    if (!praxisId) throw new Error("Missing Praxis fixture");
    const praxis = await prisma.contact.findUniqueOrThrow({
      where: { id: praxisId },
      include: { activities: true },
    });
    expect(praxis).toMatchObject({
      name: "Praxis Weber",
      kind: "ORGANIZATION",
      stage: "CONTACT",
    });
    expect(praxis.classifiedAt).not.toBeNull();
    expect(
      praxis.activities.find(
        (activity) => "kind" in (activity.changes as object),
      )?.changes,
    ).toMatchObject({
      name: { before: "Praxis", after: "Praxis Weber" },
      kind: { before: "PERSON", after: "ORGANIZATION" },
    });
    const omarId = ids.get("Omar Haddad");
    if (!omarId) throw new Error("Missing Omar Haddad fixture");
    expect(
      (
        await prisma.contact.findUniqueOrThrow({
          where: { id: omarId },
        })
      ).stage,
    ).toBe("INVESTOR");

    const created = await prisma.contactList.findMany({
      where: { workspaceId: classifyWorkspaceId, createdAutomatically: true },
      include: { members: true },
    });
    expect(created.map((list) => list.name)).toEqual(["Investors"]);
    expect(created[0]?.members).toHaveLength(4);
    expect(
      created[0]?.members.every((member) => member.addedAutomatically),
    ).toBe(true);
    expect(stats).toMatchObject({ listsCreated: 1, listProposalsRejected: 1 });
    expect(
      await prisma.contactListMember.count({
        where: { listId: { in: [zurich.id, smart.id] } },
      }),
    ).toBe(0);

    // A second batch the same day proposes nothing more.
    await prisma.contact.updateMany({
      where: { workspaceId: classifyWorkspaceId },
      data: { classifiedAt: null },
    });
    mocks.generateText.mockClear();
    await enrichWorkspaceContacts({
      workspaceId: classifyWorkspaceId,
      budget: { enrichments: 20, usd: 0.05 },
      stats: emptyEnrichmentStats(),
      shouldContinue: () => true,
    });
    expect(
      mocks.generateText.mock.calls.some(([request]) =>
        (request as { system: string }).system.includes("contact lists tidy"),
      ),
    ).toBe(false);
  });

  it("leaves contacts queued when the model fails or the money is spent", async () => {
    const modelWarnings = expectCoreLog("warn", "Could not classify a contact");
    const actor: ContactActor = {
      workspaceId: mergeWorkspaceId,
      userId: bob,
      sokoBotId: null,
    };
    const queued = await inContactTransaction((tx) =>
      upsertContact(tx, actor, {
        name: "Queued Person",
        channels: [{ type: "EMAIL", value: "queued@company.test" }],
        upsert: false,
      }),
    );
    mocks.generateText.mockRejectedValue(new Error("gateway down"));
    const stats = emptyEnrichmentStats();
    await enrichWorkspaceContacts({
      workspaceId: mergeWorkspaceId,
      budget: { enrichments: 20, usd: 0.05 },
      stats,
      shouldContinue: () => true,
    });
    expect(stats.modelFailures).toBe(1);
    expect(modelWarnings[0]).toMatchObject({
      why: "The enrichment model call failed",
    });
    expect(
      (
        await prisma.contact.findUniqueOrThrow({
          where: { id: queued.contact.id },
        })
      ).enrichedAt,
    ).toBeNull();
    // An answer cut off by the output limit is a failure, not "nothing found".
    mocks.generateText.mockResolvedValue({
      text: '```json\n{\n  "organization": "Card',
      providerMetadata: {},
    });
    const cutOff = emptyEnrichmentStats();
    await enrichWorkspaceContacts({
      workspaceId: mergeWorkspaceId,
      budget: { enrichments: 20, usd: 0.05 },
      stats: cutOff,
      shouldContinue: () => true,
    });
    expect(cutOff.modelFailures).toBe(1);
    expect(
      (
        await prisma.contact.findUniqueOrThrow({
          where: { id: queued.contact.id },
        })
      ).enrichedAt,
    ).toBeNull();
    mocks.generateText.mockReset();
    await enrichWorkspaceContacts({
      workspaceId: mergeWorkspaceId,
      budget: { enrichments: 20, usd: 0 },
      stats: emptyEnrichmentStats(),
      shouldContinue: () => true,
    });
    expect(mocks.generateText).not.toHaveBeenCalled();
    expect(
      (
        await prisma.contact.findUniqueOrThrow({
          where: { id: queued.contact.id },
        })
      ).enrichedAt,
    ).toBeNull();
  });

  describe("X", () => {
    const user = (id: string, name: string, username: string) => ({
      id,
      name,
      username,
    });
    const dm = (
      conversation: string,
      sender: string,
      at: string,
      participants?: string[],
    ) => ({
      id: `${conversation}:${sender}:${at}`,
      text: `message from ${sender}`,
      event_type: "MessageCreate",
      dm_conversation_id: conversation,
      sender_id: sender,
      created_at: at,
      ...(participants ? { participant_ids: participants } : {}),
    });
    const person = (
      id: string,
      name: string,
      username: string,
      description: string,
      extra: Record<string, unknown> = {},
    ) => ({
      ...user(id, name, username),
      description,
      profile_image_url: `https://pbs.twimg.com/${username}_normal.jpg`,
      public_metrics: { followers_count: 80, following_count: 90 },
      ...extra,
    });
    const ruth = user("200", "Ruth Weber", "RuthW");
    const omar = user("400", "Omar Haddad", "omarh");
    const spammer = user("300", "Crypto Deals", "deals");

    function xTool(_integration: unknown, tool: string) {
      switch (tool) {
        case "TWITTER_USER_LOOKUP_ME":
          return { data: user("100", "Alice Owner", "alice") };
        case "TWITTER_GET_RECENT_DM_EVENTS":
          return {
            data: [
              dm("100-200", "200", "2026-10-20T16:00:00Z"),
              dm("100-200", "100", "2026-10-20T09:00:00Z"),
              dm("g1", "100", "2026-10-19T10:00:00Z", ["100", "200", "400"]),
              dm("100-300", "300", "2026-10-18T10:00:00Z"),
              // Before the floor: read, but not captured.
              dm("100-200", "100", "2026-09-01T10:00:00Z"),
            ],
            includes: { users: [ruth, omar, spammer] },
            meta: { result_count: 5 },
          };
        case "TWITTER_FOLLOWERS_BY_USER_ID":
          return {
            data: [
              person("500", "Nina Keller", "ninak", "Design lead at Acme", {
                location: "Zurich",
              }),
              person("600", "Sam Lee", "samlee", "Builder"),
              person("700", "Lena Fox", "lenafox", "Writes about cities", {
                location: "Berlin, Germany",
                url: "https://t.co/x",
                entities: {
                  url: { urls: [{ expanded_url: "https://lenafox.com" }] },
                },
              }),
              person("900", "Paul Weiss", "pweiss", "Builds things", {
                url: "https://t.co/p",
                entities: {
                  url: {
                    urls: [
                      { expanded_url: "https://linkedin.com/in/paulweiss" },
                    ],
                  },
                },
              }),
              person("910", "Lea Muller", "leamuller", "Builds things", {
                url: "https://t.co/l",
                entities: {
                  url: {
                    urls: [
                      { expanded_url: "https://linkedin.com/in/leamuller" },
                    ],
                  },
                },
              }),
              person("920", "Sean O'Connor", "seanoc", "Engineer at Acme", {
                location: "Zurich",
              }),
              person("930", "Gus", "gus_nw", "AI x crypto @NEARWEEK"),
              user("800", "Crypto Deals", "deals2"),
              ruth,
            ],
          };
        case "TWITTER_FOLLOWING_BY_USER_ID":
          return {
            data: [
              person("700", "Lena Fox", "lenafox", "Writes about cities"),
              person("950", "Zoe Park", "zoepark", "Runs a bakery"),
              person("960", "Acme Labs", "acmelabs", "Tools for builders"),
              person("970", "Northwind", "northwind", "Shoes", {
                verified_type: "business",
              }),
            ],
          };
        default:
          throw new Error(`unexpected tool ${tool}`);
      }
    }

    it("captures whom the owner writes with on X, and turns followers into contacts", async () => {
      await prisma.organization.create({
        data: {
          id: xOrganizationId,
          name: "Capture X",
          slug: `capture-x-${xOrganizationId}`,
          members: { create: { userId: alice, role: "member" } },
        },
      });
      await prisma.workspace.create({
        data: { id: xWorkspaceId, organizationId: xOrganizationId },
      });
      const actor: ContactActor = {
        workspaceId: xWorkspaceId,
        userId: alice,
        sokoBotId: null,
      };
      await inContactTransaction(async (tx) => {
        await upsertContact(tx, actor, {
          name: "Nina Keller",
          channels: [{ type: "EMAIL", value: "nina@acme.com" }],
          upsert: false,
        });
        await upsertContact(tx, actor, {
          name: "Gus",
          organization: "NEARWEEK",
          channels: [{ type: "EMAIL", value: "gus@nearweek.com" }],
          upsert: false,
        });
        for (const name of ["Sean O'Connor", "Sean Connor"])
          await upsertContact(tx, actor, {
            name,
            organization: "Acme",
            location: "Zurich",
            channels: [],
            upsert: false,
          });
        await upsertContact(tx, actor, {
          name: "Léa Müller",
          channels: [
            { type: "LINKEDIN", value: "https://linkedin.com/in/leamuller" },
          ],
          upsert: false,
        });
        await upsertContact(tx, actor, {
          name: "Paul M. Weiss",
          channels: [
            { type: "LINKEDIN", value: "https://linkedin.com/in/paulweiss" },
          ],
          upsert: false,
        });
        for (const email of ["sam@one.com", "sam@two.com"])
          await upsertContact(tx, actor, {
            name: "Sam Lee",
            channels: [{ type: "EMAIL", value: email }],
            upsert: false,
          });
        // The owner's own X account, added by hand before.
        await upsertContact(tx, actor, {
          name: "Alice O.",
          channels: [{ type: "X", value: "@alice" }],
          upsert: false,
        });
      });
      await addBot(xWorkspaceId, ["twitter"], "v34");
      mocks.runIntegrationTool.mockImplementation(async (...args: unknown[]) =>
        xTool(args[0], args[1] as string),
      );

      const run = await service().captureWorkspace(xWorkspaceId, () => true);
      expect(run.capture).toMatchObject({ errors: [], unsupported: [] });
      // A version without the X messages skill keeps no DMs.
      expect(
        await prisma.sokoBotIntegration.findFirstOrThrow({
          where: {
            sokoBot: { workspaceId: xWorkspaceId },
            provider: "twitter",
          },
          select: { cursor: true },
        }),
      ).toEqual({ cursor: null });

      const contacts = await contactsOf(xWorkspaceId);
      expect(contacts.map((contact) => contact.name).sort()).toEqual([
        "Alice O.",
        "Gus",
        "Lena Fox",
        "Léa Müller",
        "Nina Keller",
        "Omar Haddad",
        "Paul M. Weiss",
        "Ruth Weber",
        "Sam Lee",
        "Sam Lee",
        "Sam Lee",
        "Sean Connor",
        "Sean O'Connor",
        "Sean O'Connor",
        "Zoe Park",
      ]);
      expect(contacts.find((c) => c.name === "Alice O.")?.userId).toBe(alice);
      const follows = await prisma.contactXFollow.findMany({
        where: { userId: alice, contact: { workspaceId: xWorkspaceId } },
        include: { contact: { select: { name: true } } },
      });
      const followOf = (name: string) =>
        follows
          .filter((follow) => follow.contact.name === name)
          .map(({ followsUser, followedByUser }) => ({
            followsUser,
            followedByUser,
          }));
      expect(followOf("Lena Fox")).toEqual([
        { followsUser: true, followedByUser: true },
      ]);
      // Joined an existing contact, and one already known from a DM.
      expect(followOf("Nina Keller")).toEqual([
        { followsUser: true, followedByUser: false },
      ]);
      expect(followOf("Ruth Weber")).toEqual([
        { followsUser: true, followedByUser: false },
      ]);
      expect(followOf("Zoe Park")).toEqual([
        { followsUser: false, followedByUser: true },
      ]);
      const following = await prisma.contactList.findFirstOrThrow({
        where: { workspaceId: xWorkspaceId, name: "X following" },
        include: { members: { include: { contact: true } } },
      });
      // Brand accounts never become contacts.
      expect(following.members.map((member) => member.contact.name)).toEqual([
        "Zoe Park",
      ]);
      expect(run.capture.skipped.brand_account).toBe(2);
      const ruthContact = contacts.find((c) => c.name === "Ruth Weber");
      expect(
        ruthContact?.channels.map(({ type, value, source }) => ({
          type,
          value,
          source,
        })),
      ).toEqual([{ type: "X", value: "ruthw", source: "X" }]);
      expect(
        ruthContact?.interactions.map(({ channel, direction, summary }) => ({
          channel,
          direction,
          summary,
        })),
      ).toEqual([
        { channel: "X", direction: "OUT", summary: "X group message" },
        { channel: "X", direction: "BOTH", summary: "X direct message" },
      ]);
      const nina = contacts.find((c) => c.name === "Nina Keller");
      expect(nina?.interactions).toEqual([]);
      expect(
        nina?.channels.map(({ type, value, source }) => ({
          type,
          value,
          source,
        })),
      ).toEqual([
        { type: "EMAIL", value: "nina@acme.com", source: "MANUAL" },
        { type: "X", value: "ninak", source: "X" },
      ]);
      // Bio names her company: certain enough to join the contact.
      expect(nina).toMatchObject({
        location: "Zurich",
        summary: "Design lead at Acme",
      });
      // A first name alone, with the company in the bio and an address there.
      expect(
        contacts.find((c) => c.name === "Gus")?.channels.map((ch) => ch.type),
      ).toEqual(["EMAIL", "X"]);
      // The middle name differs, the LinkedIn profile agrees.
      expect(
        contacts
          .find((c) => c.name === "Paul M. Weiss")
          ?.channels.map((channel) => channel.type),
      ).toContain("X");
      expect(
        contacts
          .find((c) => c.name === "Léa Müller")
          ?.channels.map((channel) => channel.type),
      ).toContain("X");
      // Two contacts qualify equally: neither is taken, a third is made.
      expect(
        contacts
          .filter((c) => c.name.startsWith("Sean"))
          .map((c) => c.channels.map((channel) => channel.type).join())
          .sort(),
      ).toEqual(["", "", "X"]);
      // Two contacts share the name and nothing else agrees: a new one.
      expect(
        contacts
          .filter((c) => c.name === "Sam Lee")
          .map((c) => c.channels.map((channel) => channel.type).join())
          .sort(),
      ).toEqual(["EMAIL", "EMAIL", "X"]);
      const lena = contacts.find((c) => c.name === "Lena Fox");
      expect(lena).toMatchObject({
        stage: "COMMUNITY",
        location: "Berlin, Germany",
        summary: "Writes about cities",
        avatarUrl: "https://pbs.twimg.com/lenafox_400x400.jpg",
      });
      expect(lena?.enrichedAt).not.toBeNull();
      expect(lena?.classifiedAt).not.toBeNull();
      // Every follower's audience lands on their X channel, joined or new.
      for (const person of [lena, nina])
        expect(
          person?.channels.find((channel) => channel.type === "X")?.followers,
        ).toBe(80);
      // Both channels are created in one transaction, so their `createdAt` is
      // equal and the database gives no order between them.
      expect(
        lena?.channels.map(({ type, value }) => `${type}:${value}`).sort(),
      ).toEqual(["WEBSITE:https://lenafox.com", "X:lenafox"]);
      const list = await prisma.contactList.findFirstOrThrow({
        where: { workspaceId: xWorkspaceId, name: "X followers" },
        include: { members: true },
      });
      expect(list.members).toHaveLength(3);
      expect(run.capture.skipped.bot_user).toBe(1);

      mocks.runIntegrationTool.mockClear();
      await service().captureWorkspace(xWorkspaceId, () => true);
      expect(mocks.runIntegrationTool).not.toHaveBeenCalled();
    });

    it("reads one small DM page and no users in an hour with nothing new", async () => {
      const quietOrganizationId = randomUUID();
      const quietWorkspaceId = randomUUID();
      await prisma.organization.create({
        data: {
          id: quietOrganizationId,
          name: "Capture X quiet",
          slug: `capture-x-quiet-${quietOrganizationId}`,
          members: { create: { userId: alice, role: "member" } },
        },
      });
      await prisma.workspace.create({
        data: { id: quietWorkspaceId, organizationId: quietOrganizationId },
      });
      const quietBot = await addBot(quietWorkspaceId, ["twitter"]);
      // Only a version with the X messages skill keeps DMs.
      await prisma.sokoBot.update({
        where: { id: quietBot.id },
        data: { versionId: "v37" },
      });
      const start = Date.now();
      let clock = new Date(start);
      let events = [
        dm("100-200", "200", new Date(start - 60_000).toISOString()),
        dm("100-200", "100", new Date(start - 120_000).toISOString()),
      ];
      const dmCalls: Record<string, unknown>[] = [];
      let emptyProbe = false;
      mocks.runIntegrationTool.mockImplementation(
        async (...args: unknown[]) => {
          const tool = args[1] as string;
          const input = args[2] as Record<string, unknown>;
          if (tool === "TWITTER_USER_LOOKUP_ME")
            return { data: user("100", "Alice Owner", "alice") };
          if (
            tool === "TWITTER_FOLLOWERS_BY_USER_ID" ||
            tool === "TWITTER_FOLLOWING_BY_USER_ID"
          )
            return { data: [] };
          if (tool !== "TWITTER_GET_RECENT_DM_EVENTS")
            throw new Error(`unexpected tool ${tool}`);
          dmCalls.push(input);
          if (emptyProbe && input.max_results === 10) {
            emptyProbe = false;
            return { meta: { result_count: 0, next_token: "more" } };
          }
          return {
            data: events.slice(0, input.max_results as number),
            includes: { users: [ruth] },
          };
        },
      );
      const capture = () =>
        new ContactCaptureService({
          now: () => clock,
          sleep: async () => undefined,
          limits: {
            backfillDays: 30,
            enrichmentWorkspaces: 0,
            embeddingsPerWorkspace: 0,
            companiesPerWorkspace: 0,
            xFollowingWalk: true,
          },
        }).captureWorkspace(quietWorkspaceId, () => true);

      await capture();
      expect(
        dmCalls.map((call) => [call.max_results, call.expansions]),
      ).toEqual([
        [10, undefined],
        [20, ["sender_id", "participant_ids"]],
      ]);
      expect(dmCalls[1]?.dm_event_fields).toContain("text");
      // The owner's bot keeps the new DMs for the briefing and search_inbox.
      const kept = await prisma.sokoBotIntegration.findFirstOrThrow({
        where: { sokoBotId: quietBot.id },
        select: { cursor: true },
      });
      const xDms = (
        kept.cursor as {
          xDms: { from: string; text: string; fromOwner: boolean }[];
        }
      ).xDms;
      expect(
        xDms.map(({ from, text, fromOwner }) => ({ from, text, fromOwner })),
      ).toEqual([
        {
          from: "Ruth Weber (@RuthW)",
          text: "message from 200",
          fromOwner: false,
        },
        { from: "X user 100", text: "message from 100", fromOwner: true },
      ]);

      dmCalls.length = 0;
      clock = new Date(start + 61 * 60 * 1000);
      await capture();
      expect(
        dmCalls.map((call) => [call.max_results, call.expansions]),
      ).toEqual([[10, undefined]]);

      dmCalls.length = 0;
      events = [
        dm("100-200", "200", new Date(start + 90 * 60 * 1000).toISOString()),
        ...events,
      ];
      clock = new Date(start + 122 * 60 * 1000);
      await capture();
      expect(dmCalls.map((call) => call.max_results)).toEqual([10, 20]);

      // X filters by event type after picking the page: the probe can come
      // back empty with more pages behind it. That is not a quiet hour.
      dmCalls.length = 0;
      events = [
        dm("100-200", "200", new Date(start + 150 * 60 * 1000).toISOString()),
        ...events,
      ];
      emptyProbe = true;
      clock = new Date(start + 183 * 60 * 1000);
      await capture();
      expect(dmCalls.map((call) => call.max_results)).toEqual([10, 20]);
    });

    it("walks a busy account's DMs across runs from where it stopped, and still reads followers", async () => {
      const busyOrganizationId = randomUUID();
      const busyWorkspaceId = randomUUID();
      await prisma.organization.create({
        data: {
          id: busyOrganizationId,
          name: "Capture X busy",
          slug: `capture-x-busy-${busyOrganizationId}`,
          members: { create: { userId: alice, role: "member" } },
        },
      });
      await prisma.workspace.create({
        data: { id: busyWorkspaceId, organizationId: busyOrganizationId },
      });
      const busyBot = await addBot(busyWorkspaceId, ["twitter"]);
      // A version that keeps DMs, so every page also writes the inbox.
      await prisma.sokoBot.update({
        where: { id: busyBot.id },
        data: { versionId: "v37" },
      });
      const start = Date.now();
      const minutes = (n: number) => new Date(start + n * 60_000).toISOString();
      // 24 messages, newest first: Ruth and the owner taking turns.
      let events = Array.from({ length: 24 }, (_, index) =>
        dm("100-200", index % 2 ? "100" : "200", minutes(-10 - index * 30)),
      );
      const dmCalls: (string | null)[] = [];
      let followerCalls = 0;
      mocks.runIntegrationTool.mockImplementation(
        async (...args: unknown[]) => {
          const tool = args[1] as string;
          const input = args[2] as Record<string, unknown>;
          if (tool === "TWITTER_USER_LOOKUP_ME")
            return { data: user("100", "Alice Owner", "alice") };
          if (tool === "TWITTER_FOLLOWERS_BY_USER_ID") {
            followerCalls += 1;
            return { data: [] };
          }
          if (tool === "TWITTER_FOLLOWING_BY_USER_ID") return { data: [] };
          if (tool !== "TWITTER_GET_RECENT_DM_EVENTS")
            throw new Error(`unexpected tool ${tool}`);
          const token = (input.pagination_token as string | undefined) ?? null;
          dmCalls.push(token);
          // Like X's tokens, a page token points at an event, not an offset.
          const from = token ? events.findIndex((e) => e.id === token) : 0;
          const page = events.slice(from, from + (input.max_results as number));
          const next = events[from + page.length];
          return {
            data: page,
            includes: { users: [ruth] },
            meta: next ? { next_token: next.id } : {},
          };
        },
      );
      let clock = new Date(start);
      const capture = () =>
        new ContactCaptureService({
          now: () => clock,
          sleep: async () => undefined,
          limits: {
            backfillDays: 30,
            pagesPerIntegration: 20,
            enrichmentWorkspaces: 0,
            embeddingsPerWorkspace: 0,
            companiesPerWorkspace: 0,
            xFollowingWalk: true,
            xDmCallsPerRun: 3,
            xDmPageSize: 5,
          },
        }).captureWorkspace(busyWorkspaceId, () => true);
      const xCursor = async () =>
        (
          (
            await prisma.contactCaptureState.findFirstOrThrow({
              where: {
                integration: { sokoBot: { workspaceId: busyWorkspaceId } },
              },
              select: { cursor: true },
            })
          ).cursor as {
            x: {
              since: string;
              newestDmId?: string;
              dmWalk?: { token: string };
            };
          }
        ).x;
      const ruthInteractions = async () =>
        (await contactsOf(busyWorkspaceId)).find((c) => c.name === "Ruth Weber")
          ?.interactions.length ?? 0;

      // Run 1: the probe and two pages; the walk saves its place.
      await capture();
      expect(dmCalls).toEqual([null, null, events[5]?.id]);
      expect((await xCursor()).dmWalk?.token).toBe(events[10]?.id);
      expect(await ruthInteractions()).toBe(0);
      expect(followerCalls).toBe(1);

      // The inbox write fails on the resumed page: the walk keeps its place,
      // so the next run reads that page again instead of skipping it.
      expectCoreLog("error", "Could not read a contact capture source");
      inbox.fail = true;
      dmCalls.length = 0;
      clock = new Date(start + 15 * 60_000);
      await capture();
      inbox.fail = false;
      expect(dmCalls).toEqual([events[10]?.id]);
      expect((await xCursor()).dmWalk?.token).toBe(events[10]?.id);

      // A message arrives between ticks: the open walk goes on from its
      // place without a probe, reaches the end, and only then writes contacts
      // and commits the newest id it started from and the time it began.
      events = [dm("100-200", "200", minutes(20)), ...events];
      dmCalls.length = 0;
      clock = new Date(start + 30 * 60_000);
      await capture();
      expect(dmCalls).toEqual([events[11]?.id, events[16]?.id, events[21]?.id]);
      const done = await xCursor();
      expect(done.dmWalk).toBeUndefined();
      expect(done.newestDmId).toBe(events[1]?.id);
      expect(done.since).toBe(new Date(start).toISOString());
      expect(await ruthInteractions()).toBeGreaterThan(0);

      // The next walk starts from the newest again and finds the new message.
      dmCalls.length = 0;
      clock = new Date(start + 61 * 60_000);
      await capture();
      expect(dmCalls).toEqual([null, null]);
      expect((await xCursor()).newestDmId).toBe(events[0]?.id);
    });

    it("writes the contacts of more conversations than a walk holds before moving on", async () => {
      const manyOrganizationId = randomUUID();
      const manyWorkspaceId = randomUUID();
      await prisma.organization.create({
        data: {
          id: manyOrganizationId,
          name: "Capture X many",
          slug: `capture-x-many-${manyOrganizationId}`,
          members: { create: { userId: alice, role: "member" } },
        },
      });
      await prisma.workspace.create({
        data: { id: manyWorkspaceId, organizationId: manyOrganizationId },
      });
      await addBot(manyWorkspaceId, ["twitter"]);
      // One UTC afternoon: all 305 conversations fall on the same day, so
      // the walk overflows more than once on that day whenever CI runs.
      const start = Date.parse("2026-11-20T23:00:00.000Z");
      // 10 conversations a page: past 300 the walk overflows on page 31 and
      // again on page 32, both on the same day.
      const talkers = 320;
      // Newest first: each person writes, the owner answers a minute before.
      const events = Array.from({ length: talkers }, (_, i) => {
        const id = String(1000 + i);
        const at = start - 60_000 - i * 120_000;
        return [
          dm(`100-${id}`, id, new Date(at).toISOString()),
          dm(`100-${id}`, "100", new Date(at - 60_000).toISOString()),
        ];
      }).flat();
      const people = Array.from({ length: talkers }, (_, i) =>
        user(String(1000 + i), `Person ${i}`, `person${i}`),
      );
      mocks.runIntegrationTool.mockImplementation(
        async (...args: unknown[]) => {
          const tool = args[1] as string;
          const input = args[2] as Record<string, unknown>;
          if (tool === "TWITTER_USER_LOOKUP_ME")
            return { data: user("100", "Alice Owner", "alice") };
          if (
            tool === "TWITTER_FOLLOWERS_BY_USER_ID" ||
            tool === "TWITTER_FOLLOWING_BY_USER_ID"
          )
            return { data: [] };
          const token = (input.pagination_token as string | undefined) ?? null;
          const from = token ? events.findIndex((e) => e.id === token) : 0;
          const page = events.slice(from, from + (input.max_results as number));
          const next = events[from + page.length];
          return {
            data: page,
            includes: { users: people },
            meta: next ? { next_token: next.id } : {},
          };
        },
      );
      await new ContactCaptureService({
        now: () => new Date(start),
        sleep: async () => undefined,
        limits: {
          backfillDays: 30,
          pagesPerIntegration: 20,
          capturesPerWorkspace: 1_000,
          enrichmentWorkspaces: 0,
          embeddingsPerWorkspace: 0,
          companiesPerWorkspace: 0,
          xFollowingWalk: true,
          xCallsPerRun: 45,
          xDmCallsPerRun: 40,
          xDmPageSize: 20,
        },
      }).captureWorkspace(manyWorkspaceId, () => true);

      const contacts = await contactsOf(manyWorkspaceId);
      expect(
        contacts.filter((contact) => contact.interactions.length > 0),
      ).toHaveLength(talkers);
      // 320 contacts are written one by one.
    }, 60_000);

    it("starts a DM walk over when X refuses its saved page token, or it is a day old", async () => {
      const resetOrganizationId = randomUUID();
      const resetWorkspaceId = randomUUID();
      await prisma.organization.create({
        data: {
          id: resetOrganizationId,
          name: "Capture X reset",
          slug: `capture-x-reset-${resetOrganizationId}`,
          members: { create: { userId: alice, role: "member" } },
        },
      });
      await prisma.workspace.create({
        data: { id: resetWorkspaceId, organizationId: resetOrganizationId },
      });
      await addBot(resetWorkspaceId, ["twitter"]);
      const start = Date.now();
      const events = Array.from({ length: 20 }, (_, index) =>
        dm(
          "100-200",
          index % 2 ? "100" : "200",
          new Date(start - 600_000 - index * 1_800_000).toISOString(),
        ),
      );
      const dmCalls: (string | null)[] = [];
      let refuseTokens = false;
      mocks.runIntegrationTool.mockImplementation(
        async (...args: unknown[]) => {
          const tool = args[1] as string;
          const input = args[2] as Record<string, unknown>;
          if (tool === "TWITTER_USER_LOOKUP_ME")
            return { data: user("100", "Alice Owner", "alice") };
          if (
            tool === "TWITTER_FOLLOWERS_BY_USER_ID" ||
            tool === "TWITTER_FOLLOWING_BY_USER_ID"
          )
            return { data: [] };
          const token = (input.pagination_token as string | undefined) ?? null;
          dmCalls.push(token);
          if (token && refuseTokens)
            throw new SokoBotIntegrationError(
              "X: 400 Bad Request: Invalid pagination_token",
            );
          const from = token ? events.findIndex((e) => e.id === token) : 0;
          const page = events.slice(from, from + (input.max_results as number));
          const next = events[from + page.length];
          return {
            data: page,
            includes: { users: [ruth] },
            meta: next ? { next_token: next.id } : {},
          };
        },
      );
      let clock = new Date(start);
      const capture = () =>
        new ContactCaptureService({
          now: () => clock,
          sleep: async () => undefined,
          limits: {
            backfillDays: 30,
            pagesPerIntegration: 20,
            enrichmentWorkspaces: 0,
            embeddingsPerWorkspace: 0,
            companiesPerWorkspace: 0,
            xFollowingWalk: true,
            xDmCallsPerRun: 2,
            xDmPageSize: 5,
          },
        }).captureWorkspace(resetWorkspaceId, () => true);
      const walkToken = async () =>
        (
          (
            await prisma.contactCaptureState.findFirstOrThrow({
              where: {
                integration: { sokoBot: { workspaceId: resetWorkspaceId } },
              },
              select: { cursor: true },
            })
          ).cursor as { x: { dmWalk?: { token: string } } }
        ).x.dmWalk?.token;

      await capture();
      expect(await walkToken()).toBe(events[5]?.id);

      // X refuses the saved token: the walk is dropped, the next run starts over.
      expectCoreLog("error", "Could not read a contact capture source");
      refuseTokens = true;
      clock = new Date(start + 15 * 60_000);
      await capture();
      expect(await walkToken()).toBeUndefined();
      refuseTokens = false;
      dmCalls.length = 0;
      clock = new Date(start + 30 * 60_000);
      await capture();
      expect(dmCalls).toEqual([null, null]);
      expect(await walkToken()).toBe(events[5]?.id);

      // A walk a day old is not resumed: its token may no longer work.
      dmCalls.length = 0;
      clock = new Date(start + 30 * 60_000 + 25 * 60 * 60_000);
      await capture();
      expect(dmCalls[0]).toBeNull();
    });

    it("shows a refused DM read on the connection, and clears it once a read works", async () => {
      const deniedOrganizationId = randomUUID();
      const deniedWorkspaceId = randomUUID();
      await prisma.organization.create({
        data: {
          id: deniedOrganizationId,
          name: "Capture X denied",
          slug: `capture-x-denied-${deniedOrganizationId}`,
          members: { create: { userId: alice, role: "member" } },
        },
      });
      await prisma.workspace.create({
        data: { id: deniedWorkspaceId, organizationId: deniedOrganizationId },
      });
      const bot = await addBot(deniedWorkspaceId, ["twitter"]);
      expectCoreLog("error", "Could not read a contact capture source");
      let denied = true;
      mocks.runIntegrationTool.mockImplementation(
        async (...args: unknown[]) => {
          const tool = args[1] as string;
          if (tool === "TWITTER_USER_LOOKUP_ME")
            return { data: user("100", "Alice Owner", "alice") };
          if (
            tool === "TWITTER_FOLLOWERS_BY_USER_ID" ||
            tool === "TWITTER_FOLLOWING_BY_USER_ID"
          )
            return { data: [] };
          if (denied)
            throw new SokoBotIntegrationError(
              "X: 403 Forbidden: not permitted to access direct messages",
            );
          return { data: [] };
        },
      );
      let clock = new Date();
      const capture = () =>
        new ContactCaptureService({
          now: () => clock,
          sleep: async () => undefined,
          limits: {
            enrichmentWorkspaces: 0,
            embeddingsPerWorkspace: 0,
            companiesPerWorkspace: 0,
            xFollowingWalk: true,
          },
        }).captureWorkspace(deniedWorkspaceId, () => true);
      const connection = () =>
        prisma.sokoBotIntegration.findFirstOrThrow({
          where: { sokoBotId: bot.id },
          select: { lastError: true, lastErrorAt: true },
        });

      await capture();
      expect(await connection()).toMatchObject({
        lastError: X_DM_ACCESS_ERROR,
        lastErrorAt: expect.any(Date),
      });

      denied = false;
      clock = new Date(clock.getTime() + 61 * 60 * 1000);
      await capture();
      expect(await connection()).toEqual({
        lastError: null,
        lastErrorAt: null,
      });
    });

    it("reads followers a page a day, and after one full walk stops at the first page with nothing new", async () => {
      const pagedOrganizationId = randomUUID();
      const pagedWorkspaceId = randomUUID();
      await prisma.organization.create({
        data: {
          id: pagedOrganizationId,
          name: "Capture X pages",
          slug: `capture-x-pages-${pagedOrganizationId}`,
          members: { create: { userId: alice, role: "member" } },
        },
      });
      await prisma.workspace.create({
        data: { id: pagedWorkspaceId, organizationId: pagedOrganizationId },
      });
      await addBot(pagedWorkspaceId, ["twitter"]);
      const ada = person("1001", "Ada Byron", "adab", "Writes code");
      const bo = person("1002", "Bo Chen", "boc", "Designs things");
      const cy = person("1004", "Cy Dorn", "cyd", "Teaches maths");
      // Newest first, as X lists them.
      let pages: Record<string, { people: unknown[]; next: string | null }> = {
        first: { people: [ada], next: "p2" },
        p2: { people: [bo], next: "p3" },
        p3: { people: [cy], next: null },
      };
      const followerCalls: (string | null)[] = [];
      const followerSizes: number[] = [];
      const followingCalls: (string | null)[] = [];
      let followingPages: typeof pages = {};
      mocks.runIntegrationTool.mockImplementation(
        async (...args: unknown[]) => {
          const tool = args[1] as string;
          const input = args[2] as {
            pagination_token?: string;
            max_results?: number;
          };
          if (tool === "TWITTER_USER_LOOKUP_ME")
            return { data: user("100", "Alice Owner", "alice") };
          if (tool === "TWITTER_GET_RECENT_DM_EVENTS")
            return { data: [], meta: { result_count: 0 } };
          if (tool === "TWITTER_FOLLOWING_BY_USER_ID") {
            const token = input.pagination_token ?? null;
            followingCalls.push(token);
            const page = followingPages[token ?? "first"];
            return page
              ? {
                  data: page.people,
                  ...(page.next ? { meta: { next_token: page.next } } : {}),
                }
              : { data: [] };
          }
          if (tool !== "TWITTER_FOLLOWERS_BY_USER_ID")
            throw new Error(`unexpected tool ${tool}`);
          const token = input.pagination_token ?? null;
          followerCalls.push(token);
          followerSizes.push(input.max_results ?? 0);
          if (token === "stale")
            throw new SokoBotIntegrationError(
              "X: 400 Bad Request: Invalid pagination_token",
            );
          const page = pages[token ?? "first"];
          return {
            data: page.people,
            ...(page.next ? { meta: { next_token: page.next } } : {}),
          };
        },
      );
      // Contact channels are stamped by the database clock, so this one runs
      // on real time.
      const start = Date.now();
      const day = 24 * 60 * 60 * 1000;
      let clock = new Date(start);
      const capture = (xFollowPages = 1) =>
        new ContactCaptureService({
          now: () => clock,
          sleep: async () => undefined,
          limits: {
            backfillDays: 30,
            pagesPerIntegration: 20,
            enrichmentWorkspaces: 0,
            embeddingsPerWorkspace: 0,
            companiesPerWorkspace: 0,
            xFollowingWalk: true,
            xFollowPages,
          },
        }).captureWorkspace(pagedWorkspaceId, () => true);

      // One page a day: the followers walk takes it, the following walk waits.
      await capture();
      expect(followerCalls).toEqual([null]);
      expect(followingCalls).toEqual([]);
      // Later the same day: the unfinished walk waits for tomorrow.
      clock = new Date(start + 15 * 60 * 1000);
      await capture();
      expect(followerCalls).toEqual([null]);
      clock = new Date(start + day);
      await capture();
      clock = new Date(start + 2 * day);
      await capture();
      expect(followerCalls).toEqual([null, "p2", "p3"]);
      expect(followerSizes).toEqual([100, 100, 100]);
      expect(followingCalls).toEqual([]);

      // The walk is complete, so it starts with a small probe page. Kim
      // followed since: the probe holds her and Ada, the next page only Bo,
      // known before this walk; the third is not read. Of the day's three
      // pages the followers walk took two, and the following walk the third.
      pages = {
        ...pages,
        first: {
          people: [person("1003", "Kim Park", "kimp", "Runs a studio"), ada],
          next: "p2",
        },
      };
      clock = new Date(start + 3 * day);
      await capture(3);
      expect(followerCalls).toEqual([null, "p2", "p3", null, "p2"]);
      expect(followerSizes).toEqual([100, 100, 100, 20, 100]);
      expect(followingCalls).toEqual([null]);
      const names = (await contactsOf(pagedWorkspaceId)).map(
        (contact) => contact.name,
      );
      expect(names.sort()).toEqual([
        "Ada Byron",
        "Bo Chen",
        "Cy Dorn",
        "Kim Park",
      ]);

      // A cursor from before both walks goes on where its followers walk
      // stood, at the page it had not read yet, and then probes like any
      // finished walk: no second paid pass.
      const state = await prisma.contactCaptureState.findFirstOrThrow({
        where: { integration: { sokoBot: { workspaceId: pagedWorkspaceId } } },
      });
      const xCursor = async () =>
        (
          (
            await prisma.contactCaptureState.findUniqueOrThrow({
              where: { id: state.id },
            })
          ).cursor as { x: Prisma.InputJsonObject }
        ).x;
      const legacy = async (fields: Prisma.InputJsonObject) => {
        const { xWalks: _walks, ...x } = await xCursor();
        await prisma.contactCaptureState.update({
          where: { id: state.id },
          data: { cursor: { x: { ...x, ...fields } } },
        });
      };
      await legacy({
        followsAt: new Date(start + 3 * day).toISOString(),
        followersToken: "p3",
        followersWalked: false,
      });
      clock = new Date(start + 4 * day);
      await capture(3);
      expect(followerCalls.slice(5)).toEqual(["p3"]);
      expect(followerSizes.slice(5)).toEqual([100]);

      // The following walk read everyone once (nobody). Now the owner follows
      // Ada and Bo back, contacts from the followers walk, and Zed after them
      // in X's order. Ada and Bo are news to this walk, so it reads on.
      const zed = person("1005", "Zed Quinn", "zedq", "Bakes bread");
      followingPages = {
        first: { people: [ada, bo], next: "f2" },
        f2: { people: [zed], next: null },
      };
      const followingBefore = followingCalls.length;
      clock = new Date(start + 5 * day);
      await capture(4);
      // The followers walk finished with p3: a probe that ends at once.
      expect(followerCalls.slice(6)).toEqual([null]);
      expect(followerSizes.slice(6)).toEqual([20]);
      expect(followingCalls.slice(followingBefore)).toEqual([null, "f2"]);
      const followed = await prisma.contactXFollow.findMany({
        where: {
          followedByUser: true,
          contact: { workspaceId: pagedWorkspaceId },
        },
        select: { contact: { select: { name: true } } },
      });
      expect(followed.map((follow) => follow.contact.name).sort()).toEqual([
        "Ada Byron",
        "Bo Chen",
        "Zed Quinn",
      ]);

      // X refuses the followers walk's token: that walk starts over at the
      // newest tomorrow, and the following walk still runs today.
      const x = await xCursor();
      const walks = x.xWalks as Record<string, Prisma.InputJsonObject>;
      await prisma.contactCaptureState.update({
        where: { id: state.id },
        data: {
          cursor: {
            x: {
              ...x,
              xWalks: {
                ...walks,
                followers: { ...walks.followers, token: "stale" },
              },
            },
          },
        },
      });
      const followersBefore = followerCalls.length;
      const followingBeforeStale = followingCalls.length;
      clock = new Date(start + 6 * day);
      await capture(4);
      expect(followerCalls.slice(followersBefore)).toEqual(["stale"]);
      expect(followingCalls.slice(followingBeforeStale)).toEqual([null]);
      clock = new Date(start + 7 * day);
      await capture(4);
      // It read everyone once before, so it starts again with its probe.
      expect(followerCalls.slice(followersBefore + 1)).toEqual([null]);
      expect(followerSizes.slice(followersBefore + 1)).toEqual([20]);

      // A finished walk from before both walks stays finished: a probe, not
      // a second paid pass (the accepted gap).
      await legacy({
        followsAt: new Date(start + 7 * day).toISOString(),
        followersWalked: true,
      });
      const legacyBefore = followerCalls.length;
      clock = new Date(start + 8 * day);
      await capture(4);
      expect(followerCalls.slice(legacyBefore)).toEqual([null]);
      expect(followerSizes.slice(legacyBefore)).toEqual([20]);

      // An unfinished old walk whose token X refuses starts over at the
      // newest, reads to the end once, and then probes.
      await legacy({
        followsAt: new Date(start + 8 * day).toISOString(),
        followersToken: "stale",
        followersWalked: false,
      });
      const refusedBefore = followerCalls.length;
      for (const offset of [9, 10, 11, 12]) {
        clock = new Date(start + offset * day);
        await capture(4);
      }
      expect(followerCalls.slice(refusedBefore)).toEqual([
        "stale",
        null,
        "p2",
        "p3",
        null,
      ]);
      expect(followerSizes.slice(refusedBefore)).toEqual([
        100, 100, 100, 100, 20,
      ]);
    });

    it("keeps the four-page limit and redacts contact-write errors after a successful X read", async () => {
      const organizationId = randomUUID();
      const workspaceId = randomUUID();
      await prisma.organization.create({
        data: {
          id: organizationId,
          name: "Walk budget",
          slug: `walk-budget-${organizationId}`,
          members: { create: { userId: alice, role: "member" } },
        },
      });
      await prisma.workspace.create({
        data: { id: workspaceId, organizationId },
      });
      await addBot(workspaceId, ["twitter"]);
      const logs = expectCoreLog("error", "Could not walk an X follow list");
      const marker = "synthetic-contact-write-marker";
      const pages: string[] = [];
      const capture = service({ xFollowingWalk: true, xFollowPages: 4 });
      const failWrite = vi.spyOn(prisma.contactChannel, "findMany");
      mocks.runIntegrationTool.mockImplementation(
        async (...args: unknown[]) => {
          const tool = args[1];
          if (tool === "TWITTER_USER_LOOKUP_ME")
            return { data: user("200", "Fixture Owner", "fixtureowner") };
          if (tool === "TWITTER_GET_RECENT_DM_EVENTS")
            return { data: [], meta: { result_count: 0 } };
          if (
            tool !== "TWITTER_FOLLOWERS_BY_USER_ID" &&
            tool !== "TWITTER_FOLLOWING_BY_USER_ID"
          )
            throw new Error("unexpected tool");
          pages.push(tool);
          if (tool === "TWITTER_FOLLOWERS_BY_USER_ID")
            failWrite.mockRejectedValueOnce(new Error(marker));
          return {
            data: [
              person(
                String(4000 + pages.length),
                `Ada Fixture`,
                `ada${pages.length}`,
                "Builds things",
              ),
            ],
            meta: { next_token: `p${pages.length + 1}` },
          };
        },
      );
      try {
        const { capture: stats } = await capture.captureWorkspace(
          workspaceId,
          () => true,
        );
        const row = await prisma.contactCaptureState.findFirstOrThrow({
          where: { integration: { sokoBot: { workspaceId } } },
        });
        expect.soft(pages).toHaveLength(4);
        expect.soft(JSON.stringify(row.cursor)).not.toContain(marker);
        expect.soft(JSON.stringify(stats.errors)).not.toContain(marker);
        expect.soft(JSON.stringify(logs)).not.toContain(marker);
      } finally {
        failWrite.mockRestore();
      }
    });

    it("keeps the followers walk going when the following read fails, and opens the day only once a page was read", async () => {
      const organizationId = randomUUID();
      const workspaceId = randomUUID();
      await prisma.organization.create({
        data: {
          id: organizationId,
          name: "Capture X failures",
          slug: `capture-x-failures-${organizationId}`,
          members: { create: { userId: alice, role: "member" } },
        },
      });
      await prisma.workspace.create({
        data: { id: workspaceId, organizationId },
      });
      await addBot(workspaceId, ["twitter"]);
      const walkErrors = expectCoreLog(
        "error",
        "Could not walk an X follow list",
        2,
      );
      const ada = person("2001", "Ada Byron", "adab2", "Writes code");
      const bo = person("2002", "Bo Chen", "boc2", "Designs things");
      const pages: Record<string, { people: unknown[]; next: string | null }> =
        {
          first: { people: [ada], next: "p2" },
          p2: { people: [bo], next: null },
        };
      let followersFail = false;
      const followerCalls: (string | null)[] = [];
      const followingCalls: (string | null)[] = [];
      mocks.runIntegrationTool.mockImplementation(
        async (...args: unknown[]) => {
          const tool = args[1] as string;
          const input = args[2] as { pagination_token?: string };
          if (tool === "TWITTER_USER_LOOKUP_ME")
            return { data: user("200", "Alice Owner", "alice2") };
          if (tool === "TWITTER_GET_RECENT_DM_EVENTS")
            return { data: [], meta: { result_count: 0 } };
          const token = input.pagination_token ?? null;
          if (tool === "TWITTER_FOLLOWING_BY_USER_ID") {
            followingCalls.push(token);
            throw new Error("X: 403 Forbidden: following is not allowed");
          }
          if (tool !== "TWITTER_FOLLOWERS_BY_USER_ID")
            throw new Error(`unexpected tool ${tool}`);
          followerCalls.push(token);
          if (followersFail) throw new Error("X: 503 Service Unavailable");
          const page = pages[token ?? "first"];
          return {
            data: page.people,
            ...(page.next ? { meta: { next_token: page.next } } : {}),
          };
        },
      );
      const start = Date.now();
      const day = 24 * 60 * 60 * 1000;
      let clock = new Date(start);
      const capture = (xFollowingWalk: boolean) =>
        new ContactCaptureService({
          now: () => clock,
          sleep: async () => undefined,
          limits: {
            backfillDays: 30,
            pagesPerIntegration: 20,
            enrichmentWorkspaces: 0,
            embeddingsPerWorkspace: 0,
            companiesPerWorkspace: 0,
            xFollowingWalk,
          },
        }).captureWorkspace(workspaceId, () => true);
      const state = async () =>
        prisma.contactCaptureState.findFirstOrThrow({
          where: { integration: { sokoBot: { workspaceId } } },
        });
      const xCursor = async () =>
        (
          (await state()).cursor as {
            x: {
              followsAt?: string;
              xWalks: Record<
                string,
                { token?: string | null; error?: { message: string } }
              >;
            };
          }
        ).x;

      // The following read fails: the followers walk still reads its pages
      // and adds its people, and the failure is kept with its words.
      await capture(true);
      expect(followerCalls).toEqual([null, "p2"]);
      expect(followingCalls).toEqual([null]);
      expect(
        (await contactsOf(workspaceId)).map((contact) => contact.name).sort(),
      ).toEqual(["Ada Byron", "Bo Chen"]);
      const failed = await xCursor();
      expect(failed.followsAt).toBe(clock.toISOString());
      expect(failed.xWalks.following?.error?.message).toBe(
        "X: 403 Forbidden: following is not allowed",
      );
      expect(failed.xWalks.followers?.error).toBeUndefined();
      expect((await state()).lastError).toBeNull();

      // Off by default: the following walk is not read at all.
      expect(DEFAULT_CAPTURE_LIMITS.xFollowingWalk).toBe(false);
      clock = new Date(start + day);
      await capture(false);
      expect(followingCalls).toEqual([null]);
      expect(followerCalls).toHaveLength(3);

      // Nothing read: the day stays open, so the next run tries again.
      const openedAt = (await xCursor()).followsAt;
      followersFail = true;
      clock = new Date(start + 2 * day);
      await capture(false);
      expect((await xCursor()).followsAt).toBe(openedAt);
      expect((await xCursor()).xWalks.followers?.error?.message).toBe(
        "X: 503 Service Unavailable",
      );
      followersFail = false;
      const before = followerCalls.length;
      clock = new Date(start + 2 * day + 15 * 60 * 1000);
      await capture(false);
      expect(followerCalls.length).toBeGreaterThan(before);
      const read = await xCursor();
      expect(read.followsAt).toBe(clock.toISOString());
      expect(read.xWalks.followers?.error).toBeUndefined();
      expect(
        walkErrors.map((entry) => JSON.stringify(entry)).join(" "),
      ).toContain("following is not allowed");
    });
  });

  it("keeps the owner's new Slack messages, big channels included, on a version that reads Slack", async () => {
    const slackWorkspaceId = randomUUID();
    const slackOrganizationId = randomUUID();
    await prisma.organization.create({
      data: {
        id: slackOrganizationId,
        name: "Capture Slack inbox",
        slug: `capture-slack-inbox-${slackOrganizationId}`,
        members: { create: { userId: alice, role: "member" } },
      },
    });
    await prisma.workspace.create({
      data: { id: slackWorkspaceId, organizationId: slackOrganizationId },
    });
    try {
      const bot = await addBot(slackWorkspaceId, ["slack"], "v43");
      // Capture was scheduled now; its first forward walk is due an hour on.
      const clock = new Date(Date.now() + 2 * 60 * 60 * 1000);
      const ts = (minutesAgo: number) =>
        ((clock.getTime() - minutesAgo * 60_000) / 1000).toFixed(6);
      const history: Record<string, { messages: unknown[] }> = {
        D0NINA: {
          messages: [
            { user: "U0NINA", text: "Can you sign today?", ts: ts(20) },
          ],
        },
        C0GENERAL: {
          messages: [
            { user: "U0LUKAS", text: "<@U0OWNER> review?", ts: ts(30) },
            { user: "U0BOT", bot_id: "B01", text: "Deployed", ts: ts(31) },
          ],
        },
      };
      const calls: string[] = [];
      mocks.runIntegrationTool.mockImplementation(
        async (...args: unknown[]) => {
          const tool = args[1] as string;
          const input = args[2] as { channel?: string; user?: string };
          calls.push(`${tool}:${input.channel ?? ""}`);
          if (tool === "SLACK_FETCH_CONVERSATION_HISTORY")
            return history[input.channel ?? ""] ?? { messages: [] };
          return slackTool(args[0], tool, input);
        },
      );
      await new ContactCaptureService({
        now: () => clock,
        sleep: async () => undefined,
        limits: {
          backfillDays: 1,
          enrichmentWorkspaces: 0,
          embeddingsPerWorkspace: 0,
          companiesPerWorkspace: 0,
        },
      }).captureWorkspace(slackWorkspaceId, () => true);

      const kept = await prisma.sokoBotIntegration.findFirstOrThrow({
        where: { sokoBotId: bot.id },
        select: { cursor: true },
      });
      const messages = (
        kept.cursor as {
          slackMessages: { id: string; subject: string; text: string }[];
        }
      ).slackMessages;
      expect(
        messages.map(({ id, subject, text }) => ({ id, subject, text })),
      ).toEqual([
        {
          id: `D0NINA:${ts(20)}`,
          subject: "Slack DM",
          text: "Can you sign today?",
        },
        {
          id: `C0GENERAL:${ts(30)}`,
          subject: "Slack mention in #general",
          text: "<@U0OWNER> review?",
        },
      ]);
      // The owner did not write in #general, so the forward walk never asks
      // its size; only the backfill, which keeps no messages, does.
      expect(
        calls.filter(
          (call) =>
            call === "SLACK_RETRIEVE_CONVERSATION_MEMBERS_LIST:C0GENERAL",
        ),
      ).toHaveLength(1);
    } finally {
      await prisma.sokoBot.deleteMany({
        where: { workspaceId: slackWorkspaceId },
      });
      await prisma.contact.deleteMany({
        where: { workspaceId: slackWorkspaceId },
      });
      await prisma.workspace.deleteMany({ where: { id: slackWorkspaceId } });
      await prisma.organization.deleteMany({
        where: { id: slackOrganizationId },
      });
    }
  });

  describe("guards", () => {
    beforeAll(async () => {
      await prisma.organization.create({
        data: {
          id: guardOrganizationId,
          name: "Capture guards",
          slug: `capture-guards-${guardOrganizationId}`,
        },
      });
      await prisma.member.create({
        data: { userId: alice, organizationId: guardOrganizationId },
      });
      await prisma.workspace.create({
        data: { id: guardWorkspaceId, organizationId: guardOrganizationId },
      });
    });

    it("pauses Slack for a day when the toolkit cannot say who is connected, and keeps reading mail", async () => {
      const bot = await addBot(guardWorkspaceId, ["slack", "gmail"]);
      mocks.runIntegrationTool.mockRejectedValue(
        new Error("Tool SLACK_TEST_AUTH not found"),
      );
      const run = await service().captureWorkspace(
        guardWorkspaceId,
        () => true,
      );
      expect(run.capture.unsupported).toEqual(["slack:slack"]);
      const slackState = await prisma.contactCaptureState.findFirstOrThrow({
        where: { integration: { sokoBotId: bot.id, provider: "slack" } },
      });
      const paused = (
        slackState.cursor as Record<string, { pausedUntil?: string }>
      ).slack?.pausedUntil;
      expect(new Date(paused ?? 0).getTime()).toBe(NOW.getTime() + 86_400_000);
      // Gmail went on: Nina was captured from the sent mail.
      expect(run.capture.interactions).toBeGreaterThan(0);
      mocks.runIntegrationTool.mockClear();
      await service().captureWorkspace(guardWorkspaceId, () => true);
      expect(mocks.runIntegrationTool).not.toHaveBeenCalled();
    });

    it("re-reads a page the write budget cut short, without writing anything twice", async () => {
      const bot = await prisma.sokoBot.findFirstOrThrow({
        where: { workspaceId: guardWorkspaceId },
      });
      await prisma.contact.deleteMany({
        where: { workspaceId: guardWorkspaceId },
      });
      await prisma.contactCaptureState.deleteMany({
        where: { integration: { sokoBotId: bot.id } },
      });
      const tight = service({ capturesPerWorkspace: 1 });
      const first = await tight.captureWorkspace(guardWorkspaceId, () => true);
      expect(first.capture.interactions).toBe(1);
      const state = await prisma.contactCaptureState.findFirstOrThrow({
        where: { integration: { sokoBotId: bot.id, provider: "gmail" } },
      });
      // The sent window was not finished, so its position did not move.
      expect(
        (state.cursor as Record<string, { since: string }>)["mail.sent"]?.since,
      ).toBe(NOW.toISOString());
      expect(state.backfillCompletedAt).toBeNull();
      // One write per run: keep running until every backfill is done.
      for (let run = 0; run < 20; run += 1) {
        await tight.captureWorkspace(guardWorkspaceId, () => true);
        const open = await prisma.contactCaptureState.count({
          where: {
            integration: { sokoBotId: bot.id },
            backfillCompletedAt: null,
          },
        });
        if (open === 0) break;
      }
      const refs = (
        await prisma.contactInteraction.findMany({
          where: { workspaceId: guardWorkspaceId },
        })
      ).map((interaction) => interaction.sourceRef?.split(":").at(-1));
      // Everything the fixtures hold, once. Bob's address is at the owner's
      // company domain, so his mail counts as team (only his Slack id is
      // captured); Nina wrote back to mail the owner sent her, so her answer
      // counts too.
      expect(refs.sort()).toEqual(
        [
          "U0BOB",
          "U0LUKAS",
          "U0NINA",
          "max@gmail.com",
          "nina.keller@acme-robotics.com",
          "nina.keller@acme-robotics.com",
          "tom.berger@acme-robotics.com",
        ].sort(),
      );
    });

    it("leaves role inboxes out when the judge budget is spent", async () => {
      const bot = await prisma.sokoBot.findFirstOrThrow({
        where: { workspaceId: guardWorkspaceId },
      });
      await prisma.contact.deleteMany({
        where: { workspaceId: guardWorkspaceId },
      });
      await prisma.contactCaptureState.deleteMany({
        where: { integration: { sokoBotId: bot.id } },
      });
      mocks.judgeRoleInboxes.mockImplementation(async (samples: unknown[]) =>
        samples.map(() => 0.95),
      );
      const run = await service({ judgeCallsPerWorkspace: 0 }).captureWorkspace(
        guardWorkspaceId,
        () => true,
      );
      expect(mocks.judgeRoleInboxes).not.toHaveBeenCalled();
      expect(run.capture.skipped.borderline_unjudged).toBeGreaterThan(0);
      expect(
        await prisma.contactChannel.count({
          where: {
            workspaceId: guardWorkspaceId,
            value: "support@vendor-saas.io",
          },
        }),
      ).toBe(0);
      const withJudge = await service().captureWorkspace(
        guardWorkspaceId,
        () => true,
      );
      expect(withJudge.capture.skipped.duplicate).toBeGreaterThan(0);
    });

    it("schedules a fresh backfill for a new account and keeps progress on a reconnect", async () => {
      const bot = await prisma.sokoBot.findFirstOrThrow({
        where: { workspaceId: guardWorkspaceId },
      });
      const gmail = await prisma.sokoBotIntegration.findFirstOrThrow({
        where: { sokoBotId: bot.id, provider: "gmail" },
      });
      await prisma.contactCaptureState.updateMany({
        where: { integrationId: gmail.id },
        data: { backfillCompletedAt: NOW },
      });
      await scheduleContactCapture({
        integrationId: gmail.id,
        provider: "gmail",
        reset: false,
      });
      expect(
        (
          await prisma.contactCaptureState.findUniqueOrThrow({
            where: { integrationId: gmail.id },
          })
        ).backfillCompletedAt,
      ).toEqual(NOW);
      await scheduleContactCapture({
        integrationId: gmail.id,
        provider: "gmail",
        reset: true,
      });
      const fresh = await prisma.contactCaptureState.findUniqueOrThrow({
        where: { integrationId: gmail.id },
      });
      expect(fresh.backfillCompletedAt).toBeNull();
      expect(fresh.cursor).toEqual({});
      const notion = await prisma.sokoBotIntegration.create({
        data: {
          sokoBotId: bot.id,
          provider: "notion",
          composioAccountId: `ca_${randomUUID()}`,
          status: "ACTIVE",
        },
      });
      await scheduleContactCapture({
        integrationId: notion.id,
        provider: "notion",
        reset: true,
      });
      expect(
        await prisma.contactCaptureState.count({
          where: { integrationId: notion.id },
        }),
      ).toBe(0);
    });
  });
});
