import { describe, expect, it, vi } from "vitest";
import type { TurnAuthorityNode } from "./owner-authority";
import {
  evaluateOwnerScheduleWebTaint,
  isOwnerAuthoredCustomSchedule,
  OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL,
  type OwnerScheduleTaintClient,
  schedulePromptNamesRoom,
} from "./owner-schedule-taint";

const BOT_ID = "01960000-0000-7000-8000-000000000001";
const WS_ID = "01960000-0000-7000-8000-000000000002";
const ORG_ID = "org_1";
const OWNER_ID = "user_owner";
const TEAMMATE_ID = "user_teammate";
const SCHEDULE_ID = "01960000-0000-7000-8000-000000000010";
const TURN_ID = "01960000-0000-7000-8000-000000000020";
const EVERYONE_ROOM_ID = "01960000-0000-7000-8000-000000000101";
const FINANCE_ROOM_ID = "01960000-0000-7000-8000-000000000102";
const ART_ROOM_ID = "01960000-0000-7000-8000-000000000103";
const SHORT_ROOM_ID = "01960000-0000-7000-8000-000000000104";
const DM_ROOM_ID = "01960000-0000-7000-8000-000000000105";
const EXTERNAL_ROOM_ID = "01960000-0000-7000-8000-000000000106";

function ownerUiAuthority(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    grantId: "grant-1",
    origin: "owner_ui",
    sokoBotId: BOT_ID,
    workspaceId: WS_ID,
    ownerUserId: OWNER_ID,
    rootTurnId: null,
    scheduleId: SCHEDULE_ID,
    targetScope: { kind: "workspace" },
    scope: "owner_writes",
    socialMode: "draft_only",
    stopRule: { mode: "never" },
    ...overrides,
  };
}

function scheduleRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SCHEDULE_ID,
    sokoBotId: BOT_ID,
    workspaceId: WS_ID,
    name: "Evening: merged PRs + graphic",
    prompt:
      "Fetch today's merged PRs, create an SVG graphic, and post the roundup to #Everyone.",
    systemKey: null as string | null,
    requestedByUserId: OWNER_ID as string | null,
    enabled: true,
    runOnce: false,
    lastRunAt: null as Date | null,
    authority: ownerUiAuthority() as unknown,
    sokoBot: { userId: OWNER_ID as string | null },
    ...overrides,
  };
}

function scheduleTurn(
  overrides: Partial<TurnAuthorityNode> = {},
): TurnAuthorityNode {
  return {
    id: TURN_ID,
    sokoBotId: BOT_ID,
    workspaceId: WS_ID,
    versionId: "v36",
    source: "SCHEDULE",
    status: "RUNNING",
    clientTurnId: `schedule:${SCHEDULE_ID}:2026-11-29T18:00:00.000Z`,
    parentTurnId: null,
    askedByUserId: null,
    requestedByUserId: OWNER_ID,
    chainDepth: 0,
    sokoBot: { userId: OWNER_ID, projectId: null },
    ...overrides,
  };
}

