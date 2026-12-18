import { MemberRole } from "@sokosumi/core-client";
import {
  parseSelfServeSubscriptionPlanName,
  type SelfServeSubscriptionPlanName,
} from "@sokosumi/utils";
import { getTranslations } from "next-intl/server";
import { AutoContextSwitch } from "@/app/components/auto-context-switch";
import { WorkspacePageShell } from "@/app/components/workspace-page-shell";
import { BalanceBillingPortalLink } from "@/components/billing/balance-billing-portal-link";
import { BalanceSection } from "@/components/billing/balance-section";
import { BillingPortalErrorToast } from "@/components/billing/billing-portal-error-toast";
import { BillingTabs } from "@/components/billing/billing-tabs";
import { CreditsCheckoutReturn } from "@/components/billing/credits-checkout-return";
import { EnterpriseContractSummary } from "@/components/billing/enterprise-contract-summary";
import { getFeaturedCoworkers } from "@/components/billing/get-featured-coworkers";
import { OrganizationSubscriptionSection } from "@/components/billing/organization-subscription-section";
import { PersonalPlanNotice } from "@/components/billing/personal-plan-notice";
import { PersonalSubscriptionSection } from "@/components/billing/personal-subscription-section";
import { SubscriptionCheckoutReturn } from "@/components/billing/subscription-checkout-return";
import {
  getPlanTranslationKey,
  resolveScheduledCancelDate,
  type SubscriptionPlanView,
} from "@/components/billing/subscription-plan-utils";
import { SubscriptionSuccessModal } from "@/components/billing/subscription-success-modal";
import CouponForm from "@/components/credits/coupon-form";
import CreditsForm from "@/components/credits/credits-form";
import DefaultLoading from "@/components/default-loading";
import { MainnetOnlyNotice } from "@/components/network/mainnet-only-notice";
import { PreprodStatusGate } from "@/components/network/preprod-outage-banner.client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { getSession } from "@/lib/auth/auth.server";
import { CoreApiRequestError, coreClient } from "@/lib/clients/core.client";
import { PREPROD } from "@/lib/network/network-choice";
import { getRequestNetwork } from "@/lib/network/request-network.server";
import { getEnterpriseContractBillingSummary } from "@/lib/services/enterprise-contract-summary.service";
import { organizationSeatService } from "@/lib/services/organization-seat.service";
import { userService } from "@/lib/services/user.service";
import { cn } from "@/lib/utils";
import { formatCreditsForDisplay } from "@/lib/utils/credits";

const PLAN_ORDER = [
  "free",
  "starter",
  "standard",
  "pro",
] as const satisfies SelfServeSubscriptionPlanName[];

interface BillingPageProps {
  searchParams: Promise<{
    cancel?: string;
    checkout_session_id?: string;
    network?: string;
    /** Opens billing on this organization; CMO links here with Cuso's. */
    organizationId?: string;
    session_id?: string;
    status?: string;
    tab?: string;
  }>;
}

function parseStatus(status: string | undefined): "cancel" | "success" | null {
  if (status === "success" || status === "cancel") {
    return status;
  }
  return null;
}

type BillingTab = "subscription" | "credits" | "coupon";

function parseBillingTab(tab: string | undefined): BillingTab {
  if (tab === "credits" || tab === "coupon" || tab === "subscription") {
    return tab;
  }

  return "subscription";
}

