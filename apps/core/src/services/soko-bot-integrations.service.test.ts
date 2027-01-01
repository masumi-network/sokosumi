import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  Composio,
  ComposioToolFetchError,
  ComposioToolkitFetchError,
  ComposioToolkitNotFoundError,
  ComposioToolNotFoundError,
} from "@composio/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  bot: vi.fn(),
  botUpdate: vi.fn(),
  transaction: vi.fn(),
  executeRaw: vi.fn(),
  lockIntegration: vi.fn(),
  find: vi.fn(),
  upsert: vi.fn(),
  updateMany: vi.fn(),
  findMany: vi.fn(),
  deleteRow: vi.fn(),
  link: vi.fn(),
  get: vi.fn(),
  remove: vi.fn(),
  toolkitGet: vi.fn(),
  getRawComposioTools: vi.fn(),
  followUpConnectedApp: vi.fn(),
  pending: [] as Promise<unknown>[],
}));
// The follow-up runs after the response; each test awaits it so its import
// cannot finish in the next file, without this file's mocks.
vi.mock("@vercel/functions", () => ({
  waitUntil: vi.fn((work: Promise<unknown>) => mocks.pending.push(work)),
}));
vi.mock("@/services/soko-bot-watches.service", () => ({
  followUpConnectedApp: mocks.followUpConnectedApp,
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    $transaction: mocks.transaction,
    $executeRaw: mocks.executeRaw,
    sokoBot: { findFirst: mocks.bot },
    sokoBotIntegration: {
      findUnique: mocks.find,
      upsert: mocks.upsert,
      updateMany: mocks.updateMany,
      findMany: mocks.findMany,
      delete: mocks.deleteRow,
    },
    // An active connection schedules its contact capture.
    contactCaptureState: { deleteMany: vi.fn(), upsert: vi.fn() },
  },
}));
vi.mock("@/clients/composio.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/composio.client")>()),
  getComposio: () => ({
    connectedAccounts: {
      link: mocks.link,
      get: mocks.get,
      delete: mocks.remove,
    },
    toolkits: { get: mocks.toolkitGet },
    tools: {
      getRawComposioTools: mocks.getRawComposioTools,
      getRawComposioToolBySlug: async () => ({ tags: ["readOnlyHint"] }),
    },
    authConfigs: {
      list: async () => ({
        items: [
          {
            id: "auth-gmail",
            toolkit: { slug: "gmail" },
            isComposioManaged: true,
          },
        ],
      }),
    },
  }),
}));
vi.mock("@/config/env", () => ({
  getEnv: () => ({
    COMPOSIO_API_KEY: "ak_test",
    GITHUB_READ_ONLY_APP_SLUG: "reader",
    GITHUB_READ_WRITE_APP_SLUG: "writer",
    COMPOSIO_GITHUB_READ_ONLY_AUTH_CONFIG_ID: "ac_read",
    COMPOSIO_GITHUB_READ_WRITE_AUTH_CONFIG_ID: "ac_write",
  }),
}));

import { composioLogger } from "@/lib/evlog-library-logs";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  integrationToolSearchResult,
  listIntegrationTools,
  readIntegrationTool,
  runIntegrationTool,
  SokoBotIntegrationError,
} from "@/services/composio-integration-tools.service";
import {
  activeIntegrationsForBot,
  createInboxDraft,
  fetchCalendarEvents,
  fetchInboxAttachment,
  fetchInboxMessage,
  fetchInboxMessages,
  fetchInboxPage,
  isGrantRevoked,
  modifyInboxMessages,
  readCalendarPages,
  revokeSokoBotIntegrationAccounts,
  searchSokoBotIntegrationCatalog,
  withOwnerReplies,
} from "@/services/soko-bot-integrations.service";
import { restoreComposioSdkLoggerAfterFile } from "@/test/composio-sdk-logger";
import { coreLogEvents, expectCoreLog } from "@/test/core-log";
import { inRequest } from "@/test/in-request";
import {
  connectSokoBotIntegration,
  disconnectSokoBotIntegration,
  finalizeSokoBotIntegration,
} from "./soko-bot-integration-connection.service";

const input = {
  userId: "owner",
  workspaceId: "workspace",
  provider: "gmail",
  returnUrl: "https://app.example/return?provider=gmail",
};
const existing = {
  id: "integration",
  sokoBotId: "bot",
  provider: "gmail",
  composioAccountId: "selected",
  pendingComposioAccountId: null,
  status: "ACTIVE",
  cursor: { since: "old" },
};

afterEach(async () => {
  await Promise.all(mocks.pending);
  mocks.pending.length = 0;
});

restoreComposioSdkLoggerAfterFile();

beforeEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  mocks.bot.mockResolvedValue({ id: "bot" });
  mocks.botUpdate.mockResolvedValue({ id: "bot" });
  mocks.transaction.mockImplementation(async (operation) =>
    operation({
      $queryRaw: mocks.lockIntegration,
      sokoBot: { update: mocks.botUpdate },
      sokoBotIntegration: {
        upsert: mocks.upsert,
        findUnique: mocks.find,
        updateMany: mocks.updateMany,
      },
      // A replaced account's stored calendar copy is cleared in the switch.
      connectedCalendarEvent: { deleteMany: vi.fn() },
      connectedCalendarSync: { deleteMany: vi.fn() },
    }),
  );
  mocks.deleteRow.mockResolvedValue(existing);
  mocks.find.mockResolvedValue(existing);
  mocks.link.mockImplementation(async (_user, _config, options) => {
    // SDK 0.18.1 rejects even ONE existing ACTIVE account without this option.
    if (!options.allowMultiple)
      throw new Error(
        "Multiple connected accounts found for user sokobot:bot in auth config auth-gmail. Please use the allowMultiple option to allow multiple connected accounts.",
      );
    return { id: "replacement", redirectUrl: "https://connect.example/oauth" };
  });
  mocks.get.mockResolvedValue({
    id: "replacement",
    status: "ACTIVE",
    toolkit: { slug: "gmail" },
    isDisabled: false,
  });
  mocks.updateMany.mockResolvedValue({ count: 1 });
  mocks.remove.mockResolvedValue({});
  mocks.toolkitGet.mockResolvedValue({ name: "Gmail", meta: {} });
  mocks.getRawComposioTools.mockResolvedValue([]);
});

describe("calendar sync reads", () => {
  const range = {
    from: new Date("2026-11-19T00:00:00Z"),
    to: new Date("2026-11-20T00:00:00Z"),
    limit: 10,
    pages: 5,
  };
  const reply = (data: unknown) =>
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ successful: true, data }),
    });
  const item = { id: "a", start: { dateTime: "2026-11-19T15:00:00Z" } };

  beforeEach(() => {
    mocks.findMany.mockResolvedValue([
      { ...existing, provider: "googlecalendar" },
    ]);
  });

  it("throws on a reply without an event list instead of reading an empty calendar", async () => {
    vi.stubGlobal("fetch", reply({}));
    const [integration] = await activeIntegrationsForBot("bot", "calendar");
    await expect(readCalendarPages(integration, range)).rejects.toThrow(
      "The calendar answered without an event list",
    );
  });

  it("reads an empty event list as an empty, complete calendar", async () => {
    vi.stubGlobal("fetch", reply({ items: [] }));
    const [integration] = await activeIntegrationsForBot("bot", "calendar");
    await expect(readCalendarPages(integration, range)).resolves.toEqual({
      events: [],
      complete: true,
      deferred: false,
    });
    expect(mocks.executeRaw).toHaveBeenCalledOnce();
  });

  it("stops before the next page once the run is out of time, incomplete", async () => {
    const fetch = reply({ items: [item], nextPageToken: "more" });
    vi.stubGlobal("fetch", fetch);
    const [integration] = await activeIntegrationsForBot("bot", "calendar");
    let checks = 0;
    const read = await readCalendarPages(integration, {
      ...range,
      shouldContinue: () => checks++ < 1,
    });
    expect(read).toMatchObject({ complete: false, deferred: true });
    expect(read.events.map((event) => event.id)).toEqual(["a"]);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("keeps a malformed page failed when the next page runs out of time", async () => {
    const fetch = reply({
      items: [item, { summary: "no id" }],
      nextPageToken: "more",
    });
    vi.stubGlobal("fetch", fetch);
    const [integration] = await activeIntegrationsForBot("bot", "calendar");
    let checks = 0;
    const read = await readCalendarPages(integration, {
      ...range,
      shouldContinue: () => checks++ < 1,
    });
    expect(read).toMatchObject({ complete: false, deferred: false });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("reads no page at all when the run ran out of time during the claim, deferred", async () => {
    const fetch = reply({ items: [item] });
    vi.stubGlobal("fetch", fetch);
    const [integration] = await activeIntegrationsForBot("bot", "calendar");
    await expect(
      readCalendarPages(integration, { ...range, shouldContinue: () => false }),
    ).resolves.toEqual({ events: [], complete: false, deferred: true });
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.executeRaw).not.toHaveBeenCalled();
  });

  it("reads a page holding an item that is not an event as incomplete", async () => {
    vi.stubGlobal("fetch", reply({ items: [item, { summary: "no id" }] }));
    const [integration] = await activeIntegrationsForBot("bot", "calendar");
    const read = await readCalendarPages(integration, range);
    expect(read).toMatchObject({ complete: false });
    expect(read.events.map((event) => event.id)).toEqual(["a"]);
  });

  it.each(["start", "end"])(
    "rejects an unparseable %s as incomplete",
    async (field) => {
      const invalid = { ...item, [field]: { dateTime: "not-a-date" } };
      vi.stubGlobal("fetch", reply({ items: [invalid] }));
      const [integration] = await activeIntegrationsForBot("bot", "calendar");
      await expect(readCalendarPages(integration, range)).resolves.toEqual({
        events: [],
        complete: false,
        deferred: false,
      });
    },
  );

  it("throws a grant revoked on a later page instead of keeping the first", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            successful: true,
            data: { items: [item], nextPageToken: "more" },
          }),
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 400,
          json: async () => ({ successful: false, error: "invalid_grant" }),
        }),
    );
    const [integration] = await activeIntegrationsForBot("bot", "calendar");
    const failure = await readCalendarPages(integration, range).catch(
      (error: unknown) => error,
    );
    expect(isGrantRevoked(failure)).toBe(true);
  });

  it("keeps the pages read when a later page fails for another reason", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            successful: true,
            data: { items: [item], nextPageToken: "more" },
          }),
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 503,
          json: async () => ({ successful: false, error: "unavailable" }),
        }),
    );
    const [integration] = await activeIntegrationsForBot("bot", "calendar");
    // The deadline passes while the failing page is in flight: still a
    // failure, never a deferral.
    let checks = 0;
    await expect(
      readCalendarPages(integration, {
        ...range,
        shouldContinue: () => checks++ < 2,
      }),
    ).resolves.toMatchObject({ complete: false, deferred: false });
  });
});

