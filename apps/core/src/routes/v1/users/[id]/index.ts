import { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  applyUserRouteMiddleware,
  type UserRouteVariables,
} from "../user-route-context.js";
import mountPostUserBadgeCampaignSeen from "./badge-campaigns/[campaignId]/seen/post.js";
import mountGetUserBadgeCampaigns from "./badge-campaigns/get.js";
import mountGetUserBillingDetails from "./billing-details/get.js";
import mountApproveUserCoworkerAccess from "./coworker-access/[accessId]/approve/post.js";
import mountDenyUserCoworkerAccess from "./coworker-access/[accessId]/deny/post.js";
import mountRevokeUserCoworkerAccess from "./coworker-access/[accessId]/revoke/post.js";
import mountGetUserCoworkerAccess from "./coworker-access/get.js";
import mountGetUserCredits from "./credits/get.js";
import mountGetUserDeletion from "./deletion/get.js";
import mountPutUserDesignMd from "./design-md/put.js";
import mountGetUserFiles from "./files/get.js";
import mountPostUserFiles from "./files/post.js";
import mountGetUserById from "./get.js";
import mountGetUserMembers from "./members/get.js";
import mountPostUserNoticeAcknowledge from "./notices/[noticeId]/acknowledge/post.js";
import mountGetUserPendingNotices from "./notices/pending/get.js";
import mountDeleteUserOauthConsent from "./oauth-consents/[consentId]/delete.js";
import mountGetUserOrganizationCredits from "./organizations/[organizationId]/credits/get.js";
import mountGetUserOrganizationMember from "./organizations/[organizationId]/member/get.js";
import mountGetUserOrganizations from "./organizations/get.js";
import mountPatchUser from "./patch.js";
import mountGetUserPendingOrganizationInvitations from "./pending-organization-invitations/get.js";
import mountGetUserPreferences from "./preferences/get.js";
import mountPatchUserPreferences from "./preferences/patch.js";
import mountDeleteUserSession from "./sessions/[sessionId]/delete.js";
import mountGetUserSessions from "./sessions/get.js";
import mountGetUserSignUp from "./sign-up/get.js";
import mountPostUserSignUpConversion from "./sign-up-conversion/post.js";
import mountGetUserStripeCustomer from "./stripe-customer/get.js";
import mountPostUserStripeCustomer from "./stripe-customer/post.js";
import mountGetUserSubscription from "./subscription/get.js";
import mountPostUserUtmAttribution from "./utm-attribution/post.js";
import mountApproveUserVendorGrant from "./vendor-grants/[grantId]/approve/post.js";
import mountDenyUserVendorGrant from "./vendor-grants/[grantId]/deny/post.js";
import mountRevokeUserVendorGrant from "./vendor-grants/[grantId]/revoke/post.js";
import mountGetUserVendorGrants from "./vendor-grants/get.js";
import mountPostUserVendorGrants from "./vendor-grants/post.js";
import mountDeleteUserWorkspace from "./workspaces/[workspaceId]/delete.js";
import mountGetUserWorkspaces from "./workspaces/get.js";
import mountPostUserWorkspaces from "./workspaces/post.js";
import mountGetUserPreferredWorkspace from "./workspaces/preferred/get.js";
import mountPutUserPreferredWorkspace from "./workspaces/preferred/put.js";

const app = new OpenAPIHonoWithAuth<UserRouteVariables>({
  mainnetOnly: [
    { path: "/billing-details", methods: ["GET"] },
    { path: "/stripe-customer", methods: ["GET", "POST"] },
    { path: "/subscription", methods: ["GET"] },
  ],
  coworkerRouteGroup: "users",
});

applyUserRouteMiddleware(app);

mountGetUserCredits(app);
mountGetUserDeletion(app);
mountPutUserDesignMd(app);
mountGetUserMembers(app);
mountGetUserOrganizations(app);
mountGetUserOrganizationCredits(app);
mountGetUserOrganizationMember(app);
mountGetUserPreferences(app);
mountPatchUserPreferences(app);
mountDeleteUserOauthConsent(app);
mountGetUserSessions(app);
mountDeleteUserSession(app);
mountGetUserWorkspaces(app);
mountPostUserWorkspaces(app);
mountGetUserPreferredWorkspace(app);
mountPutUserPreferredWorkspace(app);
mountDeleteUserWorkspace(app);
mountGetUserPendingOrganizationInvitations(app);
mountGetUserPendingNotices(app);
mountPostUserNoticeAcknowledge(app);
mountGetUserBadgeCampaigns(app);
mountPostUserBadgeCampaignSeen(app);
mountGetUserFiles(app);
mountPostUserFiles(app);
mountPostUserUtmAttribution(app);
mountPostUserSignUpConversion(app);
mountGetUserSignUp(app);
mountGetUserCoworkerAccess(app);
mountApproveUserCoworkerAccess(app);
mountDenyUserCoworkerAccess(app);
mountRevokeUserCoworkerAccess(app);
mountGetUserVendorGrants(app);
mountPostUserVendorGrants(app);
mountApproveUserVendorGrant(app);
mountDenyUserVendorGrant(app);
mountRevokeUserVendorGrant(app);
mountGetUserStripeCustomer(app);
mountPostUserStripeCustomer(app);
mountGetUserBillingDetails(app);
mountGetUserSubscription(app);
mountGetUserById(app);
mountPatchUser(app);

export default app;
