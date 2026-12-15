import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import en from "@/messages/en.json";

vi.mock("server-only", () => ({}));

import { MemberRole } from "@sokosumi/core-client";
import { render } from "@testing-library/react";

const getSessionMock = vi.fn();
const getActiveOrganizationMock = vi.fn();
const getMyMemberInOrganizationMock = vi.fn();
const getMyCreditsMock = vi.fn();
const getMyOrganizationCreditsMock = vi.fn();
const getMyActiveSubscriptionMock = vi.fn();
const getSubscriptionCatalogMock = vi.fn();
const getCreditTopUpPriceCatalogMock = vi.fn();
const getMyStripeCustomerMock = vi.fn();
const getOrganizationStripeCustomerMock = vi.fn();
const getSeatSummaryMock = vi.fn();
const getWorkspaceAccessMock = vi.fn();
const personalPlanNoticeMock = vi.fn();
const balanceBillingPortalLinkMock = vi.fn();
const creditsSectionMock = vi.fn();
const billingTabsMock = vi.fn();
const organizationSubscriptionSectionMock = vi.fn();
const personalSubscriptionSectionMock = vi.fn();
const getOrganizationBillingPlanMock = vi.fn();
const getEnterpriseContractBillingSummaryMock = vi.fn();
const enterpriseContractSummaryMock = vi.fn();
const getFeaturedCoworkersMock = vi.fn();
const subscriptionSuccessModalMock = vi.fn();
const creditsCheckoutReturnMock = vi.fn();
const subscriptionCheckoutReturnMock = vi.fn();
const getMyMembersWithOrganizationsMock = vi.fn();
const autoContextSwitchMock = vi.fn();
const getRequestNetworkMock = vi.fn();
const setNetworkActionMock = vi.fn();

vi.mock("@/lib/network/request-network.server", () => ({
  getRequestNetwork: (...args: unknown[]) => getRequestNetworkMock(...args),
}));

vi.mock("@/lib/actions/network/set-network-action", () => ({
  setNetworkAction: (...args: unknown[]) => setNetworkActionMock(...args),
}));

vi.mock("@/app/components/auto-context-switch", () => ({
  AutoContextSwitch: (props: unknown) => {
    autoContextSwitchMock(props);
    return null;
  },
}));

vi.mock("@/components/default-loading", () => ({
  default: () => <div data-testid="default-loading" />,
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
}));

