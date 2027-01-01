import { expectConsole } from "@sokosumi/utils/test-console";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

export {};

const getMyMemberInOrganizationMock = vi.fn();
const createCreditCheckoutSessionMock = vi.fn();
const getCouponDetailsMock = vi.fn();
const claimCouponMock = vi.fn();

vi.mock("@/middleware/auth-middleware", () => ({
  withSession:
    (handler: (params: unknown) => Promise<unknown>) =>
    async (params: unknown) =>
      await handler(params),
}));

vi.mock("@/lib/services/user.service", () => ({
  userService: {
    getMyMemberInOrganization: (...args: unknown[]) =>
      getMyMemberInOrganizationMock(...args),
  },
}));

vi.mock("@/lib/clients/core.client", () => ({
  CoreApiRequestError: class extends Error {
    constructor(
      message: string,
      readonly options: { status: number },
    ) {
      super(message);
    }
    get status() {
      return this.options.status;
    }
  },
  coreClient: {
    createCreditCheckoutSession: (...args: unknown[]) =>
      createCreditCheckoutSessionMock(...args),
    getCouponDetails: (...args: unknown[]) => getCouponDetailsMock(...args),
    claimCoupon: (...args: unknown[]) => claimCouponMock(...args),
  },
}));

const invalidatePrivateSidebarChromeMock = vi.fn();

vi.mock("@/app/components/private-sidebar-cache", () => ({
  invalidatePrivateSidebarChrome: (...args: unknown[]) =>
    invalidatePrivateSidebarChromeMock(...args),
}));

describe("credits actions", () => {
  const session = {
    user: {
      email: "member@example.com",
      id: "user-1",
    },
    session: {
      activeOrganizationId: null,
    },
  } as never;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("creates checkout via Core in purchaseCredits", async () => {
    createCreditCheckoutSessionMock.mockResolvedValue({
      data: { url: "https://checkout.stripe.com/session/tiered" },
    });

    const { purchaseCredits } = await import("./action");

    const result = await purchaseCredits({
      session,
      organizationId: null,
      credits: 10_100,
    });

    expect(createCreditCheckoutSessionMock).toHaveBeenCalledWith({
      organizationId: null,
      credits: 10_100,
      returnPath: undefined,
    });
    expect(result).toEqual({
      ok: true,
      value: { url: "https://checkout.stripe.com/session/tiered" },
    });
  });

  it("passes returnPath to the checkout session when provided", async () => {
    createCreditCheckoutSessionMock.mockResolvedValue({
      data: { url: "https://checkout.stripe.com/session/tiered" },
    });

    const { purchaseCredits } = await import("./action");

    const result = await purchaseCredits({
      session,
      organizationId: null,
      credits: 250_000,
      returnPath: "/billing?tab=credits",
    });

    expect(createCreditCheckoutSessionMock).toHaveBeenCalledWith({
      organizationId: null,
      credits: 250_000,
      returnPath: "/billing?tab=credits",
    });
    expect(result).toEqual({
      ok: true,
      value: { url: "https://checkout.stripe.com/session/tiered" },
    });
  });

  it("claims coupon and creates checkout via Core", async () => {
    getCouponDetailsMock.mockResolvedValue({
      data: {
        id: "coupon_1",
        credits: 250_000,
        percentOff: 100,
        ttlDays: "90",
      },
    });
    claimCouponMock.mockResolvedValue({
      data: {
        promotionCodeId: "promo_1",
        active: true,
      },
    });
    createCreditCheckoutSessionMock.mockResolvedValue({
      data: { url: "https://checkout.stripe.com/session/coupon" },
    });

    const { claimFreeCreditsWithCoupon } = await import("./action");

    const result = await claimFreeCreditsWithCoupon({
      session,
      organizationId: null,
      couponId: "coupon_1",
    });

    expect(getCouponDetailsMock).toHaveBeenCalledWith("coupon_1");
    expect(claimCouponMock).toHaveBeenCalledWith("coupon_1", {
      organizationId: null,
    });
    expect(createCreditCheckoutSessionMock).toHaveBeenCalledWith({
      organizationId: null,
      credits: 250_000,
      promotionCodeId: "promo_1",
      returnPath: "/billing?tab=coupon",
    });
    expect(result).toEqual({
      ok: true,
      value: { url: "https://checkout.stripe.com/session/coupon" },
    });
  });

  it("returns INVALID_CREDITS when credits are not a positive integer", async () => {
    const { CreditsErrorCode } = await import(
      "@/lib/actions/errors/error-codes/credits"
    );
    const { purchaseCredits } = await import("./action");

    const result = await purchaseCredits({
      session,
      organizationId: null,
      credits: 1.5,
    });

    expect(result).toEqual({
      ok: false,
      error: {
        message: "Invalid credits",
        code: CreditsErrorCode.INVALID_CREDITS,
      },
    });
    expect(createCreditCheckoutSessionMock).not.toHaveBeenCalled();
  });

  it("returns UNAUTHORIZED for organization purchase when user is not a member", async () => {
    const { CommonErrorCode } = await import(
      "@/lib/actions/errors/error-codes/common"
    );
    const { purchaseCredits } = await import("./action");
    getMyMemberInOrganizationMock.mockResolvedValue(null);

    const result = await purchaseCredits({
      session,
      organizationId: "org-1",
      credits: 100,
    });

    expect(result).toEqual({
      ok: false,
      error: {
        message: "Unauthorized",
        code: CommonErrorCode.UNAUTHORIZED,
      },
    });
    expect(createCreditCheckoutSessionMock).not.toHaveBeenCalled();
  });

  it.each([
    ["a purchase", 403, "UNAUTHORIZED"],
    ["a purchase", 500, "INTERNAL_SERVER_ERROR"],
    ["a coupon claim", 403, "UNAUTHORIZED"],
    ["a coupon claim", 500, "INTERNAL_SERVER_ERROR"],
  ])(
    "answers %s that Core refuses with %i as %s",
    async (what, status, code) => {
      expectConsole(
        "error",
        what === "a purchase"
          ? "Failed to purchase credits"
          : "Failed to get free credits with coupon",
      );
      const { CoreApiRequestError } = await import("@/lib/clients/core.client");
      const { claimFreeCreditsWithCoupon, purchaseCredits } = await import(
        "./action"
      );
      const refusal = new CoreApiRequestError("Refused", { status });
      getMyMemberInOrganizationMock.mockResolvedValue({ role: "member" });
      getCouponDetailsMock.mockResolvedValue({ data: { credits: 100 } });
      claimCouponMock.mockRejectedValue(refusal);
      createCreditCheckoutSessionMock.mockRejectedValue(refusal);

      const result =
        what === "a purchase"
          ? await purchaseCredits({
              session,
              organizationId: "org-1",
              credits: 100,
            })
          : await claimFreeCreditsWithCoupon({
              session,
              organizationId: "org-1",
              couponId: "coupon_1",
            });

      expect(result).toEqual({ ok: false, error: { code } });
    },
  );
});
