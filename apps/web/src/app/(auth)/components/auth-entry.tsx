import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { z } from "zod";

import AuthFlow, { type AuthMode } from "@/auth/components/auth-flow";
import ChatInviteNotice from "@/auth/components/chat-invite-notice";
import OAuthHandBack, {
  OAuthRequestError,
} from "@/auth/components/oauth-hand-back";
import SignInErrorNotice from "@/auth/components/sign-in-error-notice";
import TermsNotice from "@/auth/components/terms-notice";
import { XEmailSignUp } from "@/auth/components/x-email-sign-up";
import { isXSignInEnabled } from "@/lib/auth/auth.server";
import type { AuthRedirectSearchParams } from "@/lib/auth/auth.utils";
import { getLastUsedLoginMethodCookieName } from "@/lib/auth/auth-client.plugins";
import { getInvitationEmail } from "@/lib/auth/invitation-email.server";
import { readOAuthRequest } from "@/lib/auth/oauth-request.server";
import { parseLastUsedAuthMethod } from "@/lib/utils/last-used-auth-method";

export type AuthEntrySearchParams = AuthRedirectSearchParams & {
  invitationId?: string;
  error?: string;
};

/**
 * The body of Log in and Register. A Sign in with Sokosumi request goes back
 * to its product when it expired or someone is already signed in; otherwise
 * the two-step flow opens with the invitation's address and the method this
 * browser used last.
 */
export async function renderAuthEntry(
  mode: AuthMode,
  searchParams: Promise<AuthEntrySearchParams>,
): Promise<ReactNode> {
  const { invitationId, error, returnUrl, xAttempt, xEmailHint } =
    await searchParams;
  const oauthRequest = await readOAuthRequest(searchParams);
  if (oauthRequest?.hasExpired) {
    return <OAuthRequestError client={oauthRequest.client} />;
  }
  if (oauthRequest?.canHandBack) {
    return (
      <OAuthHandBack
        oauthQuery={oauthRequest.query}
        client={oauthRequest.client}
        accountToConfirm={oauthRequest.accountToConfirm}
      />
    );
  }
  const [cookieStore, xSignInEnabled, prefilledEmail] = await Promise.all([
    cookies(),
    isXSignInEnabled(),
    getInvitationEmail(invitationId),
  ]);
  if (
    xSignInEnabled &&
    (error === "x_email_required" ||
      (error === "x_link_code_required" &&
        typeof xEmailHint === "string" &&
        xEmailHint.slice(1, 3) === "…@" &&
        z.regexes.email.test(xEmailHint.replace("…", "")))) &&
    typeof xAttempt === "string" &&
    /^[a-f0-9]{64}$/.test(xAttempt)
  ) {
    return (
      <XEmailSignUp
        key={xAttempt}
        attempt={xAttempt}
        linkEmailHint={
          error === "x_link_code_required" && typeof xEmailHint === "string"
            ? xEmailHint
            : undefined
        }
        prefilledEmail={prefilledEmail}
      />
    );
  }
  const lastUsedMethod = parseLastUsedAuthMethod(
    cookieStore.get(getLastUsedLoginMethodCookieName())?.value,
  );

  return (
    <AuthFlow
      mode={mode}
      client={oauthRequest?.client}
      prefilledEmail={prefilledEmail}
      invitationId={invitationId}
      lastUsedMethod={lastUsedMethod}
      xSignInEnabled={xSignInEnabled}
      notice={
        <>
          <ChatInviteNotice returnUrl={returnUrl} />
          <SignInErrorNotice error={error} />
        </>
      }
    >
      <TermsNotice mode={mode} brand={oauthRequest?.client?.brand} />
    </AuthFlow>
  );
}