vi.mock("next-intl/server", () => ({
  getTranslations:
    async () => (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key,
}));

vi.mock("@/lib/auth/auth.server", () => ({
  getSession: (...args: unknown[]) => getSessionMock(...args),
}));

class MockCoreApiRequestError extends Error {
  status?: number;

  constructor(message: string, options?: { status?: number }) {
    super(message);
    this.name = "CoreApiRequestError";
    this.status = options?.status;
  }
}

vi.mock("@/lib/clients/core.client", () => ({
  CoreApiRequestError: MockCoreApiRequestError,
  coreClient: {
    getCreditTopUpPriceCatalog: (...args: unknown[]) =>
      getCreditTopUpPriceCatalogMock(...args),
    getMyActiveSubscription: (...args: unknown[]) =>
      getMyActiveSubscriptionMock(...args),
    getMyCredits: (...args: unknown[]) => getMyCreditsMock(...args),
    getMyOrganizationCredits: (...args: unknown[]) =>
      getMyOrganizationCreditsMock(...args),
    getMyStripeCustomer: (...args: unknown[]) =>
      getMyStripeCustomerMock(...args),
    getOrganizationBillingPlan: (...args: unknown[]) =>
      getOrganizationBillingPlanMock(...args),
    getOrganizationStripeCustomer: (...args: unknown[]) =>
      getOrganizationStripeCustomerMock(...args),
    getSubscriptionCatalog: (...args: unknown[]) =>
      getSubscriptionCatalogMock(...args),
  },
}));

vi.mock("@/lib/services/organization-seat.service", () => ({
  organizationSeatService: {
    getSeatSummary: (...args: unknown[]) => getSeatSummaryMock(...args),
    getSubscriptionSeats: async () => null,
  },
}));
vi.mock("@/lib/services/user.service", () => ({
  userService: {
    getActiveOrganization: (...args: unknown[]) =>
      getActiveOrganizationMock(...args),
    getMyMemberInOrganization: (...args: unknown[]) =>
      getMyMemberInOrganizationMock(...args),
    getMyMembersWithOrganizations: (...args: unknown[]) =>
      getMyMembersWithOrganizationsMock(...args),
    getWorkspaceAccess: (...args: unknown[]) => getWorkspaceAccessMock(...args),
  },
}));

vi.mock("@/lib/utils/credits", () => ({
  formatCreditsForDisplay: (credits: number) => String(credits),
}));

vi.mock("@/components/billing/enterprise-contract-summary", () => ({
  EnterpriseContractSummary: (props: { summary: unknown }) => {
    enterpriseContractSummaryMock(props);
    return <div data-testid="enterprise-contract-summary" />;
  },
}));

vi.mock("@/lib/services/enterprise-contract-summary.service", () => ({
  getEnterpriseContractBillingSummary: (...args: unknown[]) =>
    getEnterpriseContractBillingSummaryMock(...args),
}));

vi.mock("@/components/billing/get-featured-coworkers", () => ({
  getFeaturedCoworkers: (...args: unknown[]) =>
    getFeaturedCoworkersMock(...args),
}));

vi.mock("@/components/billing/balance-section", () => ({
  BalanceSection: (props: { billingPortal?: React.ReactNode }) => (
    <div data-testid="balance-section">{props.billingPortal}</div>
  ),
}));

vi.mock("@/components/billing/balance-billing-portal-link", () => ({
  BalanceBillingPortalLink: (props: unknown) => {
    balanceBillingPortalLinkMock(props);
    return <div data-testid="balance-billing-portal-link" />;
  },
}));

vi.mock("@/components/billing/billing-portal-error-toast", () => ({
  BillingPortalErrorToast: () => null,
}));

vi.mock("@/components/billing/billing-tabs", () => ({
  BillingTabs: (props: {
    couponContent: React.ReactNode;
    creditsContent?: React.ReactNode;
    showCreditsTab: boolean;
    subscriptionContent: React.ReactNode;
  }) => {
    billingTabsMock(props);
    return (
      <div data-testid="billing-tabs">
        {props.subscriptionContent}
        {props.creditsContent}
        {props.couponContent}
      </div>
    );
  },
}));

vi.mock("@/components/credits/coupon-form", () => ({
  __esModule: true,
  default: () => <div data-testid="coupon-section" />,
}));

vi.mock("@/components/credits/credits-form", () => ({
  __esModule: true,
  default: (props: unknown) => {
    creditsSectionMock(props);
    return <div data-testid="credits-section" />;
  },
}));

vi.mock("@/components/billing/organization-subscription-section", () => ({
  OrganizationSubscriptionSection: (props: unknown) => {
    organizationSubscriptionSectionMock(props);
    return <div data-testid="organization-subscription-section" />;
  },
}));

vi.mock("@/components/billing/personal-plan-notice", () => ({
  PersonalPlanNotice: (props: unknown) => {
    personalPlanNoticeMock(props);
    return <div data-testid="personal-plan-notice" />;
  },
}));

vi.mock("@/components/billing/personal-subscription-section", () => ({
  PersonalSubscriptionSection: (props: unknown) => {
    personalSubscriptionSectionMock(props);
    return <div data-testid="personal-subscription-section" />;
  },
}));

vi.mock("@/components/billing/subscription-success-modal", () => ({
  SubscriptionSuccessModal: (props: unknown) => {
    subscriptionSuccessModalMock(props);
    return null;
  },
}));

vi.mock("@/components/billing/subscription-checkout-return", () => ({
  SubscriptionCheckoutReturn: (props: unknown) => {
    subscriptionCheckoutReturnMock(props);
    return null;
  },
}));

vi.mock("@/components/billing/credits-checkout-return", () => ({
  CreditsCheckoutReturn: (props: unknown) => {
    creditsCheckoutReturnMock(props);
    return null;
  },
}));

function createSubscriptionCatalog() {
  return {
    free: { credits: 250, currency: "EUR", monthlyAmount: 0 },
    pro: { credits: 14_000, currency: "EUR", monthlyAmount: 20_000 },
    standard: { credits: 5_250, currency: "EUR", monthlyAmount: 7_500 },
    starter: { credits: 1_750, currency: "EUR", monthlyAmount: 2_500 },
  };
}

function createCreditTopUpPricing(
  overrides: { canPurchaseOnFreePlan?: boolean } = {},
) {
  return {
    data: {
      currency: "eur",
      tiers: [{ minCredits: 1, amountPerCredit: 120 }],
      referenceAmountPerCredit: 120,
      canPurchaseOnFreePlan: overrides.canPurchaseOnFreePlan ?? false,
    },
  };
}

function mockSelfServeOrganizationBillingPlan(
  plan: "free" | "pro" | "standard" | "starter",
  purchasedSeats: number,
): void {
  getOrganizationBillingPlanMock.mockResolvedValue({
    data: {
      mode: "self_serve",
      plan,
      isConsumable: false,
      purchasedSeats,
      cancelAtPeriodEnd: false,
      cancelAt: null,
      periodEnd: new Date("2026-03-01T00:00:00.000Z"),
    },
  });
}

function mockEnterpriseOrganizationBillingPlan(
  isConsumable: boolean,
  purchasedSeats: number,
): void {
  getOrganizationBillingPlanMock.mockResolvedValue({
    data: {
      mode: "enterprise_contract",
      plan: "enterprise",
      isConsumable,
      purchasedSeats,
      cancelAtPeriodEnd: false,
      cancelAt: null,
      periodEnd: null,
    },
  });
}

const coworkersPromise = Promise.resolve([]);

describe("BillingPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.cookie = "sokosumi_network=; path=/; max-age=0";
    document.documentElement.removeAttribute("data-preprod-reset-attempted");
    getRequestNetworkMock.mockResolvedValue({
      network: "mainnet",
      workspaceId: null,
      status: "mainnet",
    });
    setNetworkActionMock.mockResolvedValue(undefined);

    getWorkspaceAccessMock.mockResolvedValue({ hasPersonalWorkspace: true });

    getFeaturedCoworkersMock.mockReturnValue(coworkersPromise);
    getSessionMock.mockResolvedValue({
      user: {
        email: "member@nmkr.io",
        id: "user-1",
      },
    });
    getMyCreditsMock.mockResolvedValue({
      data: { spendable: 0 },
    });
    getMyOrganizationCreditsMock.mockResolvedValue({
      data: { spendable: 0 },
    });
    getMyActiveSubscriptionMock.mockResolvedValue({
      data: {
        subscription: {
          periodEnd: "2026-03-01T00:00:00.000Z",
          plan: "pro",
          seats: 2,
          status: "active",
        },
      },
    });
    getSubscriptionCatalogMock.mockResolvedValue({
      data: createSubscriptionCatalog(),
    });
    getCreditTopUpPriceCatalogMock.mockResolvedValue(
      createCreditTopUpPricing(),
    );
    getMyStripeCustomerMock.mockResolvedValue({
      data: { stripeCustomerId: "cus_user_1" },
    });
    getOrganizationStripeCustomerMock.mockResolvedValue({
      data: { stripeCustomerId: null },
    });
    getSeatSummaryMock.mockResolvedValue({
      assignedCount: 1,
      memberCount: 1,
      paidPlan: null,
      purchasedSeats: 1,
      unusedSeats: 0,
    });
  });

  it("switches to the organization a billing link names before showing its plans", async () => {
    getActiveOrganizationMock.mockResolvedValue({ id: "org-utxo" });
    getMyMembersWithOrganizationsMock.mockResolvedValue([
      { organizationId: "org-cuso", organization: { name: "plausible.io" } },
    ]);

    const { default: BillingPage } = await import("./page");
    const view = render(
      await BillingPage({
        searchParams: Promise.resolve({
          organizationId: "org-cuso",
          tab: "subscription",
        }),
      }),
    );

    expect(autoContextSwitchMock).toHaveBeenCalledWith({
      activeOrganizationId: "org-utxo",
      targetOrganizationId: "org-cuso",
      successMessage: 'switchedWorkspace:{"account":"plausible.io"}',
    });
    expect(view.getByTestId("default-loading")).toBeTruthy();
    expect(billingTabsMock).not.toHaveBeenCalled();
  });

  it("ignores a billing link to an organization the reader is not in", async () => {
    getActiveOrganizationMock.mockResolvedValue(null);
    getMyMembersWithOrganizationsMock.mockResolvedValue([]);

    const { default: BillingPage } = await import("./page");
    render(
      await BillingPage({
        searchParams: Promise.resolve({ organizationId: "org-other" }),
      }),
    );

    expect(autoContextSwitchMock).not.toHaveBeenCalled();
    expect(personalSubscriptionSectionMock).toHaveBeenCalled();
  });

  it("allows purchase on personal billing for free-plan users when canPurchaseOnFreePlan is true", async () => {
    getActiveOrganizationMock.mockResolvedValue(null);
    getCreditTopUpPriceCatalogMock.mockResolvedValue(
      createCreditTopUpPricing({ canPurchaseOnFreePlan: true }),
    );
    getMyActiveSubscriptionMock.mockResolvedValue({
      data: {
        subscription: {
          periodEnd: "2026-03-01T00:00:00.000Z",
          plan: "free",
          seats: 1,
          status: "active",
        },
      },
    });

    const { default: BillingPage } = await import("./page");

    render(
      await BillingPage({
        searchParams: Promise.resolve({
          tab: "credits",
        }),
      }),
    );

    expect(creditsSectionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        isPurchaseEnabled: true,
        organization: null,
        returnPath: "/billing?tab=credits",
      }),
    );
  });

  it("allows purchase on organization billing for free-plan users when canPurchaseOnFreePlan is true", async () => {
    getActiveOrganizationMock.mockResolvedValue({
      id: "org-1",
      name: "Org One",
      slug: "org-one",
    });
    getMyMemberInOrganizationMock.mockResolvedValue({
      role: MemberRole.OWNER,
    });
    getCreditTopUpPriceCatalogMock.mockResolvedValue(
      createCreditTopUpPricing({ canPurchaseOnFreePlan: true }),
    );
    mockSelfServeOrganizationBillingPlan("free", 2);

    const { default: BillingPage } = await import("./page");

    render(
      await BillingPage({
        searchParams: Promise.resolve({
          tab: "credits",
        }),
      }),
    );

    expect(creditsSectionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        isPurchaseEnabled: true,
        organization: expect.objectContaining({
          id: "org-1",
        }),
        returnPath: "/billing?tab=credits",
      }),
    );
  });

  it("disables purchase on personal billing when user is on free plan and canPurchaseOnFreePlan is false", async () => {
    getActiveOrganizationMock.mockResolvedValue(null);
    getCreditTopUpPriceCatalogMock.mockResolvedValue(
      createCreditTopUpPricing({ canPurchaseOnFreePlan: false }),
    );
    getMyActiveSubscriptionMock.mockResolvedValue({
      data: {
        subscription: {
          periodEnd: "2026-03-01T00:00:00.000Z",
          plan: "free",
          seats: 1,
          status: "active",
        },
      },
    });

    const { default: BillingPage } = await import("./page");

    render(
      await BillingPage({
        searchParams: Promise.resolve({
          tab: "credits",
        }),
      }),
    );

    expect(creditsSectionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        isPurchaseEnabled: false,
        organization: null,
        returnPath: "/billing?tab=credits",
      }),
    );
  });

  it("shows the personal credits tab even on the free plan", async () => {
    getActiveOrganizationMock.mockResolvedValue(null);
    getMyActiveSubscriptionMock.mockResolvedValue({
      data: {
        subscription: {
          periodEnd: "2026-03-01T00:00:00.000Z",
          plan: "free",
          seats: 1,
          status: "active",
        },
      },
    });

    const { default: BillingPage } = await import("./page");

    render(
      await BillingPage({
        searchParams: Promise.resolve({
          tab: "credits",
        }),
      }),
    );

    expect(billingTabsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        showCreditsTab: true,
      }),
    );
    expect(creditsSectionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        isPurchaseEnabled: false,
        organization: null,
        returnPath: "/billing?tab=credits",
      }),
    );
    expect(personalSubscriptionSectionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        returnPath: "/billing?tab=subscription",
        scheduledCancelDate: null,
        status: null,
      }),
    );
    expect(subscriptionSuccessModalMock).toHaveBeenCalledWith(
      expect.objectContaining({
        coworkersPromise,
        status: null,
      }),
    );
  });

  it("passes a flexible-mode cancel date to the personal subscription section", async () => {
    const cancelAt = new Date("2026-03-01T00:00:00.000Z");
    getActiveOrganizationMock.mockResolvedValue(null);
    getMyActiveSubscriptionMock.mockResolvedValue({
      data: {
        subscription: {
          cancelAt,
          cancelAtPeriodEnd: false,
          periodEnd: new Date("2026-03-01T00:00:00.000Z"),
          plan: "pro",
          seats: 1,
          status: "active",
        },
      },
    });

    const { default: BillingPage } = await import("./page");

    render(await BillingPage({ searchParams: Promise.resolve({}) }));

    expect(personalSubscriptionSectionMock).toHaveBeenCalledWith(
      expect.objectContaining({ scheduledCancelDate: cancelAt }),
    );
  });

  it("passes a flexible-mode cancel date to the organization subscription section", async () => {
    const cancelAt = new Date("2026-03-01T00:00:00.000Z");
    getActiveOrganizationMock.mockResolvedValue({
      id: "org-1",
      name: "Org One",
      slug: "org-one",
    });
    getMyMemberInOrganizationMock.mockResolvedValue({
      role: MemberRole.OWNER,
    });
    getOrganizationBillingPlanMock.mockResolvedValue({
      data: {
        mode: "self_serve",
        plan: "pro",
        isConsumable: false,
        purchasedSeats: 2,
        cancelAtPeriodEnd: false,
        cancelAt,
        periodEnd: new Date("2026-03-01T00:00:00.000Z"),
      },
    });
    getSeatSummaryMock.mockResolvedValue({
      assignedCount: 2,
      memberCount: 2,
      paidPlan: null,
      purchasedSeats: 2,
      unusedSeats: 0,
    });

    const { default: BillingPage } = await import("./page");

    render(await BillingPage({ searchParams: Promise.resolve({}) }));

    expect(organizationSubscriptionSectionMock).toHaveBeenCalledWith(
      expect.objectContaining({ scheduledCancelDate: cancelAt }),
    );
  });

  it("threads the status query param and featured-coworkers promise into the personal subscription success modal", async () => {
    getActiveOrganizationMock.mockResolvedValue(null);

    const { default: BillingPage } = await import("./page");

    render(
      await BillingPage({
        searchParams: Promise.resolve({
          status: "success",
          tab: "subscription",
        }),
      }),
    );

    expect(personalSubscriptionSectionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "success",
      }),
    );
    expect(subscriptionSuccessModalMock).toHaveBeenCalledWith(
      expect.objectContaining({
        coworkersPromise,
        headline: 'subscriptionTitle:{"plan":"Plans.pro.name"}',
        status: "success",
      }),
    );
  });

  it("threads the subscription checkout session id into SubscriptionCheckoutReturn", async () => {
    getActiveOrganizationMock.mockResolvedValue(null);

    const { default: BillingPage } = await import("./page");

    render(
      await BillingPage({
        searchParams: Promise.resolve({
          checkout_session_id: "cs_test_sub",
          status: "success",
          tab: "subscription",
        }),
      }),
    );

    expect(subscriptionCheckoutReturnMock).toHaveBeenCalledWith({
      sessionId: "cs_test_sub",
    });
    expect(creditsCheckoutReturnMock).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: undefined }),
    );
  });

  it("threads credits checkout markers and coworkers into CreditsCheckoutReturn outside tabs", async () => {
    getActiveOrganizationMock.mockResolvedValue(null);

    const { default: BillingPage } = await import("./page");

    render(
      await BillingPage({
        searchParams: Promise.resolve({
          cancel: "true",
          session_id: "cs_test_123",
          tab: "subscription",
        }),
      }),
    );

    expect(creditsCheckoutReturnMock).toHaveBeenCalledWith(
      expect.objectContaining({
        cancel: "true",
        coworkersPromise,
        sessionId: "cs_test_123",
      }),
    );
  });

  it("uses the local subscription row for organization seats and hides the billing portal without a Stripe customer", async () => {
    getActiveOrganizationMock.mockResolvedValue({
      id: "org-1",
      name: "Org One",
      slug: "org-one",
    });
    getMyMemberInOrganizationMock.mockResolvedValue({
      role: MemberRole.OWNER,
    });
    mockSelfServeOrganizationBillingPlan("free", 5);
    getSeatSummaryMock.mockResolvedValue({
      assignedCount: 2,
      memberCount: 2,
      paidPlan: null,
      purchasedSeats: 5,
      unusedSeats: 3,
    });

    const { default: BillingPage } = await import("./page");

    const view = render(
      await BillingPage({
        searchParams: Promise.resolve({
          tab: "subscription",
        }),
      }),
    );

    expect(organizationSubscriptionSectionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        assignedCount: 2,
        currentSeats: 5,
        isEnterpriseConsumable: false,
        isEnterpriseContract: false,
        memberCount: 2,
        scheduledCancelDate: null,
      }),
    );
    expect(subscriptionSuccessModalMock).toHaveBeenCalledWith(
      expect.objectContaining({
        coworkersPromise,
        headline: 'subscriptionTitle:{"plan":"Plans.free.name"}',
        status: null,
      }),
    );
    expect(balanceBillingPortalLinkMock).not.toHaveBeenCalled();
    expect(view.queryByTestId("balance-billing-portal-link")).toBeNull();
  });

  it("shows the personal plan and its cancel date in the organization view", async () => {
    const cancelAt = new Date("2026-03-01T00:00:00.000Z");
    getActiveOrganizationMock.mockResolvedValue({
      id: "org-1",
      name: "Org One",
      slug: "org-one",
    });
    getMyMemberInOrganizationMock.mockResolvedValue({
      role: MemberRole.OWNER,
    });
    mockSelfServeOrganizationBillingPlan("free", 1);
    getMyActiveSubscriptionMock.mockResolvedValue({
      data: {
        subscription: {
          cancelAt,
          cancelAtPeriodEnd: false,
          plan: "pro",
          status: "active",
        },
      },
    });

    const { default: BillingPage } = await import("./page");

    render(await BillingPage({ searchParams: Promise.resolve({}) }));

    expect(personalPlanNoticeMock).toHaveBeenCalledWith({
      canSwitchToPersonal: true,
      planName: "Plans.pro.name",
      scheduledCancelDate: cancelAt,
    });
  });

  it("shows the personal plan to an organization member without billing access", async () => {
    getActiveOrganizationMock.mockResolvedValue({
      id: "org-1",
      name: "Org One",
      slug: "org-one",
    });
    getMyMemberInOrganizationMock.mockResolvedValue({
      role: MemberRole.MEMBER,
    });
    getWorkspaceAccessMock.mockResolvedValue({ hasPersonalWorkspace: false });

    const { default: BillingPage } = await import("./page");

    render(await BillingPage({ searchParams: Promise.resolve({}) }));

    expect(personalPlanNoticeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        canSwitchToPersonal: false,
        planName: "Plans.pro.name",
        scheduledCancelDate: null,
      }),
    );
  });

  it("renders organization billing when the personal plan read fails", async () => {
    getActiveOrganizationMock.mockResolvedValue({
      id: "org-1",
      name: "Org One",
      slug: "org-one",
    });
    getMyMemberInOrganizationMock.mockResolvedValue({
      role: MemberRole.OWNER,
    });
    mockSelfServeOrganizationBillingPlan("free", 1);
    getMyActiveSubscriptionMock.mockRejectedValue(new Error("timeout"));

    const { default: BillingPage } = await import("./page");

    render(await BillingPage({ searchParams: Promise.resolve({}) }));

    expect(organizationSubscriptionSectionMock).toHaveBeenCalled();
    expect(personalPlanNoticeMock).not.toHaveBeenCalled();
  });

  it("hides the personal plan notice when the personal plan is free", async () => {
    getActiveOrganizationMock.mockResolvedValue({
      id: "org-1",
      name: "Org One",
      slug: "org-one",
    });
    getMyMemberInOrganizationMock.mockResolvedValue({
      role: MemberRole.OWNER,
    });
    mockSelfServeOrganizationBillingPlan("free", 1);
    getMyActiveSubscriptionMock.mockResolvedValue({
      data: { subscription: { plan: "free", status: "active" } },
    });

    const { default: BillingPage } = await import("./page");

    render(await BillingPage({ searchParams: Promise.resolve({}) }));

    expect(personalPlanNoticeMock).not.toHaveBeenCalled();
  });

  it("threads the status query param into the organization subscription success modal", async () => {
    getActiveOrganizationMock.mockResolvedValue({
      id: "org-1",
      name: "Org One",
      slug: "org-one",
    });
    getMyMemberInOrganizationMock.mockResolvedValue({
      role: MemberRole.OWNER,
    });
    mockSelfServeOrganizationBillingPlan("free", 5);

    const { default: BillingPage } = await import("./page");

    render(
      await BillingPage({
        searchParams: Promise.resolve({
          checkout_session_id: "cs_test_org",
          status: "success",
          tab: "subscription",
        }),
      }),
    );

    expect(subscriptionSuccessModalMock).toHaveBeenCalledWith(
      expect.objectContaining({
        coworkersPromise,
        headline: 'subscriptionTitle:{"plan":"Plans.free.name"}',
        status: "success",
      }),
    );
    expect(subscriptionCheckoutReturnMock).toHaveBeenCalledWith({
      sessionId: "cs_test_org",
    });
  });

  it("shows the billing portal for organization plans with a Stripe customer", async () => {
    getActiveOrganizationMock.mockResolvedValue({
      id: "org-1",
      name: "Org One",
      slug: "org-one",
    });
    getOrganizationStripeCustomerMock.mockResolvedValue({
      data: { stripeCustomerId: "cus_org_1" },
    });
    getMyMemberInOrganizationMock.mockResolvedValue({
      role: MemberRole.OWNER,
    });
    mockSelfServeOrganizationBillingPlan("pro", 10);

    const { default: BillingPage } = await import("./page");

    const view = render(
      await BillingPage({
        searchParams: Promise.resolve({
          tab: "subscription",
        }),
      }),
    );

    expect(balanceBillingPortalLinkMock).toHaveBeenCalled();
    expect(view.getByTestId("balance-billing-portal-link")).toBeTruthy();
  });

  it("renders without the billing portal when the org Stripe customer lookup 404s", async () => {
    getActiveOrganizationMock.mockResolvedValue({
      id: "org-1",
      name: "Org One",
      slug: "org-one",
    });
    getOrganizationStripeCustomerMock.mockRejectedValue(
      new MockCoreApiRequestError("Organization not found", { status: 404 }),
    );
    getMyMemberInOrganizationMock.mockResolvedValue({
      role: MemberRole.OWNER,
    });
    mockSelfServeOrganizationBillingPlan("pro", 10);

    const { default: BillingPage } = await import("./page");

    const view = render(
      await BillingPage({
        searchParams: Promise.resolve({
          tab: "subscription",
        }),
      }),
    );

    expect(balanceBillingPortalLinkMock).not.toHaveBeenCalled();
    expect(view.queryByTestId("balance-billing-portal-link")).toBeNull();
  });

  it("shows the enterprise contract summary for consumable enterprise org billing", async () => {
    getActiveOrganizationMock.mockResolvedValue({
      id: "org-enterprise",
      name: "Enterprise Org",
      slug: "enterprise-org",
    });
    getOrganizationStripeCustomerMock.mockResolvedValue({
      data: { stripeCustomerId: "cus_org_enterprise" },
    });
    getMyMemberInOrganizationMock.mockResolvedValue({
      role: MemberRole.OWNER,
    });
    mockEnterpriseOrganizationBillingPlan(true, 10);
    getEnterpriseContractBillingSummaryMock.mockResolvedValue({
      activatedAt: new Date("2026-01-15T00:00:00.000Z"),
      endsAt: new Date("2026-12-14T23:59:59.999Z"),
      currentPeriodEnd: new Date("2026-03-14T23:59:59.999Z"),
      isConsumable: true,
      monthlyCredits: 60_000,
      nextActivationAt: new Date("2026-03-15T00:00:00.000Z"),
      poolRemainingCredits: 25_000,
      purchasedSeats: 10,
    });

    const { default: BillingPage } = await import("./page");

    const view = render(
      await BillingPage({
        searchParams: Promise.resolve({
          tab: "subscription",
        }),
      }),
    );

    expect(getEnterpriseContractBillingSummaryMock).toHaveBeenCalledWith(
      "org-enterprise",
    );
    expect(enterpriseContractSummaryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        summary: expect.objectContaining({
          poolRemainingCredits: 25_000,
          purchasedSeats: 10,
        }),
      }),
    );
    expect(view.getByTestId("enterprise-contract-summary")).toBeTruthy();
    expect(view.queryByTestId("balance-section")).toBeNull();
    expect(balanceBillingPortalLinkMock).not.toHaveBeenCalled();
  });

  it("falls back to the balance section when the enterprise summary is unavailable", async () => {
    getActiveOrganizationMock.mockResolvedValue({
      id: "org-enterprise",
      name: "Enterprise Org",
      slug: "enterprise-org",
    });
    getOrganizationStripeCustomerMock.mockResolvedValue({
      data: { stripeCustomerId: "cus_org_enterprise" },
    });
    getMyMemberInOrganizationMock.mockResolvedValue({
      role: MemberRole.OWNER,
    });
    mockEnterpriseOrganizationBillingPlan(true, 10);
    // Core re-resolved the org to a non-enterprise plan (404 -> null) even
    // though the page locally believed it was on an enterprise contract.
    getEnterpriseContractBillingSummaryMock.mockResolvedValue(null);
    getMyOrganizationCreditsMock.mockResolvedValue({
      data: { spendable: 750 },
    });

    const { default: BillingPage } = await import("./page");

    const view = render(
      await BillingPage({
        searchParams: Promise.resolve({
          tab: "subscription",
        }),
      }),
    );

    expect(getEnterpriseContractBillingSummaryMock).toHaveBeenCalledWith(
      "org-enterprise",
    );
    expect(enterpriseContractSummaryMock).not.toHaveBeenCalled();
    expect(view.queryByTestId("enterprise-contract-summary")).toBeNull();
    expect(view.getByTestId("balance-section")).toBeTruthy();
    // The real org balance is loaded for the fallback (not a hardcoded zero).
    expect(getMyOrganizationCreditsMock).toHaveBeenCalledWith("org-enterprise");
  });

  it("shows the enterprise contract summary when contract details cannot be loaded", async () => {
    getActiveOrganizationMock.mockResolvedValue({
      id: "org-enterprise-missing-contract",
      name: "Enterprise Org Missing Contract",
      slug: "enterprise-org-missing-contract",
    });
    getOrganizationStripeCustomerMock.mockResolvedValue({
      data: { stripeCustomerId: "cus_org_enterprise_missing_contract" },
    });
    getMyMemberInOrganizationMock.mockResolvedValue({
      role: MemberRole.OWNER,
    });
    mockEnterpriseOrganizationBillingPlan(true, 10);
    getEnterpriseContractBillingSummaryMock.mockResolvedValue({
      activatedAt: new Date("2026-01-15T00:00:00.000Z"),
      endsAt: new Date("2026-12-14T23:59:59.999Z"),
      currentPeriodEnd: null,
      isConsumable: true,
      monthlyCredits: null,
      nextActivationAt: null,
      poolRemainingCredits: 4_500,
      purchasedSeats: 10,
    });

    const { default: BillingPage } = await import("./page");

    const view = render(
      await BillingPage({
        searchParams: Promise.resolve({
          tab: "subscription",
        }),
      }),
    );

    expect(enterpriseContractSummaryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        summary: expect.objectContaining({
          monthlyCredits: null,
          poolRemainingCredits: 4_500,
        }),
      }),
    );
    expect(view.getByTestId("enterprise-contract-summary")).toBeTruthy();
    expect(view.queryByTestId("balance-section")).toBeNull();
    expect(balanceBillingPortalLinkMock).not.toHaveBeenCalled();
  });

  it("shows the enterprise contract summary after the commercial term with contact us", async () => {
    getActiveOrganizationMock.mockResolvedValue({
      id: "org-enterprise-post-term",
      name: "Enterprise Org Post Term",
      slug: "enterprise-org-post-term",
    });
    getOrganizationStripeCustomerMock.mockResolvedValue({
      data: { stripeCustomerId: "cus_org_enterprise_post_term" },
    });
    getMyMemberInOrganizationMock.mockResolvedValue({
      role: MemberRole.OWNER,
    });
    mockEnterpriseOrganizationBillingPlan(false, 10);
    getEnterpriseContractBillingSummaryMock.mockResolvedValue({
      activatedAt: new Date("2026-01-15T00:00:00.000Z"),
      endsAt: new Date("2026-12-14T23:59:59.999Z"),
      currentPeriodEnd: new Date("2026-03-14T23:59:59.999Z"),
      isConsumable: false,
      monthlyCredits: 60_000,
      nextActivationAt: null,
      poolRemainingCredits: 1_000,
      purchasedSeats: 10,
    });

    const { default: BillingPage } = await import("./page");

    const view = render(
      await BillingPage({
        searchParams: Promise.resolve({
          tab: "subscription",
        }),
      }),
    );

    expect(getEnterpriseContractBillingSummaryMock).toHaveBeenCalledWith(
      "org-enterprise-post-term",
    );
    expect(enterpriseContractSummaryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        summary: expect.objectContaining({
          isConsumable: false,
          poolRemainingCredits: 1_000,
        }),
      }),
    );
    expect(view.getByTestId("enterprise-contract-summary")).toBeTruthy();
    expect(view.queryByTestId("balance-section")).toBeNull();
    expect(balanceBillingPortalLinkMock).not.toHaveBeenCalled();
    expect(view.queryByTestId("balance-billing-portal-link")).toBeNull();
  });

  it("renders the billing reset gate without billing content or reads on Preprod", async () => {
    getRequestNetworkMock.mockResolvedValue({
      network: "preprod",
      workspaceId: "ws-1",
      status: "preprod",
    });

    const { default: BillingPage } = await import("./page");
    const view = render(
      <NextIntlClientProvider
        locale="en"
        messages={en}
        formats={createFormats("h23")}
      >
        {
          await BillingPage({
            searchParams: Promise.resolve({ tab: "credits" }),
          })
        }
      </NextIntlClientProvider>,
    );

    expect(view.getByTestId("preprod-billing-fallback")).toBeInTheDocument();
    expect(view.queryByTestId("balance-section")).toBeNull();
    expect(view.queryByTestId("billing-tabs")).toBeNull();
    expect(getActiveOrganizationMock).not.toHaveBeenCalled();
    expect(getFeaturedCoworkersMock).not.toHaveBeenCalled();
    expect(getCreditTopUpPriceCatalogMock).not.toHaveBeenCalled();
    expect(getSubscriptionCatalogMock).not.toHaveBeenCalled();
    expect(getMyCreditsMock).not.toHaveBeenCalled();
  });

  it("renders MainnetOnlyNotice with Open Mainnet billing and no automatic reset on /billing?network=preprod when effective Network is Preprod", async () => {
    getRequestNetworkMock.mockResolvedValue({
      network: "preprod",
      workspaceId: "ws-1",
      status: "preprod",
    });
    document.cookie =
      "sokosumi_network=preprod%3A0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c01; path=/";

    const { default: BillingPage } = await import("./page");
    const view = render(
      <NextIntlClientProvider
        locale="en"
        messages={en}
        formats={createFormats("h23")}
      >
        {
          await BillingPage({
            searchParams: Promise.resolve({ network: "preprod" }),
          })
        }
      </NextIntlClientProvider>,
    );

    expect(view.getByRole("heading", { level: 1 })).toHaveTextContent(
      "billing",
    );
    expect(view.getByTestId("mainnet-only-notice")).toBeInTheDocument();
    expect(
      view.getByRole("button", { name: "Open Mainnet billing" }),
    ).toBeInTheDocument();
    expect(view.queryByTestId("preprod-billing-fallback")).toBeNull();
    expect(setNetworkActionMock).not.toHaveBeenCalled();
    expect(getActiveOrganizationMock).not.toHaveBeenCalled();
    expect(getFeaturedCoworkersMock).not.toHaveBeenCalled();
    expect(getCreditTopUpPriceCatalogMock).not.toHaveBeenCalled();
    expect(getSubscriptionCatalogMock).not.toHaveBeenCalled();
  });

  it("renders normal billing with the same Core calls on Mainnet regardless of network=preprod query or non-preprod status", async () => {
    getActiveOrganizationMock.mockResolvedValue(null);
    const recordCoreCalls = () =>
      [
        ["getCreditTopUpPriceCatalog", getCreditTopUpPriceCatalogMock],
        ["getMyCredits", getMyCreditsMock],
        ["getMyActiveSubscription", getMyActiveSubscriptionMock],
        ["getSubscriptionCatalog", getSubscriptionCatalogMock],
        ["getMyStripeCustomer", getMyStripeCustomerMock],
      ]
        .filter(
          ([, mock]) =>
            (mock as ReturnType<typeof vi.fn>).mock.calls.length > 0,
        )
        .map(([name]) => name);

    const { default: BillingPage } = await import("./page");

    const baselineView = render(
      <NextIntlClientProvider
        locale="en"
        messages={en}
        formats={createFormats("h23")}
      >
        {await BillingPage({ searchParams: Promise.resolve({}) })}
      </NextIntlClientProvider>,
    );
    const baselineCalls = recordCoreCalls();
    expect(baselineCalls.length).toBeGreaterThan(0);
    baselineView.unmount();

    for (const status of ["mainnet", "stale", "unavailable"] as const) {
      vi.clearAllMocks();
      getRequestNetworkMock.mockResolvedValue({
        network: "mainnet",
        workspaceId: null,
        status,
      });
      getActiveOrganizationMock.mockResolvedValue(null);

      const view = render(
        <NextIntlClientProvider
          locale="en"
          messages={en}
          formats={createFormats("h23")}
        >
          {
            await BillingPage({
              searchParams: Promise.resolve({ network: "preprod" }),
            })
          }
        </NextIntlClientProvider>,
      );
      expect(view.queryByTestId("mainnet-only-notice")).toBeNull();
      expect(view.queryByTestId("preprod-billing-fallback")).toBeNull();
      expect(view.getByTestId("balance-section")).toBeInTheDocument();
      expect(recordCoreCalls()).toEqual(baselineCalls);
      view.unmount();
    }
  });
});