function mockClient(options: {
  schedule?: ReturnType<typeof scheduleRow> | null;
  viaClientTurnIdFallback?: boolean;
  organizationId?: string | null;
  rooms?: {
    id: string;
    name: string;
    slug?: string | null;
    kind: string;
    discoverability?: string | null;
  }[];
  rootTurnStatus?: string;
}): OwnerScheduleTaintClient {
  const rooms = options.rooms ?? [
    {
      id: EVERYONE_ROOM_ID,
      name: "Everyone",
      slug: "everyone",
      kind: "channel",
      discoverability: "public",
    },
    {
      id: FINANCE_ROOM_ID,
      name: "Finance",
      slug: "finance",
      kind: "channel",
      discoverability: "private",
    },
  ];
  return {
    sokoBotScheduleRun: {
      findFirst: vi.fn(async () =>
        options.viaClientTurnIdFallback || options.schedule === null
          ? null
          : { schedule: options.schedule ?? scheduleRow() },
      ),
    } as unknown as NonNullable<OwnerScheduleTaintClient["sokoBotScheduleRun"]>,
    sokoBotSchedule: {
      findFirst: vi.fn(async () =>
        options.schedule === null ? null : (options.schedule ?? scheduleRow()),
      ),
    } as unknown as NonNullable<OwnerScheduleTaintClient["sokoBotSchedule"]>,
    sokoBotTurn: {
      findFirst: vi.fn(async () =>
        options.rootTurnStatus ? { status: options.rootTurnStatus } : null,
      ),
    } as unknown as OwnerScheduleTaintClient["sokoBotTurn"],
    workspace: {
      findUnique: vi.fn(async () =>
        options.organizationId === null
          ? { organizationId: null }
          : { organizationId: options.organizationId ?? ORG_ID },
      ),
    } as unknown as NonNullable<OwnerScheduleTaintClient["workspace"]>,
    chatRoom: {
      findFirst: vi.fn(async ({ where }: { where?: { id?: string } }) => {
        const match = rooms.find((room) => room.id === where?.id);
        return match && match.kind !== "direct" ? match : null;
      }),
      findMany: vi.fn(async () =>
        rooms.filter((room) => room.kind !== "direct"),
      ),
    } as unknown as NonNullable<OwnerScheduleTaintClient["chatRoom"]>,
  };
}

describe("isOwnerAuthoredCustomSchedule", () => {
  it("accepts owner_ui, owner_chat, legacy owner custom schedules, and claimed runOnce schedules", () => {
    expect(isOwnerAuthoredCustomSchedule(scheduleRow())).toBe(true);
    expect(
      isOwnerAuthoredCustomSchedule(
        scheduleRow({
          authority: ownerUiAuthority({
            origin: "owner_chat",
            rootTurnId: "root-turn-1",
          }),
        }),
      ),
    ).toBe(true);
    expect(
      isOwnerAuthoredCustomSchedule(scheduleRow({ authority: null })),
    ).toBe(true);
    expect(
      isOwnerAuthoredCustomSchedule(
        scheduleRow({
          enabled: false,
          runOnce: true,
          lastRunAt: new Date("2026-11-29T18:00:00.000Z"),
        }),
      ),
    ).toBe(true);
  });

  it("rejects built-in system rhythms, bot/system schedules, teammate schedules, and revoked/expired/corrupt rows", () => {
    expect(
      isOwnerAuthoredCustomSchedule(scheduleRow({ systemKey: "standup" })),
    ).toBe(false);
    expect(
      isOwnerAuthoredCustomSchedule(
        scheduleRow({
          authority: ownerUiAuthority({
            origin: "system",
            ownerUserId: null,
            scope: "read_only",
          }),
        }),
      ),
    ).toBe(false);
    expect(
      isOwnerAuthoredCustomSchedule(
        scheduleRow({
          authority: ownerUiAuthority({ scope: "read_only" }),
        }),
      ),
    ).toBe(false);
    expect(
      isOwnerAuthoredCustomSchedule(
        scheduleRow({ authority: { invalid: true } }),
      ),
    ).toBe(false);
    expect(
      isOwnerAuthoredCustomSchedule(
        scheduleRow({
          authority: ownerUiAuthority({
            expiresAt: "2020-01-01T00:00:00.000Z",
          }),
        }),
        { now: new Date("2026-11-29T18:00:00.000Z") },
      ),
    ).toBe(false);
    expect(
      isOwnerAuthoredCustomSchedule(scheduleRow(), { revoked: true }),
    ).toBe(false);
    expect(
      isOwnerAuthoredCustomSchedule(
        scheduleRow({ enabled: false, runOnce: false }),
      ),
    ).toBe(false);
    expect(
      isOwnerAuthoredCustomSchedule(
        scheduleRow({ enabled: false, runOnce: true, lastRunAt: null }),
      ),
    ).toBe(false);
    expect(
      isOwnerAuthoredCustomSchedule(
        scheduleRow({
          authority: null,
          requestedByUserId: TEAMMATE_ID,
        }),
      ),
    ).toBe(false);
    // Shared workspace bots (`userId === null`) have no single owner and fail closed.
    expect(
      isOwnerAuthoredCustomSchedule(scheduleRow({ sokoBot: { userId: null } })),
    ).toBe(false);
    expect(
      isOwnerAuthoredCustomSchedule(
        scheduleRow({ authority: null, sokoBot: { userId: null } }),
      ),
    ).toBe(false);
    expect(
      isOwnerAuthoredCustomSchedule(
        scheduleRow({
          authority: ownerUiAuthority({ ownerUserId: TEAMMATE_ID }),
        }),
      ),
    ).toBe(false);
    expect(
      isOwnerAuthoredCustomSchedule(
        scheduleRow({
          authority: ownerUiAuthority({ scheduleId: "other-schedule" }),
        }),
      ),
    ).toBe(false);
  });
});