describe("ordinary calendar reads", () => {
  it("uses the address for both invite roles when their names conflict", async () => {
    const start = { dateTime: "2026-11-19T15:00:00Z" };
    const email = "shared@studio.example";
    const organizer = { email, displayName: "Mira" };
    const otherName = { email, displayName: "Avery" };
    const raw = [
      { id: "organizer-conflict", start, organizer, attendees: [otherName] },
      {
        id: "duplicate-conflict",
        start,
        organizer,
        attendees: [organizer, otherName],
      },
    ];
    mocks.findMany.mockResolvedValue([
      { ...existing, provider: "googlecalendar" },
    ]);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ successful: true, data: { items: raw } }),
      }),
    );
    const [integration] = await activeIntegrationsForBot("bot", "calendar");
    const events = await fetchCalendarEvents(integration, {
      from: new Date("2026-11-19T00:00:00Z"),
      to: new Date("2026-11-20T00:00:00Z"),
      limit: 10,
    });
    expect(
      events.map(({ organizer, attendees }) => ({ organizer, attendees })),
    ).toEqual([
      { organizer: email, attendees: [email] },
      { organizer: email, attendees: [email] },
    ]);
  });

  it.each([
    {
      provider: "googlecalendar",
      organizer: { displayName: "Jules", email: "jules@studio.example" },
      attendees: [
        { displayName: "Alex", email: "alex@studio.example" },
        { displayName: "Ren", email: "ren#office@studio.example" },
        { email: "müller@studio.example" },
        { email: "guest@studio.example" },
        { email: "shared@studio.example", displayName: "Robin" },
        { email: "shared@studio.example", displayName: "Lee" },
      ],
    },
    {
      provider: "outlook",
      organizer: {
        emailAddress: { name: "Jules", address: "jules@studio.example" },
      },
      attendees: [
        { emailAddress: { name: "Alex", address: "alex@studio.example" } },
        { emailAddress: { name: "Ren", address: "ren#office@studio.example" } },
        { emailAddress: { address: "müller@studio.example" } },
        { emailAddress: "guest@studio.example" },
        { emailAddress: { address: "shared@studio.example", name: "Robin" } },
        { emailAddress: { address: "shared@studio.example", name: "Lee" } },
      ],
    },
  ])(
    "returns explicit $provider invite names and uses the address for missing or conflicting names",
    async ({ provider, organizer, attendees }) => {
      mocks.findMany.mockResolvedValue([{ ...existing, provider }]);
      const startsAt = "2026-11-19T15:00:00.000Z";
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            successful: true,
            data: {
              items: [
                {
                  id: "review",
                  start: { dateTime: startsAt },
                  organizer,
                  attendees,
                },
                {
                  id: "partial",
                  start: { dateTime: startsAt },
                  ...(provider === "googlecalendar"
                    ? {
                        attendeesOmitted: true,
                        attendees: attendees.slice(0, 1),
                      }
                    : {
                        attendees: Array.from({ length: 21 }, (_, index) => ({
                          emailAddress: {
                            address: `guest${index}@studio.example`,
                          },
                        })),
                      }),
                },
              ],
            },
          }),
        }),
      );
      const [integration] = await activeIntegrationsForBot("bot", "calendar");
      const events = await fetchCalendarEvents(integration, {
        from: new Date("2026-11-19T00:00:00Z"),
        to: new Date("2026-11-20T00:00:00Z"),
        limit: 10,
      });

      expect(events).toMatchObject([
        {
          id: "review",
          organizer: "Jules <jules@studio.example>",
          attendees: [
            "Alex <alex@studio.example>",
            "Ren <ren#office@studio.example>",
            "müller@studio.example",
            "guest@studio.example",
            "shared@studio.example",
          ],
        },
        { id: "partial", attendeesIncomplete: true },
      ]);
      expect(events[0]?.attendeesIncomplete).toBeFalsy();
      expect(events[1]?.attendees).toHaveLength(
        provider === "googlecalendar" ? 1 : 20,
      );
    },
  );

  it("extracts calendar visibility, status, and declined flags from Google and Outlook events", async () => {
    mocks.findMany.mockResolvedValue([
      { ...existing, provider: "googlecalendar" },
    ]);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          successful: true,
          data: {
            items: [
              {
                id: "google-private",
                summary: "Private Block",
                start: { dateTime: "2026-11-19T15:00:00Z" },
                visibility: "Private",
                status: "confirmed",
                attendees: [
                  {
                    email: "owner@studio.example",
                    self: true,
                    responseStatus: "declined",
                  },
                ],
              },
              {
                id: "google-plain",
                summary: "Team Sync",
                start: { dateTime: "2026-11-19T16:00:00Z" },
              },
            ],
          },
        }),
      }),
    );
    const [google] = await activeIntegrationsForBot("bot", "calendar");
    const googleEvents = await fetchCalendarEvents(google, {
      from: new Date("2026-11-19T00:00:00Z"),
      to: new Date("2026-11-20T00:00:00Z"),
      limit: 10,
    });
    expect(googleEvents[0]).toMatchObject({
      id: "google-private",
      visibility: "private",
      status: "confirmed",
      declined: true,
    });
    expect(googleEvents[1]).not.toHaveProperty("visibility");
    expect(googleEvents[1]).not.toHaveProperty("status");
    expect(googleEvents[1]).not.toHaveProperty("declined");

    mocks.findMany.mockResolvedValue([{ ...existing, provider: "outlook" }]);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          successful: true,
          data: {
            value: [
              {
                id: "outlook-cancelled",
                subject: "Partner Call",
                start: { dateTime: "2026-11-19T17:00:00Z" },
                sensitivity: "Confidential",
                isCancelled: true,
                responseStatus: { response: "declined" },
              },
            ],
          },
        }),
      }),
    );
    const [outlook] = await activeIntegrationsForBot("bot", "calendar");
    const outlookEvents = await fetchCalendarEvents(outlook, {
      from: new Date("2026-11-19T00:00:00Z"),
      to: new Date("2026-11-20T00:00:00Z"),
      limit: 10,
    });
    expect(outlookEvents[0]).toMatchObject({
      id: "outlook-cancelled",
      visibility: "confidential",
      status: "cancelled",
      declined: true,
    });
  });
});