export default async function BillingPage({ searchParams }: BillingPageProps) {
  const [query, requestNetwork] = await Promise.all([
    searchParams,
    getRequestNetwork(),
  ]);

  if (requestNetwork.status === PREPROD) {
    if (query.network === PREPROD) {
      const tTitle = await getTranslations("Components.UserAvatar");
      return (
        <WorkspacePageShell title={tTitle("billing")}>
          <MainnetOnlyNotice variant="billing" />
        </WorkspacePageShell>
      );
    }
    return <PreprodStatusGate status="billing" />;
  }

  const [
    t,
    tTitle,
    tSubscriptions,
    tPurchaseSuccess,
    session,
    activeOrganization,
  ] = await Promise.all([
    getTranslations("App.Billing"),
    getTranslations("Components.UserAvatar"),
    getTranslations("App.Subscriptions"),
    getTranslations("App.Billing.PurchaseSuccess"),
    getSession(),
    userService.getActiveOrganization(),
  ]);
  const activeTab = parseBillingTab(query.tab);
  const billingPortalReturnPath = `/billing?tab=${activeTab}`;
  const coworkersPromise = getFeaturedCoworkers();
  const subscriptionStatus = parseStatus(query.status);
  const subscriptionSuccessDescription = tPurchaseSuccess(
    "subscriptionDescription",
  );

  if (!session) {
    return null;
  }

  const target = query.organizationId;
  if (target && target !== activeOrganization?.id) {
    const members = await userService.getMyMembersWithOrganizations();
    const member = members.find((row) => row.organizationId === target);
    // Never show one organization's plans while the link meant another.
    if (member) {
      return (
        <>
          <AutoContextSwitch
            activeOrganizationId={activeOrganization?.id ?? null}
            targetOrganizationId={target}
            successMessage={t("switchedWorkspace", {
              account: member.organization.name,
            })}
          />
          <DefaultLoading />
        </>
      );
    }
  }

  const creditPricing = await coreClient
    .getCreditTopUpPriceCatalog()
    .then((response) => response.data);
  const canPurchaseOnFreePlan = creditPricing.canPurchaseOnFreePlan;

  if (activeOrganization) {
    const [member, subscriptionCatalog, personalSubscription, workspaceAccess] =
      await Promise.all([
        userService.getMyMemberInOrganization(activeOrganization.id),
        coreClient.getSubscriptionCatalog().then((response) => response.data),
        // The personal plan only feeds a notice, so a failed read hides the
        // notice instead of failing the organization billing page.
        coreClient
          .getMyActiveSubscription()
          .then((response) => response.data.subscription)
          .catch(() => null),
        userService.getWorkspaceAccess(),
      ]);
    const isOwnerOrAdmin =
      member?.role === MemberRole.OWNER || member?.role === MemberRole.ADMIN;
    const personalPlan = parseSelfServeSubscriptionPlanName(
      personalSubscription?.plan,
    );
    const personalPlanNotice =
      personalPlan && personalPlan !== "free" ? (
        <PersonalPlanNotice
          canSwitchToPersonal={workspaceAccess?.hasPersonalWorkspace ?? false}
          planName={tSubscriptions(
            `Plans.${getPlanTranslationKey(personalPlan)}.name`,
          )}
          scheduledCancelDate={resolveScheduledCancelDate(personalSubscription)}
        />
      ) : null;

    if (!isOwnerOrAdmin) {
      return (
        <div className="min-h-full w-full">
          <div className={cn(HOLDER_CLASS, "space-y-6 p-3")}>
            {personalPlanNotice}
            <Card>
              <CardHeader>
                <CardTitle>{t("orgAccessRestrictedTitle")}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                <p className="text-muted-foreground">
                  {t("orgAccessRestrictedDescription")}
                </p>
                <p className="text-muted-foreground text-sm">
                  {t("orgAccessRestrictedHint")}
                </p>
              </CardContent>
            </Card>
          </div>
        </div>
      );
    }

    const { data: billingPlan } = await coreClient.getOrganizationBillingPlan(
      activeOrganization.id,
    );
    const currentPlan = billingPlan.plan;
    const isEnterpriseContract = billingPlan.mode === "enterprise_contract";
    const isEnterpriseConsumable =
      isEnterpriseContract && billingPlan.isConsumable;
    const showOrganizationBillingPortal = !isEnterpriseConsumable;
    const canPurchaseCredits =
      isOwnerOrAdmin && (currentPlan !== "free" || canPurchaseOnFreePlan);

    const [
      enterpriseContractSummary,
      seatSummary,
      organizationCredits,
      organizationStripeCustomerId,
      subscriptionSeats,
    ] = await Promise.all([
      isEnterpriseContract
        ? getEnterpriseContractBillingSummary(activeOrganization.id)
        : Promise.resolve(null),
      organizationSeatService.getSeatSummary(activeOrganization.id),
      // Always load the org credit balance so the balance section shows the
      // real figure. It is unused when the enterprise summary renders, but is
      // the correct fallback when the enterprise summary is absent (core
      // reports no active contract, 404 -> null) despite the locally resolved
      // plan saying it was an enterprise contract.
      coreClient.getMyOrganizationCredits(activeOrganization.id),
      coreClient
        .getOrganizationStripeCustomer(activeOrganization.id)
        .then((response) => response.data.stripeCustomerId)
        .catch((error: unknown) => {
          // The old code read stripeCustomerId off the locally loaded
          // organization and had no failure mode here; don't let a stale
          // membership (403) or missing organization (404) take down the
          // whole billing page — just hide the billing portal.
          if (
            error instanceof CoreApiRequestError &&
            (error.status === 403 || error.status === 404)
          ) {
            return null;
          }
          throw error;
        }),
      !isEnterpriseContract && currentPlan !== "free"
        ? organizationSeatService.getSubscriptionSeats(activeOrganization.id)
        : Promise.resolve(null),
    ]);
    // `getSeatSummary` resolves null when core reports a stale membership
    // (403/404); fall back to zero counts so the page still renders, matching
    // the onboarding loader's behavior.
    const seatCounts = seatSummary ?? {
      assignedCount: 0,
      memberCount: 0,
      purchasedSeats: 0,
      unusedSeats: 0,
    };
    const currentSeats = seatCounts.purchasedSeats;
    const displayCredits = formatCreditsForDisplay(
      organizationCredits.data.spendable,
    );
    const organizationBillingPortal =
      organizationStripeCustomerId && showOrganizationBillingPortal ? (
        <BalanceBillingPortalLink
          description={t("billingPortalDescription")}
          label={t("manageYourBilling")}
          organizationId={activeOrganization.id}
          returnPath={billingPortalReturnPath}
        />
      ) : null;

    const orgPlans: SubscriptionPlanView[] = PLAN_ORDER.map((planName) => {
      const plan = subscriptionCatalog[planName];
      return {
        credits: plan.credits,
        currency: plan.currency,
        isCurrent: !isEnterpriseConsumable && currentPlan === planName,
        monthlyAmount: plan.monthlyAmount,
        name: planName,
      };
    });

    return (
      <div className="min-h-full w-full">
        <h1 className="sr-only">{tTitle("billing")}</h1>
        <BillingPortalErrorToast
          generalMessage={t("Errors.general")}
          unauthorizedMessage={t("Errors.unauthorized")}
        />
        <div className={cn(HOLDER_CLASS, "space-y-6 p-3")}>
          {personalPlanNotice}
          {enterpriseContractSummary ? (
            <EnterpriseContractSummary summary={enterpriseContractSummary} />
          ) : (
            <BalanceSection
              title={t("balanceTitle")}
              description={t("balanceDescriptionOrganization", {
                assigned: seatCounts.assignedCount,
                members: seatCounts.memberCount,
                organization: activeOrganization.name,
                purchased: seatCounts.purchasedSeats,
                unused: seatCounts.unusedSeats,
              })}
              creditsLabel={t("balanceCreditsLabel", {
                credits: displayCredits,
              })}
              stripeCustomerId={organizationStripeCustomerId}
              stripeCustomerLabel={t("stripeCustomerIdLabel")}
              billingPortal={organizationBillingPortal}
            />
          )}

          <BillingTabs
            tabLabels={{
              coupon: t("tabs.coupon"),
              credits: t("tabs.credits"),
              subscription: t("tabs.subscription"),
            }}
            showCreditsTab
            subscriptionContent={
              <OrganizationSubscriptionSection
                assignedCount={seatCounts.assignedCount}
                currentSeats={currentSeats}
                isEnterpriseConsumable={isEnterpriseConsumable}
                isEnterpriseContract={isEnterpriseContract}
                memberCount={seatCounts.memberCount}
                organizationId={activeOrganization.id}
                plans={orgPlans}
                returnPath="/billing?tab=subscription"
                scheduledCancelDate={resolveScheduledCancelDate(billingPlan)}
                scheduledReduction={
                  subscriptionSeats?.scheduledReduction ?? null
                }
              />
            }
            creditsContent={
              <CreditsForm
                isPurchaseEnabled={canPurchaseCredits}
                organization={activeOrganization}
                pricing={creditPricing}
                returnPath="/billing?tab=credits"
              />
            }
            couponContent={
              <CouponForm
                organization={activeOrganization}
                returnPath="/billing?tab=coupon"
              />
            }
          />
        </div>

        <CreditsCheckoutReturn
          cancel={query.cancel}
          coworkersPromise={coworkersPromise}
          sessionId={query.session_id}
        />
        <SubscriptionSuccessModal
          coworkersPromise={coworkersPromise}
          description={subscriptionSuccessDescription}
          headline={tPurchaseSuccess("subscriptionTitle", {
            plan: tSubscriptions(
              `Plans.${getPlanTranslationKey(currentPlan)}.name`,
            ),
          })}
          status={subscriptionStatus}
        />
        <SubscriptionCheckoutReturn sessionId={query.checkout_session_id} />
      </div>
    );
  }

  const [
    personalCredits,
    personalSubscription,
    subscriptionCatalog,
    stripeCustomer,
  ] = await Promise.all([
    coreClient.getMyCredits(),
    coreClient.getMyActiveSubscription(),
    coreClient.getSubscriptionCatalog().then((response) => response.data),
    coreClient.getMyStripeCustomer(),
  ]);
  const latestPersonalSubscription = personalSubscription.data.subscription;
  const stripeCustomerId = stripeCustomer.data.stripeCustomerId;
  const currentPlan =
    parseSelfServeSubscriptionPlanName(latestPersonalSubscription?.plan) ??
    "free";
  const displayCredits = formatCreditsForDisplay(
    personalCredits.data.spendable,
  );
  const personalPlans: SubscriptionPlanView[] = PLAN_ORDER.map((planName) => {
    const plan = subscriptionCatalog[planName];
    return {
      credits: plan.credits,
      currency: plan.currency,
      isCurrent: currentPlan === planName,
      monthlyAmount: plan.monthlyAmount,
      name: planName,
    };
  });

  const canPurchaseCredits = currentPlan !== "free" || canPurchaseOnFreePlan;

  return (
    <div className="min-h-full w-full">
      <h1 className="sr-only">{tTitle("billing")}</h1>
      <BillingPortalErrorToast
        generalMessage={t("Errors.general")}
        unauthorizedMessage={t("Errors.unauthorized")}
      />
      <div className={cn(HOLDER_CLASS, "space-y-6 p-3")}>
        <BalanceSection
          title={t("balanceTitle")}
          description={t("balanceDescriptionPersonal")}
          creditsLabel={t("balanceCreditsLabel", {
            credits: displayCredits,
          })}
          stripeCustomerId={stripeCustomerId}
          stripeCustomerLabel={t("stripeCustomerIdLabel")}
          billingPortal={
            stripeCustomerId ? (
              <BalanceBillingPortalLink
                description={t("billingPortalDescription")}
                label={t("manageYourBilling")}
                returnPath={billingPortalReturnPath}
              />
            ) : null
          }
        />

        <BillingTabs
          tabLabels={{
            coupon: t("tabs.coupon"),
            credits: t("tabs.credits"),
            subscription: t("tabs.subscription"),
          }}
          showCreditsTab
          subscriptionContent={
            <PersonalSubscriptionSection
              plans={personalPlans}
              returnPath="/billing?tab=subscription"
              scheduledCancelDate={resolveScheduledCancelDate(
                latestPersonalSubscription,
              )}
              status={subscriptionStatus}
            />
          }
          creditsContent={
            <CreditsForm
              isPurchaseEnabled={canPurchaseCredits}
              organization={null}
              pricing={creditPricing}
              returnPath="/billing?tab=credits"
            />
          }
          couponContent={
            <CouponForm organization={null} returnPath="/billing?tab=coupon" />
          }
        />
      </div>

      <CreditsCheckoutReturn
        cancel={query.cancel}
        coworkersPromise={coworkersPromise}
        sessionId={query.session_id}
      />
      <SubscriptionSuccessModal
        coworkersPromise={coworkersPromise}
        description={subscriptionSuccessDescription}
        headline={tPurchaseSuccess("subscriptionTitle", {
          plan: tSubscriptions(
            `Plans.${getPlanTranslationKey(currentPlan)}.name`,
          ),
        })}
        status={subscriptionStatus}
      />
      <SubscriptionCheckoutReturn sessionId={query.checkout_session_id} />
    </div>
  );
}