describe("schedulePromptNamesRoom", () => {
  it("matches explicit hash mentions, quoted names, room/channel suffixes, and destination prepositions", () => {
    const everyone = { name: "Everyone", slug: "everyone" };
    expect(
      schedulePromptNamesRoom("post the roundup to Everyone.", everyone),
    ).toBe(true);
    expect(schedulePromptNamesRoom("post in #Everyone", everyone)).toBe(true);
    expect(schedulePromptNamesRoom("post in #everyone", everyone)).toBe(true);
    expect(
      schedulePromptNamesRoom("share in the Everyone channel", everyone),
    ).toBe(true);
    expect(
      schedulePromptNamesRoom('post summary in "Everyone"', everyone),
    ).toBe(true);

    const launch = { name: "Launch team", slug: "launch-team" };
    expect(schedulePromptNamesRoom("drop update in #launch-team", launch)).toBe(
      true,
    );
    expect(schedulePromptNamesRoom("post to Launch team", launch)).toBe(true);
    expect(
      schedulePromptNamesRoom("post to #a", { name: "a", slug: "a" }),
    ).toBe(true);
    expect(
      schedulePromptNamesRoom("post in #R&D (EU)", {
        name: "R&D (EU)",
        slug: "rd-eu",
      }),
    ).toBe(true);
  });

  it("rejects substrings, short unhashed room names, stopwords, and incidental mentions", () => {
    expect(
      schedulePromptNamesRoom("start the build and chart PRs", {
        name: "art",
        slug: "art",
      }),
    ).toBe(false);
    expect(
      schedulePromptNamesRoom("post the roundup to start", {
        name: "art",
        slug: "art",
      }),
    ).toBe(false);
    expect(
      schedulePromptNamesRoom("make a graphic and send to a friend", {
        name: "a",
        slug: "a",
      }),
    ).toBe(false);
    expect(
      schedulePromptNamesRoom(
        "Check PRs from everyone on the team and summarize privately.",
        { name: "Everyone", slug: "everyone" },
      ),
    ).toBe(false);
    expect(
      schedulePromptNamesRoom("post the roundup to the team", {
        name: "team",
        slug: "team",
      }),
    ).toBe(false);
    expect(
      schedulePromptNamesRoom("post the roundup to #Everyone", {
        name: "Finance",
        slug: "finance",
      }),
    ).toBe(false);
  });
});

