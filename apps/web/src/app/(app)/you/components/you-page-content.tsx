import { hasAdminRole, isOmiBetaUserEmail } from "@sokosumi/utils";
import { getTranslations } from "next-intl/server";
import {
  getCachedMyCredits,
  getPrivateCachedChatListChrome,
} from "@/app/components/private-sidebar-cache";
import { mapAccountCreditsChrome } from "@/app/components/sidebar";
import { getDeveloperVendorAdminAccess } from "@/app/developer/get-developer-vendor-admin-access";
import { getEnvPublicConfig } from "@/config/env.public";
import { getSession } from "@/lib/auth/auth.server";
import { viewerIsOrganizationOwnerOrAdmin } from "@/lib/helpers/organization-member";
import { PREPROD } from "@/lib/network/network-choice";
import { getRequestNetwork } from "@/lib/network/request-network.server";
import { isNewsletterEnabled } from "@/lib/newsletter-access.server";
import { mailboxService } from "@/lib/services/mailbox.service";
import { resolvePlanName } from "@/lib/utils/plan-label";

import { YouPageClient } from "./you-page.client";

export async function YouPageContent() {
  const session = await getSession();
  if (!session) {
    return null;
  }

  const activeOrganizationId = session.session.activeOrganizationId ?? null;
  const lowCreditsThreshold =
    getEnvPublicConfig().NEXT_PUBLIC_CREDITS_BUY_BUTTON_THRESHOLD;
  const isPreprod = (await getRequestNetwork()).network === PREPROD;

  const [
    tPlan,
    { showVendors: showDeveloperVendors },
    creditsResult,
    { members },
    newsletterEnabled,
    mailboxes,
  ] = await Promise.all([
    getTranslations("App.Header.Plan"),
    getDeveloperVendorAdminAccess(),
    isPreprod ? Promise.resolve(null) : getCachedMyCredits(),
    getPrivateCachedChatListChrome({
      userId: session.user.id,
      activeOrganizationId,
    }),
    isNewsletterEnabled(),
    mailboxService.navigation(),
  ]);

  const credits = mapAccountCreditsChrome(creditsResult);
  const planName = await resolvePlanName(credits.planForLabel);
  const adminMenuEnabled = hasAdminRole(
    (session.user as typeof session.user & { role?: string | null }).role,
  );

  return (
    <YouPageClient
      sessionUser={session.user}
      planName={planName}
      totalCredits={credits.totalCredits}
      extraCredits={credits.extraCredits}
      creditUsage={credits.creditUsage}
      subscriptionPeriodEndMs={credits.subscriptionPeriodEndMs}
      currentTimestampMs={credits.currentTimestampMs}
      lowCreditsThreshold={lowCreditsThreshold}
      buyCreditsLabel={tPlan("getMoreCredits")}
      buyCreditsPath={credits.buyCreditsPath}
      adminSettingsChrome={{
        adminMenuEnabled,
        members,
        activeOrganizationId,
        showDeveloperVendors,
      }}
      newsletterEnabled={newsletterEnabled}
      companyManage={viewerIsOrganizationOwnerOrAdmin(
        activeOrganizationId,
        members,
      )}
      mailboxes={mailboxes}
      omiBetaEnabled={isOmiBetaUserEmail(session.user.email)}
    />
  );
}
