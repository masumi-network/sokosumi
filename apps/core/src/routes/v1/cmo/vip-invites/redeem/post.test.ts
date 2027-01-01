import { beforeEach, describe, expect, it, vi } from "vitest";
import { hasCmoVipTableAccess } from "@/helpers/cmo-waitlist";
import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type {
  AuthenticationContext,
  UserAuthenticationContext,
} from "@/middleware/auth";
import mountRedeemCmoVipInvite from "./post";

const TABLE_ID = "01a111e2-9c09-7180-9552-44161a45e89d";
const ROW_ID = "44444444-4444-4444-8444-444444444444";

const FULL_COLUMNS = [
  { id: "c_email", name: "Email", position: 0 },
  { id: "c_url", name: "URL", position: 1 },
  { id: "c_name", name: "Name", position: 2 },
  { id: "c_status", name: "Status", position: 3 },
  { id: "c_ref", name: "Referral Code", position: 4 },
  { id: "c_refby", name: "Referred By", position: 5 },
  { id: "c_card", name: "Cuso Card", position: 6 },
  { id: "c_x", name: "Shared on X", position: 7 },
  { id: "c_bonus", name: "Bonus Spots", position: 8 },
  { id: "c_vip", name: "VIP Token", position: 9 },
  { id: "c_invby", name: "Invited By", position: 10 },
  { id: "c_invrole", name: "Inviter Role", position: 11 },
  { id: "c_invav", name: "Inviter Avatar", position: 12 },
  { id: "c_vipnote", name: "VIP Note", position: 13 },
  { id: "c_claimed", name: "Claimed User ID", position: 14 },
  { id: "c_referrer", name: "Referrer User ID", position: 15 },
  { id: "c_rewarded", name: "Referral Rewarded Order ID", position: 16 },
];

const {
  tableFindUniqueMock,
  rowFindManyMock,
  rowFindUniqueMock,
  rowUpdateMock,
  userFindUniqueMock,
  authContextState,
} = vi.hoisted(() => ({
  authContextState: { current: null as AuthenticationContext | null },
  tableFindUniqueMock: vi.fn(),
  rowFindManyMock: vi.fn(),
  rowFindUniqueMock: vi.fn(),
  rowUpdateMock: vi.fn(),
  userFindUniqueMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => {
  const db = {
    // The claim's row lock; cmo-vip-invite.postgres.test.ts proves it.
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (run: (tx: unknown) => unknown) => run(db)),
    dataTable: { findUnique: tableFindUniqueMock, update: vi.fn() },
    tableColumn: { create: vi.fn(), findMany: vi.fn() },
    tableRow: {
      findMany: rowFindManyMock,
      findUnique: rowFindUniqueMock,
      update: rowUpdateMock,
    },
    user: { findUnique: userFindUniqueMock },
  };
  return { default: db };
});

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  return {
    ...actual,
    authMiddleware: async (
      c: { set: (key: string, value: unknown) => void },
      next: () => Promise<unknown>,
    ) => {
      if (!authContextState.current) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
        });
      }
      c.set("authContext", authContextState.current);
      await next();
    },
  };
});

function setUser(userId: string) {
  authContextState.current = {
    actor: "user",
    userId,
    organizationId: null,
    role: "user",
  } satisfies UserAuthenticationContext;
}

describe("POST /v1/cmo/vip-invites/redeem", () => {
  const storedRow: {
    id: string;
    values: Record<string, unknown>;
    createdAt: Date;
    updatedAt: Date;
  } = {
    id: ROW_ID,
    values: {},
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    storedRow.values = {
      c_name: "Alex",
      c_status: "vip_invited",
      c_vip: "vip_universal_1",
      c_invby: "Patrick Tobler",
    };
    tableFindUniqueMock.mockResolvedValue({
      id: TABLE_ID,
      archivedAt: null,
      columns: FULL_COLUMNS,
    });
    rowFindManyMock.mockImplementation(async () => [storedRow]);
    rowFindUniqueMock.mockImplementation(async () => storedRow);
    rowUpdateMock.mockImplementation(
      async ({ data }: { data: { values: Record<string, unknown> } }) => {
        storedRow.values = data.values;
        return storedRow;
      },
    );
    userFindUniqueMock.mockResolvedValue({
      email: "alex-personal@gmail.com",
      emailVerified: true,
    });
  });

  it("claims an unclaimed VIP link for any email/account, unlocks VIP access, stays idempotent, and blocks reuse by another user", async () => {
    const app = new OpenAPIHonoWithAuth();
    app.onError(errorHandler);
    mountRedeemCmoVipInvite(app);

    setUser("user-alex");
    const first = await app.request("/vip-invites/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "vip_universal_1" }),
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      data: { redeemed: true, alreadyClaimed: false },
    });
    expect(storedRow.values.c_claimed).toBe("user-alex");
    expect(storedRow.values.c_status).toBe("registered");
    expect(storedRow.values.c_email).toBe("alex-personal@gmail.com");

    // Unlocked immediately for user-alex even if email didn't match pre-invite
    await expect(hasCmoVipTableAccess("user-alex")).resolves.toBe(true);

    // Same user redeeming again is idempotent
    const second = await app.request("/vip-invites/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "vip_universal_1" }),
    });
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({
      data: { redeemed: true, alreadyClaimed: true },
    });

    // Another user cannot reuse the same single-use VIP link
    setUser("user-stranger");
    const third = await app.request("/vip-invites/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "vip_universal_1" }),
    });
    expect(third.status).toBe(409);
  });
});