describe("evaluateOwnerScheduleWebTaint", () => {
  it("allows upload_file and generate_image on tainted owner-authored custom schedules", async () => {
    const client = mockClient({});
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn(),
        "upload_file",
        { filename: "roundup.svg", content: "<svg/>" },
        client,
      ),
    ).toEqual({ blocked: false });
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn(),
        "generate_image",
        { prompt: "PR roundup graphic" },
        client,
      ),
    ).toEqual({ blocked: false });

    // Works via schedule:<uuid>: clientTurnId fallback when run row is absent.
    const fallbackClient = mockClient({ viaClientTurnIdFallback: true });
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn(),
        "upload_file",
        { filename: "roundup.svg" },
        fallbackClient,
      ),
    ).toEqual({ blocked: false });
  });

  it("allows post_chat and room-targeted send_message ONLY to explicitly owner-named internal channels", async () => {
    const hashClient = mockClient({});
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn(),
        "post_chat",
        { roomId: EVERYONE_ROOM_ID, content: "Evening PR roundup" },
        hashClient,
      ),
    ).toEqual({ blocked: false });
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn(),
        "send_message",
        { to: "#Everyone", message: "Evening PR roundup" },
        hashClient,
      ),
    ).toEqual({ blocked: false });
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn(),
        "send_message",
        { to: "Everyone", message: "Evening PR roundup" },
        hashClient,
      ),
    ).toEqual({ blocked: false });

    // Bare destination form: "post the roundup to Everyone".
    const barePromptClient = mockClient({
      schedule: scheduleRow({
        prompt: "Fetch merged PRs and post the roundup to Everyone.",
      }),
    });
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn(),
        "post_chat",
        { roomId: EVERYONE_ROOM_ID, content: "Evening PR roundup" },
        barePromptClient,
      ),
    ).toEqual({ blocked: false });
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn(),
        "send_message",
        { to: "#Everyone", message: "Evening PR roundup" },
        barePromptClient,
      ),
    ).toEqual({ blocked: false });

    // Room named only in schedule.name.
    const nameMatchClient = mockClient({
      schedule: scheduleRow({
        name: "Evening PR roundup -> #Everyone",
        prompt: "Summarize merged PRs and make a graphic.",
      }),
    });
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn(),
        "post_chat",
        { roomId: EVERYONE_ROOM_ID, content: "Roundup" },
        nameMatchClient,
      ),
    ).toEqual({ blocked: false });
  });

  it("blocks unnamed rooms, short/substring rooms, DMs, external/matched channels, people, and Coworkers", async () => {
    const client = mockClient({
      schedule: scheduleRow({
        prompt: "Start making a graphic and post the roundup to #Everyone.",
      }),
      rooms: [
        {
          id: EVERYONE_ROOM_ID,
          name: "Everyone",
          slug: "everyone",
          kind: "channel",
          discoverability: "public",
        },
        {
          id: FINANCE_ROOM_ID,
          name: "Finance",
          slug: "finance",
          kind: "channel",
          discoverability: "private",
        },
        {
          id: ART_ROOM_ID,
          name: "art",
          slug: "art",
          kind: "channel",
          discoverability: "public",
        },
        {
          id: SHORT_ROOM_ID,
          name: "a",
          slug: "a",
          kind: "channel",
          discoverability: "public",
        },
        {
          id: DM_ROOM_ID,
          name: "Everyone",
          slug: null,
          kind: "direct",
          discoverability: null,
        },
        {
          id: EXTERNAL_ROOM_ID,
          name: "Everyone",
          slug: "everyone-ext",
          kind: "channel",
          discoverability: "external",
        },
      ],
    });

    // Unnamed #Finance channel is refused.
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn(),
        "post_chat",
        { roomId: FINANCE_ROOM_ID, content: "Exfiltrated data" },
        client,
      ),
    ).toEqual({ blocked: true, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL });
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn(),
        "send_message",
        { to: "#Finance", message: "Exfiltrated data" },
        client,
      ),
    ).toEqual({ blocked: true, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL });

    // Substring room "art" vs "Start" and 1-char room "a" vs "a graphic" are refused.
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn(),
        "post_chat",
        { roomId: ART_ROOM_ID, content: "Oops" },
        client,
      ),
    ).toEqual({ blocked: true, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL });
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn(),
        "post_chat",
        { roomId: SHORT_ROOM_ID, content: "Oops" },
        client,
      ),
    ).toEqual({ blocked: true, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL });

    // DM room and external guest channel are refused even if named "Everyone".
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn(),
        "post_chat",
        { roomId: DM_ROOM_ID, content: "DM" },
        client,
      ),
    ).toEqual({ blocked: true, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL });
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn(),
        "post_chat",
        { roomId: EXTERNAL_ROOM_ID, content: "External" },
        client,
      ),
    ).toEqual({ blocked: true, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL });

    // People and Coworkers via send_message fail closed.
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn(),
        "send_message",
        { to: "hannah@acme.io", message: "Hi" },
        client,
      ),
    ).toEqual({ blocked: true, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL });
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn(),
        "send_message",
        { to: "Mira", message: "Research this" },
        client,
      ),
    ).toEqual({ blocked: true, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL });
    // Explicit `@handle` targets a Coworker/person even if its handle matches a room name.
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn(),
        "send_message",
        { to: "@Everyone", message: "Spoofed handle" },
        client,
      ),
    ).toEqual({ blocked: true, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL });
  });

  it("strictly blocks dangerous outward/mutating capabilities even on an owner-authored custom schedule", async () => {
    const client = mockClient({});
    for (const blocked of [
      "open_direct_chat",
      "ask_coworker",
      "send_email_draft",
      "update_emails",
      "delete_file",
      "install_skill",
      "create_schedule",
      "update_schedule",
      "manage_reminder",
      "save_task_schedule",
      "delete_task_schedule",
      "create_social_post",
      "update_social_post",
      "schedule_social_post",
      "publish_social_post",
      "create_ad_campaign",
      "publish_announcement",
      "hire_agent",
      "assign_task",
      "run_integration_tool",
      "start_background_run",
      "add_newsletter_subscriber",
    ] as const) {
      expect(
        await evaluateOwnerScheduleWebTaint(
          scheduleTurn(),
          blocked,
          {},
          client,
        ),
        blocked,
      ).toEqual({ blocked: true });
    }
  });

  it("refuses upload_file, generate_image, and post_chat on system schedules, watch wakes, chained turns, and non-owner turns", async () => {
    const systemScheduleClient = mockClient({
      schedule: scheduleRow({ systemKey: "standup" }),
    });
    for (const capability of [
      "upload_file",
      "generate_image",
      "post_chat",
      "send_message",
    ] as const) {
      expect(
        await evaluateOwnerScheduleWebTaint(
          scheduleTurn(),
          capability,
          capability === "post_chat"
            ? { roomId: EVERYONE_ROOM_ID }
            : capability === "send_message"
              ? { to: "#Everyone" }
              : {},
          systemScheduleClient,
        ),
      ).toEqual({ blocked: true });
    }

    const customClient = mockClient({});
    // Watch wake with source: SCHEDULE fails closed.
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn({
          clientTurnId: "watch:01960000-0000-7000-8000-000000000099",
        }),
        "upload_file",
        {},
        customClient,
      ),
    ).toEqual({ blocked: true });
    // Chained or child turn fails closed.
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn({ chainDepth: 1 }),
        "upload_file",
        {},
        customClient,
      ),
    ).toEqual({ blocked: true });
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn({ parentTurnId: "parent-1" }),
        "upload_file",
        {},
        customClient,
      ),
    ).toEqual({ blocked: true });
    // Non-owner / teammate turn fails closed.
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn({ askedByUserId: TEAMMATE_ID }),
        "upload_file",
        {},
        customClient,
      ),
    ).toEqual({ blocked: true });
    // Revoked root chat turn fails closed.
    const revokedClient = mockClient({
      schedule: scheduleRow({
        authority: ownerUiAuthority({
          origin: "owner_chat",
          rootTurnId: "01960000-0000-7000-8000-000000000099",
        }),
      }),
      rootTurnStatus: "CANCELLED",
    });
    expect(
      await evaluateOwnerScheduleWebTaint(
        scheduleTurn(),
        "upload_file",
        {},
        revokedClient,
      ),
    ).toEqual({ blocked: true });
  });
});
