import { createMiddleware } from "hono/factory";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type {
  AuthenticationContext,
  UserAuthenticationContext,
} from "@/middleware/auth";
import { requireAdminAuthContext } from "@/middleware/auth";

import mountDeleteAdminCmoWaitlistEntry from "./[id]/delete";
import mountUpdateAdminCmoWaitlistEntry from "./[id]/patch";
import mountListAdminCmoWaitlist from "./get";
import mountCreateAdminCmoWaitlistEntry from "./post";

const TABLE_ID = "01a111e2-9c09-7180-9552-44161a45e89d";
const ROW_1_ID = "11111111-1111-4111-8111-111111111111";
const ROW_2_ID = "22222222-2222-4222-8222-222222222222";
const ROW_3_ID = "33333333-3333-4333-8333-333333333333";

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
  rowFindFirstMock,
  rowCreateMock,
  rowUpdateMock,
  authContextState,
} = vi.hoisted(() => ({
  authContextState: { current: null as AuthenticationContext | null },
  tableFindUniqueMock: vi.fn(),
  rowFindManyMock: vi.fn(),
  rowFindFirstMock: vi.fn(),
  rowCreateMock: vi.fn(),
  rowUpdateMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => {
  const db = {
    $transaction: vi.fn(async (run: (tx: unknown) => unknown) => run(db)),
    dataTable: {
      findUnique: tableFindUniqueMock,
      update: vi.fn(),
    },
    tableColumn: {
      create: vi.fn(),
      findMany: vi.fn(),
    },
    tableRow: {
      findMany: rowFindManyMock,
      findFirst: rowFindFirstMock,
      create: rowCreateMock,
      update: rowUpdateMock,
    },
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

function createAdminContext(role: "admin" | "user" = "admin") {
  return {
    actor: "user",
    userId: "admin-1",
    organizationId: null,
    role,
  } satisfies UserAuthenticationContext;
}

function buildApp() {
  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  app.use(
    "*",
    createMiddleware(async (c, next) => {
      requireAdminAuthContext(c.var.authContext);
      await next();
    }),
  );
  mountListAdminCmoWaitlist(app);
  mountCreateAdminCmoWaitlistEntry(app);
  mountUpdateAdminCmoWaitlistEntry(app);
  mountDeleteAdminCmoWaitlistEntry(app);
  return app;
}

describe("admin cmo-waitlist routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authContextState.current = createAdminContext("admin");
    tableFindUniqueMock.mockResolvedValue({
      id: TABLE_ID,
      archivedAt: null,
      columns: FULL_COLUMNS,
    });
  });

  it("rejects non-admin users with 403", async () => {
    authContextState.current = createAdminContext("user");
    const app = buildApp();
    const res = await app.request("/");
    expect(res.status).toBe(403);
  });

  it("lists waitlist entries ranked by card, X share, referral, and manual boosts", async () => {
    rowFindManyMock.mockResolvedValue([
      {
        id: ROW_1_ID,
        values: {
          c_email: "first@acme.com",
          c_status: "waitlist",
          c_ref: "ref11111",
        },
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      },
      {
        id: ROW_2_ID,
        values: {
          c_email: "second@acme.com",
          c_name: "Maya",
          c_status: "waitlist",
          c_ref: "ref22222",
          c_refby: "ref11111",
          c_card: "idea",
          c_x: true,
        },
        createdAt: new Date("2026-01-02T00:00:00Z"),
        updatedAt: new Date("2026-01-02T00:00:00Z"),
      },
      {
        id: ROW_3_ID,
        values: {
          c_email: "vip@acme.com",
          c_name: "Alex",
          c_status: "vip_invited",
          c_vip: "vip_abc123",
          c_invby: "Patrick Tobler",
        },
        createdAt: new Date("2026-01-03T00:00:00Z"),
        updatedAt: new Date("2026-01-03T00:00:00Z"),
      },
    ]);

    const app = buildApp();
    const res = await app.request("/");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        summary: {
          total: number;
          waitlistCount: number;
          vipInvitedCount: number;
          totalReferrals: number;
          cardsDrawnCount: number;
          xSharedCount: number;
        };
        entries: Array<{
          email: string;
          position: number | null;
          referralCount: number;
          totalBoost: number;
          vipInviteUrl: string | null;
        }>;
      };
    };

    expect(body.data.summary).toMatchObject({
      total: 3,
      waitlistCount: 2,
      vipInvitedCount: 1,
      totalReferrals: 1,
      cardsDrawnCount: 1,
      xSharedCount: 1,
    });
    // Maya (second@acme.com) has +20 (idea) + 50 (X) = +70 boost, so she ranks #1 ahead of first@acme.com (+25 referral).
    expect(body.data.entries[0]?.email).toBe("second@acme.com");
    expect(body.data.entries[0]?.position).toBe(1);
    expect(body.data.entries[0]?.totalBoost).toBe(70);
    expect(body.data.entries[1]?.email).toBe("first@acme.com");
    expect(body.data.entries[1]?.position).toBe(2);
    expect(body.data.entries[1]?.referralCount).toBe(1);
    expect(body.data.entries[2]?.vipInviteUrl).toBe(
      "https://www.cmo.xyz/invite/?token=vip_abc123",
    );
  });

  it("creates a VIP skip-the-waitlist invite with generated token and rejects duplicate emails with 409", async () => {
    rowFindManyMock.mockResolvedValueOnce([]);
    rowCreateMock.mockImplementationOnce(
      async ({ data }: { data: { values: Record<string, unknown> } }) => ({
        id: ROW_3_ID,
        values: data.values,
        createdAt: new Date("2026-02-01T00:00:00Z"),
        updatedAt: new Date("2026-02-01T00:00:00Z"),
      }),
    );

    const app = buildApp();
    const res = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "alex@founder.io",
        name: "Alex",
        website: "founder.io",
        status: "vip_invited",
        invitedBy: "Patrick Tobler",
        inviterRole: "Co-founder, CMO.XYZ",
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        email: string;
        status: string;
        vipToken: string | null;
        vipInviteUrl: string | null;
      };
    };
    expect(body.data.email).toBe("alex@founder.io");
    expect(body.data.status).toBe("vip_invited");
    expect(body.data.vipToken).toMatch(/^vip_[a-f0-9]+$/);
    expect(body.data.vipInviteUrl).toContain("/invite/?token=vip_");

    // Duplicate email returns 409
    rowFindManyMock.mockResolvedValueOnce([
      {
        id: ROW_3_ID,
        values: { c_email: "alex@founder.io", c_status: "vip_invited" },
        createdAt: new Date("2026-02-01T00:00:00Z"),
        updatedAt: new Date("2026-02-01T00:00:00Z"),
      },
    ]);
    const dupRes = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "ALEX@FOUNDER.IO", status: "waitlist" }),
    });
    expect(dupRes.status).toBe(409);
  });

  it("promotes a waitlist entry to VIP and archives an entry", async () => {
    const existing: {
      id: string;
      values: Record<string, unknown>;
      createdAt: Date;
      updatedAt: Date;
    } = {
      id: ROW_1_ID,
      values: { c_email: "founder@acme.com", c_status: "waitlist" },
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    };
    rowFindFirstMock.mockResolvedValue(existing);
    rowUpdateMock.mockImplementationOnce(
      async ({ data }: { data: { values: Record<string, unknown> } }) => {
        existing.values = data.values;
        return existing;
      },
    );
    rowFindManyMock.mockImplementation(async () => [existing]);

    const app = buildApp();
    const patchRes = await app.request(`/${ROW_1_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: "vip_invited",
        name: "Sam",
        invitedBy: "Patrick Tobler",
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      data: { status: string; vipToken: string | null; name: string | null };
    };
    expect(patched.data.status).toBe("vip_invited");
    expect(patched.data.name).toBe("Sam");
    expect(patched.data.vipToken).toMatch(/^vip_/);

    rowUpdateMock.mockResolvedValueOnce({ id: ROW_1_ID });
    const delRes = await app.request(`/${ROW_1_ID}`, { method: "DELETE" });
    expect(delRes.status).toBe(204);
  });
});