describe("calendar reads across provider pages", () => {
  const start = { dateTime: "2026-11-19T15:00:00Z" };
  const page = (ids: string[], nextPageToken?: string) => ({
    ok: true,
    json: async () => ({
      successful: true,
      data: {
        items: ids.map((id) => ({ id, summary: id, start })),
        ...(nextPageToken ? { nextPageToken } : {}),
      },
    }),
  });
  const range = {
    from: new Date("2026-11-19T00:00:00Z"),
    to: new Date("2026-11-20T00:00:00Z"),
    limit: 1,
  };

  beforeEach(() => {
    mocks.findMany.mockResolvedValue([
      { ...existing, provider: "googlecalendar" },
    ]);
  });

  it("follows the provider's next page when asked for more pages", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(page(["first"], "page-2"))
      .mockResolvedValueOnce(page(["second"]));
    vi.stubGlobal("fetch", fetch);
    const [integration] = await activeIntegrationsForBot("bot", "calendar");
    const events = await fetchCalendarEvents(integration, {
      ...range,
      pages: 4,
    });
    expect(events.map((event) => event.id)).toEqual(["first", "second"]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(String(fetch.mock.calls[1]![1].body)).toContain("page-2");
  });

  it("keeps later events after a malformed item without authorizing sync deletes", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(page([""], "page-2"))
      .mockResolvedValueOnce(page(["second"]));
    vi.stubGlobal("fetch", fetch);
    const [integration] = await activeIntegrationsForBot("bot", "calendar");
    const read = await readCalendarPages(integration, { ...range, pages: 2 });
    expect(read.events.map((event) => event.id)).toEqual(["second"]);
    expect(read.complete).toBe(false);
  });

  it("keeps the pages already read when a later page fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(page(["first"], "page-2"))
        .mockRejectedValueOnce(new Error("provider down")),
    );
    const [integration] = await activeIntegrationsForBot("bot", "calendar");
    const events = await fetchCalendarEvents(integration, {
      ...range,
      pages: 4,
    });
    expect(events.map((event) => event.id)).toEqual(["first"]);
  });

  it("reads one page by default", async () => {
    const fetch = vi.fn().mockResolvedValue(page(["first"], "page-2"));
    vi.stubGlobal("fetch", fetch);
    const [integration] = await activeIntegrationsForBot("bot", "calendar");
    await fetchCalendarEvents(integration, range);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("Soko Bot OAuth replacement", () => {
  it("starts OAuth despite an existing active account and preserves its selection until completion", async () => {
    await expect(connectSokoBotIntegration(input)).resolves.toEqual({
      redirectUrl: "https://connect.example/oauth",
    });
    expect(mocks.link).toHaveBeenCalledWith("sokobot:bot", "auth-gmail", {
      callbackUrl: input.returnUrl,
      allowMultiple: true,
    });
    expect(mocks.upsert.mock.calls[0][0].update).toMatchObject({
      pendingComposioAccountId: "replacement",
    });
    expect(mocks.upsert.mock.calls[0][0].update).not.toHaveProperty(
      "composioAccountId",
    );
    expect(mocks.upsert.mock.calls[0][0].update).not.toHaveProperty("status");
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("cleans up a broken OAuth response without changing the selected account", async () => {
    mocks.link.mockResolvedValue({ id: "replacement", redirectUrl: null });
    await expect(connectSokoBotIntegration(input)).rejects.toThrow(
      "no redirect URL",
    );
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith("replacement");
  });

  it("refuses to promote an account other than the one Composio verified", async () => {
    mocks.find.mockResolvedValue({
      ...existing,
      pendingComposioAccountId: "raced-in",
    });
    await expect(
      finalizeSokoBotIntegration({
        ...input,
        expectedComposioAccountId: "verified",
      }),
    ).rejects.toThrow("changed");
    expect(mocks.get).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("finishes the first attempt Composio verified when a second click left another pending", async () => {
    mocks.find.mockResolvedValue({
      ...existing,
      status: "PENDING",
      pendingComposioAccountId: "second-click",
    });
    mocks.get.mockResolvedValue({
      id: "selected",
      status: "ACTIVE",
      toolkit: { slug: "gmail" },
      isDisabled: false,
    });
    await expect(
      finalizeSokoBotIntegration({
        ...input,
        expectedComposioAccountId: "selected",
      }),
    ).resolves.toBe("ACTIVE");
    expect(mocks.get).toHaveBeenCalledWith("selected");
    const update = mocks.updateMany.mock.calls[0][0];
    expect(update.where).toEqual({
      id: "integration",
      composioAccountId: "selected",
      pendingComposioAccountId: "second-click",
    });
    expect(update.data).toMatchObject({
      status: "ACTIVE",
      pendingComposioAccountId: null,
    });
    expect(update.data).not.toHaveProperty("composioAccountId");
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith("second-click");
  });

  it("switches only to the pending ID after verification and resets mailbox ingest state", async () => {
    mocks.find.mockResolvedValue({
      ...existing,
      pendingComposioAccountId: "replacement",
    });
    await expect(finalizeSokoBotIntegration(input)).resolves.toBe("ACTIVE");
    expect(mocks.get).toHaveBeenCalledWith("replacement");
    expect(mocks.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "integration",
          composioAccountId: "selected",
          pendingComposioAccountId: "replacement",
        },
        data: expect.objectContaining({
          composioAccountId: "replacement",
          pendingComposioAccountId: null,
          status: "ACTIVE",
          lastIngestAt: null,
          lastErrorAt: null,
        }),
      }),
    );
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith("selected");
    expect(mocks.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.remove.mock.invocationCallOrder[0],
    );
  });

  it.each(["INITIATED", "INITIALIZING", "FAILED", "REVOKED", "EXPIRED"])(
    "preserves a working account when replacement is %s",
    async (status) => {
      mocks.find.mockResolvedValue({
        ...existing,
        pendingComposioAccountId: "replacement",
      });
      mocks.get.mockResolvedValue({
        id: "replacement",
        status,
        toolkit: { slug: "gmail" },
        isDisabled: false,
      });
      await finalizeSokoBotIntegration(input);
      expect(mocks.updateMany).not.toHaveBeenCalled();
      expect(mocks.remove).not.toHaveBeenCalled();
    },
  );

  it("rejects a stale finalizer without deleting either account", async () => {
    mocks.find.mockResolvedValue({
      ...existing,
      pendingComposioAccountId: "replacement",
    });
    mocks.updateMany.mockResolvedValue({ count: 0 });
    await expect(finalizeSokoBotIntegration(input)).rejects.toThrow("changed");
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("rejects a different toolkit", async () => {
    mocks.get.mockResolvedValue({
      id: "selected",
      status: "ACTIVE",
      toolkit: { slug: "outlook" },
      isDisabled: false,
    });
    await expect(finalizeSokoBotIntegration(input)).rejects.toThrow("provider");
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    connectSokoBotIntegration,
    finalizeSokoBotIntegration,
    disconnectSokoBotIntegration,
  ])(
    "requires the requester's bot in the current workspace",
    async (operation) => {
      mocks.bot.mockResolvedValue(null);
      await expect(operation(input)).rejects.toThrow("Soko Bot not found");
      expect(mocks.bot).toHaveBeenCalledWith({
        where: { userId: "owner", workspaceId: "workspace", archivedAt: null },
      });
      expect(mocks.link).not.toHaveBeenCalled();
      expect(mocks.get).not.toHaveBeenCalled();
      expect(mocks.remove).not.toHaveBeenCalled();
    },
  );

  it("executes only the selected account, never the pending replacement", async () => {
    mocks.findMany.mockResolvedValue([
      { ...existing, pendingComposioAccountId: "replacement" },
    ]);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ successful: true, data: { messages: [] } }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const [integration] = await activeIntegrationsForBot("bot", "email");
    await fetchInboxMessages(integration, { limit: 1 });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      user_id: "sokobot:bot",
      connected_account_id: "selected",
    });
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { sokoBotId: "bot", status: "ACTIVE" },
      }),
    );
  });

  it("pages Gmail with the token it handed back", async () => {
    mocks.findMany.mockResolvedValue([existing]);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        successful: true,
        data: {
          messages: [{ messageId: "m1", messageTimestamp: "2024-01-02" }],
          nextPageToken: "page-3",
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const [integration] = await activeIntegrationsForBot("bot", "email");
    const page = await fetchInboxPage(integration, {
      query: "before:2024/04/01",
      limit: 50,
      pageToken: "page-2",
    });
    const { arguments: args } = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(args).toMatchObject({
      query: "before:2024/04/01",
      max_results: 50,
      page_token: "page-2",
    });
    expect(page.nextPageToken).toBe("page-3");
    expect(page.messages).toHaveLength(1);
  });

  it("marks mail the owner answered later in its thread, and drops their own sent mail", async () => {
    mocks.findMany.mockResolvedValue([existing]);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        successful: true,
        data: {
          messages: [
            {
              messageId: "s1",
              threadId: "t1",
              messageTimestamp: "2026-11-03T10:30:00Z",
            },
            {
              messageId: "s0",
              threadId: "t2",
              messageTimestamp: "2026-11-03T08:00:00Z",
            },
          ],
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const [integration] = await activeIntegrationsForBot("bot", "email");
    const mail = (
      id: string,
      threadId: string,
      receivedAt: string,
      labels: string[] = [],
    ) => ({
      provider: "gmail",
      id,
      threadId,
      from: "ada@example.com",
      to: [],
      subject: id,
      snippet: "",
      receivedAt,
      unread: true,
      labels,
    });

    const result = await withOwnerReplies(
      integration,
      [
        mail("answered", "t1", "2026-11-03T10:00:00.000Z"),
        mail("after-reply", "t2", "2026-11-03T09:00:00.000Z"),
        mail("s1", "t1", "2026-11-03T10:30:00.000Z", ["SENT"]),
      ],
      new Date("2026-11-03T00:00:00Z"),
    );

    const { arguments: args } = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(args.query).toContain("in:sent");
    expect(result.map((m) => [m.id, m.repliedAt ?? null])).toEqual([
      ["answered", "2026-11-03T10:30:00.000Z"],
      ["after-reply", null],
    ]);
  });

  it("marks Gmail mail read and archived by removing its labels", async () => {
    mocks.findMany.mockResolvedValue([existing]);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ successful: true, data: {} }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const [integration] = await activeIntegrationsForBot("bot", "email");
    await modifyInboxMessages(integration, ["m1", "m2"], {
      read: true,
      archive: true,
    });
    expect(fetchMock.mock.calls[0][0]).toContain("GMAIL_BATCH_MODIFY_MESSAGES");
    const { arguments: args } = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(args).toEqual({
      messageIds: ["m1", "m2"],
      removeLabelIds: ["UNREAD", "INBOX"],
    });
  });

  it("drafts a reply in its thread and returns the draft id", async () => {
    mocks.findMany.mockResolvedValue([existing]);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ successful: true, data: { id: "d1" } }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const [integration] = await activeIntegrationsForBot("bot", "email");
    const draftId = await createInboxDraft(integration, {
      to: ["a@acme.com", "b@acme.com"],
      subject: "Re: hi",
      body: "Thanks",
      threadId: "t1",
    });
    const { arguments: args } = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(args).toEqual({
      recipient_email: "a@acme.com",
      extra_recipients: ["b@acme.com"],
      thread_id: "t1",
      body: "Thanks",
    });
    expect(draftId).toBe("d1");
  });

  it("refuses mailbox writes for Outlook", async () => {
    mocks.findMany.mockResolvedValue([{ ...existing, provider: "outlook" }]);
    const [integration] = await activeIntegrationsForBot("bot", "email");
    await expect(
      modifyInboxMessages(integration, ["m1"], { read: true }),
    ).rejects.toThrow("can only be read");
  });

  it("lists Gmail attachments from attachmentList and nested payload parts", async () => {
    mocks.findMany.mockResolvedValue([existing]);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          successful: true,
          data: {
            messageId: "m1",
            messageText: "See attached",
            attachmentList: [
              {
                filename: "invoice-42.pdf",
                mimeType: "application/pdf",
                attachmentId: "att-1",
                size: 2048,
              },
            ],
            payload: {
              parts: [
                { mimeType: "text/plain", filename: "", body: { size: 12 } },
                {
                  mimeType: "multipart/mixed",
                  parts: [
                    {
                      filename: "receipt.png",
                      mimeType: "image/png",
                      body: { attachmentId: "att-2", size: 99 },
                    },
                  ],
                },
              ],
            },
          },
        }),
      }),
    );
    const [integration] = await activeIntegrationsForBot("bot", "email");
    const message = await fetchInboxMessage(integration, "m1");
    expect(message.attachments).toEqual([
      {
        id: "att-1",
        filename: "invoice-42.pdf",
        mimeType: "application/pdf",
        size: 2048,
      },
      { id: "att-2", filename: "receipt.png", mimeType: "image/png", size: 99 },
    ]);
  });

  it("downloads an attachment from the file link Composio returns", async () => {
    mocks.findMany.mockResolvedValue([existing]);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          successful: true,
          data: {
            file: {
              name: "invoice.pdf",
              mimetype: "application/pdf",
              s3url: "https://files.example/invoice.pdf",
            },
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        headers: new Headers(),
        arrayBuffer: async () => new TextEncoder().encode("%PDF").buffer,
      });
    vi.stubGlobal("fetch", fetchMock);
    const [integration] = await activeIntegrationsForBot("bot", "email");
    const bytes = await fetchInboxAttachment(integration, {
      messageId: "m1",
      attachmentId: "att-1",
      filename: "invoice.pdf",
    });
    expect(fetchMock.mock.calls[0][0]).toContain("GMAIL_GET_ATTACHMENT");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).arguments).toEqual({
      message_id: "m1",
      attachment_id: "att-1",
      file_name: "invoice.pdf",
    });
    expect(fetchMock.mock.calls[1][0]).toBe(
      "https://files.example/invoice.pdf",
    );
    expect(bytes.toString()).toBe("%PDF");
  });

  it("reads an attachment returned inline as base64url", async () => {
    mocks.findMany.mockResolvedValue([existing]);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          successful: true,
          data: { data: Buffer.from("hello?").toString("base64url") },
        }),
      }),
    );
    const [integration] = await activeIntegrationsForBot("bot", "email");
    const bytes = await fetchInboxAttachment(integration, {
      messageId: "m1",
      attachmentId: "att-1",
      filename: "a.txt",
    });
    expect(bytes.toString()).toBe("hello?");
  });

  it("keeps the HTTP status of a tool call Composio answers 200 but failed", async () => {
    mocks.findMany.mockResolvedValue([existing]);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          successful: false,
          error: 'Gmail refused "Subject: Confidential merger" sk_live_abc123',
        }),
      }),
    );
    const [integration] = await activeIntegrationsForBot("bot", "email");
    const failure = await fetchInboxAttachment(integration, {
      messageId: "m1",
      attachmentId: "att-1",
      filename: "a.txt",
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SokoBotIntegrationError);
    expect(messageSafeErrorFields(failure)).toEqual({
      errorName: "Error",
      operation: "GMAIL_GET_ATTACHMENT",
      status: 200,
    });
  });

  it("logs an unreadable attachment without the result's keys, which can quote a mail", async () => {
    const warnings = expectCoreLog(
      "warn",
      "A mailbox returned an attachment Sokosumi cannot read",
    );
    mocks.findMany.mockResolvedValue([existing]);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          successful: true,
          data: { "Confidential merger with Acme": { sk_live_abc123: 1 } },
        }),
      }),
    );
    const [integration] = await activeIntegrationsForBot("bot", "email");
    await expect(
      fetchInboxAttachment(integration, {
        messageId: "m1",
        attachmentId: "att-1",
        filename: "a.txt",
      }),
    ).rejects.toThrow("cannot read");
    expect(warnings[0]?.event).toMatchObject({
      integration: { provider: "gmail", operation: "GMAIL_GET_ATTACHMENT" },
    });
    const drained = JSON.stringify(warnings[0]?.event);
    expect(drained).not.toContain("Confidential merger");
    expect(drained).not.toContain("sk_live");
  });

  it("searches Outlook without $filter or $orderby and applies since itself", async () => {
    mocks.findMany.mockResolvedValue([{ ...existing, provider: "outlook" }]);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        successful: true,
        data: {
          value: [
            { id: "new", receivedDateTime: "2026-09-01T00:00:00Z" },
            { id: "old", receivedDateTime: "2024-01-01T00:00:00Z" },
          ],
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const [integration] = await activeIntegrationsForBot("bot", "email");
    const messages = await fetchInboxMessages(integration, {
      query: "participants:anna@acme.com",
      since: new Date("2025-10-01T00:00:00Z"),
      limit: 5,
    });
    const { arguments: args } = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(args).toEqual({
      max_results: 5,
      search: '"participants:anna@acme.com"',
      top: 5,
    });
    expect(messages.map((m) => m.id)).toEqual(["new"]);
  });

  it("disconnects both selected and pending accounts", async () => {
    mocks.deleteRow.mockResolvedValue({
      ...existing,
      pendingComposioAccountId: "replacement",
    });
    await disconnectSokoBotIntegration(input);
    expect(mocks.remove.mock.calls).toEqual([["selected"], ["replacement"]]);
  });

  it("includes pending replacements when deleting a bot", async () => {
    mocks.findMany.mockResolvedValue([
      { ...existing, pendingComposioAccountId: "replacement" },
    ]);
    expect(
      await revokeSokoBotIntegrationAccounts("bot", [
        { ...existing, pendingComposioAccountId: "replacement" },
      ]),
    ).toEqual({
      revoked: 1,
      failed: [],
    });
    expect(mocks.remove.mock.calls).toEqual([["selected"], ["replacement"]]);
  });
});

