import type {
  StripeCustomerBillingDetails,
  UserDeletionEvaluation,
} from "@sokosumi/core-client";
import type { Account } from "@sokosumi/utils";
import type { ReactNode } from "react";
import { WorkspaceCoworkerGrantsCard } from "@/components/coworker-grants/workspace-coworker-grants-card";
import type { DesignMdProfileValue } from "@/components/design-md/types";
import { MyWeekCard } from "@/components/team-standup/my-week-card";
import type { TimeFormatPreference } from "@/i18n/time-format";
import type { EmailChangeStatus } from "@/lib/auth/auth.server";
import { AccountProvider } from "@/lib/auth/types";
import { AccountBillingDetails } from "./account-billing-details";
import { AccountCoworkerAccess } from "./account-coworker-access";
import { AccountVendorGrants } from "./account-vendor-grants";
import { BrandProfileSection } from "./brand-profile-section";
import { DeleteAccountForm } from "./delete-account-form";
import { DeletePersonalWorkspaceForm } from "./delete-personal-workspace-form";
import { EmailForm } from "./email-form";
import { NameForm } from "./name-form";
import { NewPasswordForm } from "./new-password-form";
import { PasskeySettings } from "./passkey-settings";
import { PasswordForm } from "./password-form";
import { PreferencesSection } from "./preferences-section";
import { ProfileImageSection } from "./profile-image-section";
import { SignInAndApps } from "./sign-in-and-apps.client";
import { SignedInDevices } from "./signed-in-devices";

interface AccountSettingsProps {
  accounts: Account[];
  xSignInEnabled?: boolean;
  xConnectError?: string;
  billingDetails?: StripeCustomerBillingDetails;
  billingDetailsLoadError?: ReactNode;
  designMdValue?: DesignMdProfileValue;
  credentialAccountsLoadError?: ReactNode;
  userName?: string;
  userEmail?: string;
  emailChange?: EmailChangeStatus | null;
  userFirstName?: null | string;
  userLastName?: null | string;
  userImage?: null | string;
  userLogo?: null | string;
  userMetadata?: null | string;
  hasPersonalWorkspace?: boolean;
  hasOrganizationMembership?: boolean;
  fallbackOrganizationId?: string | null;
  currentOrganizationId?: string | null;
  deletionBlockers?: UserDeletionEvaluation["blockers"];
  deletionPreflightFailed?: boolean;
  deletionPreflightLoadError?: ReactNode;
  ownedOrganizationSlug?: string | null;
  initialTimeFormat?: TimeFormatPreference;
  includeWeekInStandup?: boolean;
}

export function AccountSettings({
  accounts,
  xSignInEnabled,
  xConnectError,
  billingDetails,
  billingDetailsLoadError,
  designMdValue,
  credentialAccountsLoadError,
  userName = "",
  userEmail,
  emailChange,
  userFirstName,
  userLastName,
  userImage,
  userLogo,
  userMetadata,
  hasPersonalWorkspace = false,
  hasOrganizationMembership = false,
  fallbackOrganizationId = null,
  currentOrganizationId = null,
  deletionBlockers = [],
  deletionPreflightFailed = false,
  deletionPreflightLoadError,
  ownedOrganizationSlug = null,
  initialTimeFormat,
  includeWeekInStandup = true,
}: AccountSettingsProps) {
  const hasCredentialAccount = accounts.some(
    (account) => account.providerId === AccountProvider.CREDENTIAL,
  );

  return (
    <div className="w-full space-y-8">
      <div className="grid w-full grid-cols-1 gap-6 md:grid-cols-2">
        <div className="md:col-span-2">
          <ProfileImageSection userImage={userImage} />
        </div>
        <NameForm
          name={userName}
          firstName={userFirstName ?? ""}
          lastName={userLastName ?? ""}
        />
        <EmailForm
          accounts={accounts}
          currentEmail={userEmail}
          emailChange={emailChange}
        />
        <div className="md:col-span-2">
          {credentialAccountsLoadError ? (
            credentialAccountsLoadError
          ) : hasCredentialAccount ? (
            <PasswordForm email={userEmail} />
          ) : (
            <NewPasswordForm accounts={accounts} />
          )}
        </div>
        <div className="md:col-span-2">
          {/* Only adding needs the linked accounts, because only adding can
              hit Core's freshness gate and the gate offers the methods those
              accounts name. Removing a passkey must keep working when that
              read fails: a stolen device is exactly when it matters. */}
          <PasskeySettings
            accounts={accounts}
            canAddPasskey={!credentialAccountsLoadError}
          />
        </div>
        <div className="md:col-span-2">
          <SignedInDevices />
        </div>
      </div>

      <div className="border-t pt-8">
        <SignInAndApps
          accounts={accounts}
          xSignInEnabled={xSignInEnabled}
          xConnectError={xConnectError}
          loadError={credentialAccountsLoadError}
        />
      </div>

      <div className="border-t pt-8">
        <BrandProfileSection
          designMdValue={designMdValue}
          logo={userLogo}
          metadata={userMetadata}
        />
      </div>

      <div className="border-t pt-8">
        <WorkspaceCoworkerGrantsCard organizationId={null} />
      </div>

      <div className="border-t pt-8">
        <AccountVendorGrants />
      </div>

      {/* `empty:hidden` drops the divider when the card renders nothing. */}
      <div className="border-t pt-8 empty:hidden">
        <AccountCoworkerAccess />
      </div>

      <div className="border-t pt-8">
        <PreferencesSection initialTimeFormat={initialTimeFormat} />
      </div>

      {hasOrganizationMembership ? (
        <div className="border-t pt-8">
          <MyWeekCard included={includeWeekInStandup} />
        </div>
      ) : null}

      <div className="border-t pt-8">
        {billingDetailsLoadError ? (
          billingDetailsLoadError
        ) : billingDetails ? (
          <AccountBillingDetails billingDetails={billingDetails} />
        ) : null}
      </div>

      {hasPersonalWorkspace ? (
        <div className="border-t pt-8">
          <div className="mx-auto w-full">
            <DeletePersonalWorkspaceForm
              hasOrganizationMembership={hasOrganizationMembership}
              fallbackOrganizationId={fallbackOrganizationId}
              currentOrganizationId={currentOrganizationId}
            />
          </div>
        </div>
      ) : null}

      <div className="border-t pt-8">
        <div className="mx-auto w-full space-y-4">
          {deletionPreflightLoadError}
          <DeleteAccountForm
            accounts={accounts}
            // A failed accounts read keeps the password field: falling back
            // to the email path would let a password user delete without it.
            hasPassword={
              hasCredentialAccount || Boolean(credentialAccountsLoadError)
            }
            userEmail={userEmail}
            blockers={deletionBlockers}
            preflightFailed={deletionPreflightFailed}
            ownedOrganizationSlug={ownedOrganizationSlug}
          />
        </div>
      </div>
    </div>
  );
}
