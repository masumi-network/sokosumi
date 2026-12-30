import { beforeEach, describe, expect, it, vi } from "vitest";
import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mountClaimCoupon from "./post";

const { claimCoupon, memberFindUnique } = vi.hoisted(() => ({
  claimCoupon: vi.fn(),
  memberFindUnique: vi.fn(),
}));

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});
vi.mock("@/services/stripe-billing.service", () => ({
  CouponNotFoundError: class extends Error {},
  CouponTypeError: class extends Error {},
  stripeBillingService: { claimCoupon },
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    organization: { findUnique: vi.fn(async () => ({ id: "org-1" })) },
    member: { findUnique: memberFindUnique },
  },
}));

function claim(organizationId?: string) {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId: "user-1",
      organizationId: null,
      role: "user",
      authenticationMethod: "session",
    });
    return await next();
  });
  mountClaimCoupon(app);
  app.onError(errorHandler);
  return app.request("/coupon_1/claim", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ organizationId }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  claimCoupon.mockResolvedValue({
    active: true,
    promotionCodeId: "promo_1",
  });
});

describe("POST /v1/coupons/{couponId}/claim", () => {
  it.each([
    ["owner", 201],
    ["admin", 201],
    ["member", 403],
  ])("for an organization answers its %s %i", async (role, status) => {
    memberFindUnique.mockResolvedValue({ role });

    const response = await claim("org-1");

    expect(response.status).toBe(status);
    expect(claimCoupon).toHaveBeenCalledTimes(status === 201 ? 1 : 0);
    if (status === 403) {
      expect((await response.json()).kind).toBe("organization_role_forbidden");
    }
  });

  it("lets anyone claim for their personal workspace", async () => {
    expect((await claim()).status).toBe(201);
    expect(memberFindUnique).not.toHaveBeenCalled();
  });
});