it("attempts both account revocations and reports a provider once on partial failure", async () => {
  mocks.findMany.mockResolvedValue([
    { ...existing, pendingComposioAccountId: "replacement" },
  ]);
  mocks.remove.mockRejectedValue(new Error("upstream unavailable"));
  // One event per revoke, listing every account Composio kept.
  const errors = expectCoreLog(
    "error",
    "Could not revoke a Soko Bot's integration accounts at Composio",
  );
  expect(
    await revokeSokoBotIntegrationAccounts("bot", [
      { ...existing, pendingComposioAccountId: "replacement" },
    ]),
  ).toEqual({
    revoked: 0,
    failed: ["gmail"],
  });
  expect(mocks.remove.mock.calls).toEqual([["selected"], ["replacement"]]);
  expect(errors[0]).toMatchObject({ why: "Composio refused the delete" });
  expect(errors[0]?.event.error).toMatchObject({
    cause: { message: "upstream unavailable" },
  });
  expect(errors[0]?.event).toMatchObject({
    integrationRevoke: {
      failures: [
        {
          sokoBotId: "bot",
          provider: "gmail",
          accountId: "selected",
          cause: { message: "upstream unavailable" },
        },
        {
          sokoBotId: "bot",
          provider: "gmail",
          accountId: "replacement",
          cause: { message: "upstream unavailable" },
        },
      ],
    },
  });
});

it("keeps every bot's failed accounts when one request revokes for several bots", async () => {
  // A member removal revokes per shared bot on the same request event.
  const errors = expectCoreLog(
    "error",
    "Could not revoke a Soko Bot's integration accounts at Composio",
  );
  mocks.remove.mockImplementation(async (accountId: string) => {
    throw new Error(`refused ${accountId}`);
  });
  await inRequest(async () => {
    await revokeSokoBotIntegrationAccounts("bot-a", [
      { ...existing, composioAccountId: "account-a" },
    ]);
    await revokeSokoBotIntegrationAccounts("bot-b", [
      { ...existing, composioAccountId: "account-b" },
    ]);
  });
  expect(errors[0]?.event).toMatchObject({
    integrationRevoke: {
      failures: [
        {
          sokoBotId: "bot-a",
          accountId: "account-a",
          cause: { message: "refused account-a" },
        },
        {
          sokoBotId: "bot-b",
          accountId: "account-b",
          cause: { message: "refused account-b" },
        },
      ],
    },
  });
});

describe("OAuth retries and failures", () => {
  it("selects the latest persisted retry, including when an older OAuth callback arrives", async () => {
    let pendingId: string | null = null;
    mocks.find.mockImplementation(async () => ({
      ...existing,
      pendingComposioAccountId: pendingId,
    }));
    mocks.upsert.mockImplementation(async ({ update }) => {
      pendingId = update.pendingComposioAccountId;
    });
    mocks.link.mockResolvedValueOnce({
      id: "attempt-one",
      redirectUrl: "https://connect.example/one",
    });
    mocks.link.mockResolvedValueOnce({
      id: "attempt-two",
      redirectUrl: "https://connect.example/two",
    });
    await connectSokoBotIntegration(input);
    await connectSokoBotIntegration(input);
    expect(mocks.remove.mock.calls).toEqual([["attempt-one"]]);
    // The callback has only a provider, so it must check the current persisted
    // attempt, never adopt an account ID supplied by a browser or list order.
    mocks.get.mockResolvedValue({
      id: "attempt-two",
      status: "INITIATED",
      toolkit: { slug: "gmail" },
    });
    expect(await finalizeSokoBotIntegration(input)).toBe("PENDING");
    expect(mocks.updateMany).not.toHaveBeenCalled();
    mocks.get.mockResolvedValue({
      id: "attempt-two",
      status: "ACTIVE",
      toolkit: { slug: "gmail" },
      isDisabled: false,
    });
    expect(await finalizeSokoBotIntegration(input)).toBe("ACTIVE");
    expect(mocks.get.mock.calls).toEqual([["attempt-two"], ["attempt-two"]]);
    expect(mocks.remove.mock.calls).toEqual([["attempt-one"], ["selected"]]);
  });

  it("creates the initial pending selection when there is no local connection", async () => {
    mocks.find.mockResolvedValue(null);
    await connectSokoBotIntegration(input);
    expect(mocks.upsert.mock.calls[0][0].create).toMatchObject({
      sokoBotId: "bot",
      provider: "gmail",
      composioAccountId: "replacement",
      status: "PENDING",
    });
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it.each(["PENDING", "FAILED", "REVOKED"])(
    "retries a local %s connection without losing its account",
    async (status) => {
      mocks.find.mockResolvedValue({ ...existing, status });
      await connectSokoBotIntegration(input);
      expect(mocks.upsert.mock.calls[0][0].update).toHaveProperty(
        "pendingComposioAccountId",
        "replacement",
      );
      expect(mocks.upsert.mock.calls[0][0].update).not.toHaveProperty(
        "composioAccountId",
      );
      expect(mocks.remove).not.toHaveBeenCalled();
    },
  );

  it.each(["ACTIVE", "FAILED", "REVOKED", "INITIATED"])(
    "still finalizes a pre-migration or first connection in state %s",
    async (status) => {
      mocks.get.mockResolvedValue({
        id: "selected",
        status,
        toolkit: { slug: "gmail" },
        isDisabled: false,
      });
      expect(await finalizeSokoBotIntegration(input)).toBe(
        status === "INITIATED" ? "PENDING" : status,
      );
      expect(mocks.updateMany.mock.calls[0][0].data).not.toHaveProperty(
        "cursor",
      );
      expect(mocks.remove).not.toHaveBeenCalled();
    },
  );

  it("keeps the working selection if persistence fails", async () => {
    mocks.upsert.mockRejectedValue(new Error("database unavailable"));
    await expect(connectSokoBotIntegration(input)).rejects.toThrow(
      "database unavailable",
    );
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith("replacement");
    mocks.remove.mockClear();
    mocks.find.mockResolvedValue({
      ...existing,
      pendingComposioAccountId: "replacement",
    });
    mocks.updateMany.mockRejectedValue(new Error("database unavailable"));
    await expect(finalizeSokoBotIntegration(input)).rejects.toThrow(
      "database unavailable",
    );
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("does not replace the selected account on an upstream status error", async () => {
    mocks.find.mockResolvedValue({
      ...existing,
      pendingComposioAccountId: "replacement",
    });
    mocks.get.mockRejectedValue(new Error("upstream unavailable"));
    await expect(finalizeSokoBotIntegration(input)).rejects.toThrow(
      "upstream unavailable",
    );
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("does not promote a disabled replacement", async () => {
    mocks.find.mockResolvedValue({
      ...existing,
      pendingComposioAccountId: "replacement",
    });
    mocks.get.mockResolvedValue({
      id: "replacement",
      status: "ACTIVE",
      toolkit: { slug: "gmail" },
      isDisabled: true,
    });
    expect(await finalizeSokoBotIntegration(input)).toBe("FAILED");
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("keeps the successfully persisted replacement if old-account cleanup fails", async () => {
    mocks.find.mockResolvedValue({
      ...existing,
      pendingComposioAccountId: "replacement",
    });
    mocks.remove.mockRejectedValue(new Error("cleanup unavailable"));
    expect(await finalizeSokoBotIntegration(input)).toBe("ACTIVE");
    expect(mocks.updateMany).toHaveBeenCalledOnce();
  });
});

describe("installed Composio link contract", () => {
  it.each([
    ["no accounts", []],
    ["one active", ["ACTIVE"]],
    ["multiple active", ["ACTIVE", "ACTIVE"]],
    ["abandoned and revoked", ["INITIATED", "FAILED", "REVOKED"]],
    ["mixed", ["ACTIVE", "INITIATED", "FAILED", "REVOKED"]],
  ])(
    "connects with %s without choosing or deleting an upstream account",
    async (_name, statuses) => {
      const transport = vi.fn(async () =>
        Response.json({
          connected_account_id: "new-from-sdk",
          redirect_url: "https://connect.example/oauth",
        }),
      );
      vi.stubGlobal("fetch", transport);
      const sdk = new Composio({
        apiKey: "ak_test",
        baseURL: "https://composio.example",
        allowTracking: false,
        disableVersionCheck: true,
        logger: composioLogger,
      });
      const list = vi.spyOn(sdk.connectedAccounts, "list").mockResolvedValue({
        items: statuses
          .filter((status) => status === "ACTIVE")
          .map((_, index) => ({
            id: `upstream-${index}`,
            status: "ACTIVE",
            statusReason: null,
            authConfig: {
              id: "auth-gmail",
              isComposioManaged: true,
              isDisabled: false,
            },
            toolkit: { slug: "gmail" },
            isDisabled: false,
            createdAt: "2026-01-01",
            updatedAt: "2026-01-01",
          })),
        totalPages: 1,
        nextCursor: null,
      });
      if (statuses.includes("ACTIVE")) {
        await expect(
          sdk.connectedAccounts.link("sokobot:bot", "auth-gmail", {
            allowMultiple: false,
          }),
        ).rejects.toThrow("Multiple connected accounts found");
        expect(transport).not.toHaveBeenCalled();
      }
      mocks.link.mockImplementation(
        sdk.connectedAccounts.link.bind(sdk.connectedAccounts),
      );
      await expect(connectSokoBotIntegration(input)).resolves.toEqual({
        redirectUrl: "https://connect.example/oauth",
      });
      // Core links with allowMultiple: true, and the SDK warns on that branch
      // whenever an active account exists; Core logs that warning as info
      // (pending: the upstream Composio report drafted in the core-logging
      // notes, after which the mapping goes).
      expect(
        coreLogEvents().flatMap((event) =>
          Array.isArray(event.libraryLogs) ? event.libraryLogs : [],
        ),
      ).toEqual(
        statuses.includes("ACTIVE")
          ? [
              expect.objectContaining({
                source: "composio",
                level: "info",
                message: expect.stringMatching(
                  /^\[Warn:AllowMultiple\] Multiple connected accounts found/,
                ),
              }),
            ]
          : [],
      );
      expect(list).toHaveBeenCalledWith(
        {
          userIds: ["sokobot:bot"],
          authConfigIds: ["auth-gmail"],
          statuses: ["ACTIVE"],
        },
        undefined,
      );
      expect(
        mocks.upsert.mock.calls[0][0].update.pendingComposioAccountId,
      ).toBe("new-from-sdk");
      expect(mocks.remove).not.toHaveBeenCalled();
    },
  );
});

describe("connection lifecycle races", () => {
  it("captures the latest pending account at disconnect's atomic deletion", async () => {
    // The earlier read would have captured the old pending ID. Atomic deletion
    // returns a concurrent reconnect's newly persisted ID instead.
    mocks.find.mockResolvedValue({
      ...existing,
      pendingComposioAccountId: "older",
    });
    mocks.deleteRow.mockResolvedValue({
      ...existing,
      pendingComposioAccountId: "newer",
    });
    await disconnectSokoBotIntegration(input);
    expect(mocks.find).not.toHaveBeenCalled();
    expect(mocks.remove.mock.calls).toEqual([["selected"], ["newer"]]);
    expect(mocks.deleteRow.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.remove.mock.invocationCallOrder[0],
    );
  });

  it("does not erase a reconnect persisted during disconnect's remote cleanup", async () => {
    mocks.remove.mockImplementationOnce(async () => {
      await connectSokoBotIntegration(input);
    });
    await disconnectSokoBotIntegration(input);
    expect(mocks.deleteRow).toHaveBeenCalledOnce();
    expect(mocks.deleteRow.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.upsert.mock.invocationCallOrder[0],
    );
    expect(mocks.remove.mock.calls).toEqual([["selected"]]);
  });

  it("revalidates the bot under its write lock before persisting authorization", async () => {
    await connectSokoBotIntegration(input);
    expect(mocks.botUpdate).toHaveBeenCalledWith({
      where: {
        id: "bot",
        userId: "owner",
        workspaceId: "workspace",
        archivedAt: null,
        deletedAt: null,
      },
      data: { updatedAt: expect.any(Date) },
      select: { id: true },
    });
    expect(mocks.botUpdate.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.upsert.mock.invocationCallOrder[0],
    );
  });

  it("cleans up only the new authorization if bot deletion wins persistence", async () => {
    mocks.botUpdate.mockRejectedValue(new Error("bot was deleted"));
    await expect(connectSokoBotIntegration(input)).rejects.toThrow(
      "bot was deleted",
    );
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith("replacement");
  });

  it("leaves upstream accounts untouched if atomic disconnection fails", async () => {
    mocks.deleteRow.mockRejectedValue(new Error("database unavailable"));
    await expect(disconnectSokoBotIntegration(input)).rejects.toThrow(
      "database unavailable",
    );
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("treats an already removed integration as disconnected", async () => {
    mocks.deleteRow.mockRejectedValue({ code: "P2025" });
    await expect(disconnectSokoBotIntegration(input)).resolves.toBeUndefined();
    expect(mocks.remove).not.toHaveBeenCalled();
  });
});

it("does not revoke a pending account promoted before the connection row lock", async () => {
  mocks.lockIntegration.mockImplementation(async () => {
    // A finalizer won before this transaction locked the integration.
    mocks.find.mockResolvedValue({
      ...existing,
      composioAccountId: "promoted",
      pendingComposioAccountId: null,
    });
  });
  await connectSokoBotIntegration(input);
  expect(mocks.lockIntegration.mock.invocationCallOrder[0]).toBeLessThan(
    mocks.find.mock.invocationCallOrder[0],
  );
  expect(mocks.remove).not.toHaveBeenCalled();
});

it("cleans up the exact pending ID superseded by serialized concurrent connections", async () => {
  let pendingId: string | null = "original-pending";
  let transactionTail = Promise.resolve();
  mocks.transaction.mockImplementation((operation) => {
    const run = transactionTail.then(() =>
      operation({
        $queryRaw: mocks.lockIntegration,
        sokoBot: { update: mocks.botUpdate },
        sokoBotIntegration: { upsert: mocks.upsert, findUnique: mocks.find },
      }),
    );
    transactionTail = run.then(() => undefined);
    return run;
  });
  mocks.find.mockImplementation(async () => ({
    ...existing,
    pendingComposioAccountId: pendingId,
  }));
  mocks.upsert.mockImplementation(async ({ update }) => {
    pendingId = update.pendingComposioAccountId;
  });
  mocks.link.mockResolvedValueOnce({
    id: "first",
    redirectUrl: "https://connect.example/first",
  });
  mocks.link.mockResolvedValueOnce({
    id: "second",
    redirectUrl: "https://connect.example/second",
  });
  await Promise.all([
    connectSokoBotIntegration(input),
    connectSokoBotIntegration(input),
  ]);
  expect(pendingId).toBe("second");
  expect(mocks.remove.mock.calls.flat().sort()).toEqual([
    "first",
    "original-pending",
  ]);
  expect(mocks.remove).not.toHaveBeenCalledWith("selected");
  expect(mocks.remove).not.toHaveBeenCalledWith("second");
});

const githubIntegration = {
  id: "integration",
  sokoBotId: "bot",
  provider: {
    id: "github",
    name: "GitHub",
    kinds: [] as const,
    logoUrl: "",
    tools: {},
  },
  composioAccountId: "acc",
  connectorUserId: null,
  cursor: null,
};

function githubAccount(id: string) {
  return {
    id: "acc",
    status: "ACTIVE",
    isDisabled: false,
    toolkit: { slug: "github" },
    authConfig: { id, isComposioManaged: id === "managed", isDisabled: false },
  };
}

describe("GitHub tools", () => {
  const read = "GITHUB_GET_A_REPOSITORY";
  const listIssues = "GITHUB_LIST_REPOSITORY_ISSUES";
  const write = "GITHUB_CREATE_AN_ISSUE";
  const admin = "GITHUB_ADD_REPOSITORY_TO_APP_INSTALLATION";
  it.each(["ac_read", "ac_write"])(
    "refuses writes through the read capability for %s even with an incorrect upstream read hint",
    async (config) => {
      mocks.get.mockResolvedValue(githubAccount(config));
      mocks.getRawComposioTools.mockResolvedValue([
        { slug: write, name: write, tags: ["readOnlyHint"] },
      ]);
      const tools = await listIntegrationTools(githubIntegration, {
        limit: 10,
      });
      expect(tools.filter((tool) => tool.readOnly)).toEqual([]);
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      await expect(
        readIntegrationTool(githubIntegration, write, {}),
      ).rejects.toThrow(/GitHub read tools/);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
  it.each([
    ["ac_read", [read, listIssues]],
    ["managed", [read, listIssues]],
    ["ac_write", [read, listIssues, write]],
  ] as const)(
    "filters discovery and refuses unlisted tools for %s",
    async (config, allowed) => {
      mocks.bot.mockResolvedValue({ id: "bot" });
      mocks.get.mockResolvedValue(githubAccount(config));
      mocks.getRawComposioTools.mockResolvedValue(
        [read, listIssues, write, admin, "GITHUB_NEW_ACTION"].map((slug) => ({
          slug,
          name: slug,
        })),
      );
      const tools = await listIntegrationTools(githubIntegration, {
        limit: 10,
        query: "repository",
      });
      expect(tools.map((tool) => tool.slug)).toEqual(allowed);
      const fetchMock = vi.fn(async () =>
        Response.json({ successful: true, data: { ok: true } }),
      );
      vi.stubGlobal("fetch", fetchMock);
      for (const slug of [
        admin,
        "GITHUB_NEW_ACTION",
        ...(config !== "ac_write" ? [write] : []),
      ]) {
        await expect(
          runIntegrationTool(githubIntegration, slug.toLowerCase(), {}),
        ).rejects.toThrow(/GitHub/);
      }
      expect(fetchMock).not.toHaveBeenCalled();
      for (const slug of allowed)
        await runIntegrationTool(githubIntegration, slug, {});
      expect(fetchMock).toHaveBeenCalledTimes(allowed.length);
    },
  );

  it("refuses a managed account outside its personal bot", async () => {
    mocks.get.mockResolvedValue(githubAccount("managed"));
    mocks.bot.mockResolvedValue(null);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      runIntegrationTool(githubIntegration, read, {}),
    ).rejects.toThrow(/personal assistant/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks unknown custom accounts and refuses to guess on lookup failure", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    mocks.get.mockResolvedValue(githubAccount("broad"));
    await expect(
      listIntegrationTools(githubIntegration, { limit: 10 }),
    ).rejects.toThrow(/Reconnect GitHub/);
    await expect(
      runIntegrationTool(githubIntegration, read, {}),
    ).rejects.toThrow(/Reconnect GitHub/);
    mocks.get.mockRejectedValue(new Error("timeout"));
    await expect(
      runIntegrationTool(githubIntegration, read, {}),
    ).rejects.toThrow(/could not be verified/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Composio 401/5xx vs not-found", () => {
  beforeEach(() => {
    mocks.get.mockResolvedValue(githubAccount("ac_read"));
  });
  it("does not treat a toolkit fetch 401 as a missing toolkit during connect", async () => {
    mocks.toolkitGet.mockRejectedValue(
      new ComposioToolkitFetchError("Unable to retrieve toolkit", {
        cause: { status: 401 },
      }),
    );
    await expect(connectSokoBotIntegration(input)).rejects.toMatchObject({
      message: expect.stringContaining("Composio (toolkit):"),
      kind: "UPSTREAM",
    });
    expect(mocks.link).not.toHaveBeenCalled();
  });

  it("does not treat a toolkit fetch 5xx as a missing toolkit during connect", async () => {
    mocks.toolkitGet.mockRejectedValue(
      new ComposioToolkitFetchError("Unable to retrieve toolkit", {
        cause: { status: 503 },
      }),
    );
    await expect(connectSokoBotIntegration(input)).rejects.toMatchObject({
      kind: "UPSTREAM",
    });
    expect(mocks.link).not.toHaveBeenCalled();
  });

  it("still connects when Composio reports the toolkit slug as not found", async () => {
    mocks.toolkitGet.mockRejectedValue(
      new ComposioToolkitNotFoundError("Toolkit with slug gmail not found"),
    );
    await expect(connectSokoBotIntegration(input)).resolves.toEqual({
      redirectUrl: "https://connect.example/oauth",
    });
    expect(mocks.upsert.mock.calls[0][0].create).toMatchObject({
      name: "Gmail",
    });
  });

  it("maps a tool list 401 to an upstream error, not not-found", async () => {
    mocks.getRawComposioTools.mockRejectedValue(
      new ComposioToolFetchError("Unable to retrieve tool", {
        cause: { status: 401 },
      }),
    );
    await expect(
      listIntegrationTools(githubIntegration, { limit: 10 }),
    ).rejects.toMatchObject({
      message: expect.stringContaining("Composio (list tools):"),
      kind: "UPSTREAM",
    });
  });

  it("maps a genuine tool-not-found error as NOT_FOUND", async () => {
    mocks.getRawComposioTools.mockRejectedValue(
      new ComposioToolNotFoundError("Tool with slug GITHUB_X not found"),
    );
    await expect(
      listIntegrationTools(githubIntegration, { limit: 10 }),
    ).rejects.toMatchObject({ kind: "NOT_FOUND" });
  });
});

describe("GitHub pull request reads", () => {
  beforeEach(() => {
    mocks.get.mockResolvedValue(githubAccount("ac_read"));
  });
  const tool = (slug: string, readOnly = true) => ({
    slug,
    name: slug,
    description: null,
    inputParameters: {},
    tags: readOnly ? ["readOnlyHint"] : [],
  });
  const pullRequestTools = [
    "GITHUB_LIST_PULL_REQUESTS",
    "GITHUB_FIND_PULL_REQUESTS",
    "GITHUB_GET_A_PULL_REQUEST",
  ];
  // Composio returns a tool only when it has every word of the search.
  const composioSearch = (query: { tools?: string[]; search?: string }) =>
    Promise.resolve(
      query.tools
        ? query.tools.map((slug) => tool(slug))
        : query.search?.includes("merged")
          ? []
          : [tool("GITHUB_LIST_COMMITS"), tool("GITHUB_LIST_PULL_REQUESTS")],
    );

  it("lists the pull request read tools when the search matches nothing", async () => {
    mocks.getRawComposioTools.mockImplementation(composioSearch);
    const tools = await listIntegrationTools(githubIntegration, {
      query: "pull request merged list repository",
      limit: 50,
    });
    // Pinned first, then what the word-by-word search found.
    expect(tools.map((entry) => entry.slug)).toEqual([
      ...pullRequestTools,
      "GITHUB_LIST_COMMITS",
    ]);
    expect(tools.every((entry) => entry.readOnly)).toBe(true);
  });

  it("lists them first, once, ahead of what the search found", async () => {
    mocks.getRawComposioTools.mockImplementation(composioSearch);
    const tools = await listIntegrationTools(githubIntegration, {
      query: "list PRs",
      limit: 50,
    });
    expect(tools.map((entry) => entry.slug)).toEqual([
      ...pullRequestTools,
      "GITHUB_LIST_COMMITS",
    ]);
  });

  it("leaves out a pinned tool Composio no longer marks read-only", async () => {
    mocks.getRawComposioTools.mockImplementation(
      (query: { tools?: string[] }) =>
        Promise.resolve(
          (query.tools ?? []).map((slug) =>
            tool(slug, slug !== "GITHUB_FIND_PULL_REQUESTS"),
          ),
        ),
    );
    const tools = await listIntegrationTools(githubIntegration, {
      query: "merged pull requests",
      limit: 50,
    });
    expect(tools.map((entry) => entry.slug)).toEqual([
      "GITHUB_LIST_PULL_REQUESTS",
      "GITHUB_GET_A_PULL_REQUEST",
    ]);
  });

  it("keeps the search when Composio cannot fetch the pinned tools", async () => {
    mocks.getRawComposioTools.mockImplementation(
      (query: { tools?: string[] }) =>
        query.tools
          ? Promise.reject(new ComposioToolNotFoundError("Tool not found"))
          : Promise.resolve([tool("GITHUB_LIST_PULL_REQUESTS")]),
    );
    const tools = await listIntegrationTools(githubIntegration, {
      query: "pull requests",
      limit: 50,
    });
    expect(tools.map((entry) => entry.slug)).toEqual([
      "GITHUB_LIST_PULL_REQUESTS",
    ]);
  });

  it("searches word by word when no tool has every word of the query", async () => {
    mocks.getRawComposioTools.mockImplementation((query: { search?: string }) =>
      Promise.resolve(
        query.search === "mark"
          ? [tool("SLACK_SET_READ_CURSOR_IN_A_CONVERSATION")]
          : query.search === "read"
            ? [
                tool("SLACK_FETCH_CONVERSATION_HISTORY"),
                tool("SLACK_SET_READ_CURSOR_IN_A_CONVERSATION"),
              ]
            : [],
      ),
    );
    const tools = await listIntegrationTools(
      {
        ...githubIntegration,
        provider: { ...githubIntegration.provider, id: "slack" },
      },
      { query: "mark all as read", limit: 20 },
    );
    expect(tools.map((entry) => entry.slug)).toEqual([
      "SLACK_SET_READ_CURSOR_IN_A_CONVERSATION",
      "SLACK_FETCH_CONVERSATION_HISTORY",
    ]);
  });

  it("asks Composio only for the search when the query is about something else", async () => {
    mocks.getRawComposioTools.mockResolvedValue([]);
    await listIntegrationTools(githubIntegration, {
      query: "create issue",
      limit: 20,
    });
    await listIntegrationTools(
      {
        ...githubIntegration,
        provider: { ...githubIntegration.provider, id: "slack" },
      },
      { query: "pull request", limit: 20 },
    );
    expect(
      mocks.getRawComposioTools.mock.calls.map(([query]) => query),
    ).toEqual([
      { toolkits: ["github"], search: "create issue", limit: 100 },
      { toolkits: ["github"], search: "create", limit: 100 },
      { toolkits: ["github"], search: "issue", limit: 100 },
      { toolkits: ["slack"], search: "pull request", limit: 20 },
      { toolkits: ["slack"], search: "pull", limit: 20 },
      { toolkits: ["slack"], search: "request", limit: 20 },
    ]);
  });

  it("says an empty search is not a missing tool", () => {
    expect(
      integrationToolSearchResult([], "recent commits by me").note,
    ).toMatch(/search again with one or two words/);
    expect(integrationToolSearchResult([], undefined)).toEqual({ tools: [] });
    expect(
      integrationToolSearchResult(
        [
          {
            slug: "GITHUB_LIST_COMMITS",
            name: "List commits",
            description: null,
            inputSchema: {},
            readOnly: true,
          },
        ],
        "commits",
      ).note,
    ).toBeUndefined();
  });
});

describe("ad toolkits stay off the Soko Bot", () => {
  const googleAdsIntegration = {
    ...githubIntegration,
    provider: {
      ...githubIntegration.provider,
      id: "googleads",
      name: "Google Ads",
    },
  };
  const refusal =
    /Google Ads is used through the Project's ad account: start with list_ad_accounts/;

  it("leaves ad toolkits out of the catalog", async () => {
    const managed = { composioManagedAuthSchemes: ["OAUTH2"] };
    mocks.toolkitGet.mockResolvedValue([
      { slug: "TIKTOK", name: "TikTok", ...managed },
      { slug: "GOOGLEADS", name: "Google Ads", ...managed },
      { slug: "metaads", name: "Meta Ads", ...managed },
      {
        slug: "webhooks",
        name: "Webhooks",
        meta: { description: "Works with GitHub" },
        ...managed,
      },
      { slug: "github", name: "GitHub", ...managed },
      // Needs the owner's own OAuth app or API key: no one-click connect.
      { slug: "selfhosted", name: "Self-hosted", authSchemes: ["API_KEY"] },
    ]);
    const entries = await searchSokoBotIntegrationCatalog("");
    expect(entries.map((entry) => entry.provider)).toEqual([
      "webhooks",
      "github",
    ]);
    const matched = await searchSokoBotIntegrationCatalog("github", 1);
    expect(matched.map((entry) => entry.provider)).toEqual(["github"]);
  });

  it("lists the fixed curated toolkits in an eval lane, never the live catalog or its cache", async () => {
    const { runInEvalWorld } = await import("@/lib/evals/eval-world-context");
    mocks.toolkitGet.mockClear();
    const entries = await runInEvalWorld("ws-eval", () =>
      searchSokoBotIntegrationCatalog("github"),
    );
    expect(mocks.toolkitGet).not.toHaveBeenCalled();
    // The curated list, not the cached live entries above ("webhooks").
    expect(entries.map((entry) => entry.provider)).toEqual(["github"]);
    expect(
      (
        await runInEvalWorld("ws-eval", () =>
          searchSokoBotIntegrationCatalog(""),
        )
      ).some((entry) => entry.provider === "webhooks"),
    ).toBe(false);
  });

  it("refuses to list an ad toolkit's tools", async () => {
    await expect(
      listIntegrationTools(googleAdsIntegration, { limit: 10 }),
    ).rejects.toThrow(refusal);
    expect(mocks.getRawComposioTools).not.toHaveBeenCalled();
  });

  it("refuses to run a tool of an ad toolkit", async () => {
    await expect(
      runIntegrationTool(googleAdsIntegration, "GOOGLEADS_SEARCH", {}),
    ).rejects.toThrow(refusal);
  });

  it("refuses a GOOGLEADS_ or METAADS_ tool whatever the integration", async () => {
    await expect(
      runIntegrationTool(githubIntegration, "googleads_search", {}),
    ).rejects.toThrow(refusal);
    await expect(
      runIntegrationTool(githubIntegration, "METAADS_CREATE_CAMPAIGN", {}),
    ).rejects.toThrow(/Meta Ads is used through the Project's ad account/);
  });

  it("still runs other toolkits' tools", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ successful: true, data: { ok: true } }),
      ),
    );
    await expect(
      runIntegrationTool(
        {
          ...githubIntegration,
          provider: { ...githubIntegration.provider, id: "slack" },
        },
        "SLACK_TEST_AUTH",
        {},
      ),
    ).resolves.toEqual({ ok: true });
  });
});

describe("GitHub search UTC normalization and response compaction", () => {
  beforeEach(() => {
    mocks.get.mockResolvedValue(githubAccount("ac_read"));
  });
  it("normalizes timezone offsets to UTC Z before calling Composio and compacts search results", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({
        successful: true,
        data: {
          total_count: 1,
          incomplete_results: false,
          items: [
            {
              number: 42,
              title: "Ship GitHub compaction",
              state: "closed",
              draft: false,
              user: {
                login: "patricktobler",
                avatar_url: "https://example.com",
              },
              created_at: "2026-12-01T08:00:00Z",
              updated_at: "2026-12-01T10:00:00Z",
              closed_at: "2026-12-01T10:00:00Z",
              html_url: "https://github.com/masumi-network/sokosumi/pull/42",
              labels: [{ name: "core", color: "0e8a16" }],
              pull_request: {
                url: "https://api.github.com/repos/masumi-network/sokosumi/pulls/42",
                merged_at: "2026-12-01T09:55:00Z",
              },
              body: "Full body text",
              timeline_url: "https://api.github.com/timeline",
            },
          ],
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const callerArgs = {
      q: "repo:masumi-network/sokosumi is:pr merged:2026-12-01T00:00:00+01:00..2026-12-01T23:59:59+01:00",
      per_page: 50,
    };
    const result = await runIntegrationTool(
      githubIntegration,
      "GITHUB_FIND_PULL_REQUESTS",
      callerArgs,
    );

    expect(callerArgs.q).toContain("+01:00");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const requestInit = fetchMock.mock.calls[0]?.[1];
    const sentBody = JSON.parse(String(requestInit?.body ?? "{}"));
    expect(sentBody.arguments).toEqual({
      q: "repo:masumi-network/sokosumi is:pr merged:2026-11-30T23:00:00Z..2026-12-01T22:59:59Z",
      per_page: 50,
    });
    expect(result).toEqual({
      total_count: 1,
      incomplete_results: false,
      items: [
        {
          number: 42,
          title: "Ship GitHub compaction",
          state: "closed",
          draft: false,
          author: "patricktobler",
          merged_at: "2026-12-01T09:55:00Z",
          created_at: "2026-12-01T08:00:00Z",
          updated_at: "2026-12-01T10:00:00Z",
          closed_at: "2026-12-01T10:00:00Z",
          html_url: "https://github.com/masumi-network/sokosumi/pull/42",
          labels: ["core"],
          bodyPreview: "Full body text",
          isPullRequest: true,
        },
      ],
    });
  });

  it("compacts raw arrays and wrapped PR/commit lists while leaving GITHUB_GET_A_PULL_REQUEST untouched", async () => {
    const rawPr = {
      number: 99,
      title: "Fix queue backoff",
      state: "open",
      draft: true,
      user: { login: "codepat", followers_url: "https://api.github.com/f" },
      html_url: "https://github.com/masumi-network/sokosumi/pull/99",
      base: { ref: "main", repo: { full_name: "masumi-network/sokosumi" } },
      head: {
        ref: "fix/backoff",
        repo: { full_name: "masumi-network/sokosumi" },
      },
      _links: { self: { href: "https://api.github.com/pulls/99" } },
      body: "Detailed PR description.",
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ successful: true, data: [rawPr] })),
    );
    await expect(
      runIntegrationTool(githubIntegration, "GITHUB_LIST_PULL_REQUESTS", {}),
    ).resolves.toEqual([
      {
        number: 99,
        title: "Fix queue backoff",
        state: "open",
        draft: true,
        author: "codepat",
        html_url: "https://github.com/masumi-network/sokosumi/pull/99",
        base: "main",
        head: "fix/backoff",
        bodyPreview: "Detailed PR description.",
      },
    ]);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          successful: true,
          data: {
            details: [
              {
                sha: "1234567890abcdef1234567890abcdef12345678",
                commit: {
                  author: { name: "Patrick", date: "2026-12-01T12:00:00Z" },
                  message: "fix(core): compact commits",
                  tree: { sha: "0000" },
                  verification: { signature: "PGP" },
                },
                author: {
                  login: "patricktobler",
                  repos_url: "https://api.github.com/r",
                },
                parents: [{ sha: "1111" }],
                html_url:
                  "https://github.com/masumi-network/sokosumi/commit/1234",
              },
            ],
          },
        }),
      ),
    );
    await expect(
      runIntegrationTool(githubIntegration, "GITHUB_LIST_COMMITS", {}),
    ).resolves.toEqual({
      details: [
        {
          sha: "1234567890abcdef1234567890abcdef12345678",
          message: "fix(core): compact commits",
          author: "patricktobler",
          date: "2026-12-01T12:00:00Z",
          html_url: "https://github.com/masumi-network/sokosumi/commit/1234",
        },
      ],
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ successful: true, data: rawPr })),
    );
    await expect(
      runIntegrationTool(githubIntegration, "GITHUB_GET_A_PULL_REQUEST", {
        pull_number: 99,
      }),
    ).resolves.toEqual(rawPr);
  });

  it("records raw Composio payloads to fixtures while returning compacted GitHub data on both record and replay", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "github-compact-"));
    const prevMode = process.env.SOKO_BOT_INTEGRATION_FIXTURES;
    const prevDir = process.env.SOKO_BOT_INTEGRATION_FIXTURE_DIR;
    const rawPr = {
      number: 77,
      title: "Compact replay fixtures",
      state: "closed",
      draft: false,
      user: { login: "patricktobler", avatar_url: "https://example.com/a.png" },
      merged_at: "2026-12-01T15:00:00Z",
      html_url: "https://github.com/masumi-network/sokosumi/pull/77",
      base: { ref: "main", repo: { full_name: "masumi-network/sokosumi" } },
      head: {
        ref: "fix/replay",
        repo: { full_name: "masumi-network/sokosumi" },
      },
      _links: { self: { href: "https://api.github.com/pulls/77" } },
      body: "Body text",
    };

    try {
      process.env.SOKO_BOT_INTEGRATION_FIXTURES = "record";
      process.env.SOKO_BOT_INTEGRATION_FIXTURE_DIR = dir;
      const fetchMock = vi.fn(async () =>
        Response.json({
          successful: true,
          data: { total_count: 1, incomplete_results: false, items: [rawPr] },
        }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const queryArgs = {
        q: "repo:masumi-network/sokosumi merged:2026-12-01T00:00:00+01:00..2026-12-01T23:59:59+01:00",
      };
      const expectedCompacted = {
        total_count: 1,
        incomplete_results: false,
        items: [
          {
            number: 77,
            title: "Compact replay fixtures",
            state: "closed",
            draft: false,
            author: "patricktobler",
            merged_at: "2026-12-01T15:00:00Z",
            html_url: "https://github.com/masumi-network/sokosumi/pull/77",
            base: "main",
            head: "fix/replay",
            bodyPreview: "Body text",
          },
        ],
      };

      const recordedResult = await runIntegrationTool(
        githubIntegration,
        "GITHUB_FIND_PULL_REQUESTS",
        queryArgs,
      );
      expect(recordedResult).toEqual(expectedCompacted);

      const files = await fs.readdir(dir);
      expect(files).toHaveLength(1);
      const saved = JSON.parse(
        await fs.readFile(path.join(dir, files[0]), "utf8"),
      );
      expect(saved.args.q).toBe(
        "repo:masumi-network/sokosumi merged:2026-11-30T23:00:00Z..2026-12-01T22:59:59Z",
      );
      expect(saved.data.items[0]).toEqual(rawPr);

      process.env.SOKO_BOT_INTEGRATION_FIXTURES = "replay";
      fetchMock.mockClear();
      const replayedResult = await runIntegrationTool(
        githubIntegration,
        "GITHUB_FIND_PULL_REQUESTS",
        queryArgs,
      );
      expect(fetchMock).not.toHaveBeenCalled();
      expect(replayedResult).toEqual(expectedCompacted);
    } finally {
      if (prevMode === undefined) {
        delete process.env.SOKO_BOT_INTEGRATION_FIXTURES;
      } else {
        process.env.SOKO_BOT_INTEGRATION_FIXTURES = prevMode;
      }
      if (prevDir === undefined) {
        delete process.env.SOKO_BOT_INTEGRATION_FIXTURE_DIR;
      } else {
        process.env.SOKO_BOT_INTEGRATION_FIXTURE_DIR = prevDir;
      }
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
