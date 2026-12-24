import { isCmoMcpOnlyOAuthScope } from "@sokosumi/utils";
import { cookies } from "next/headers";
import type { ReactNode } from "react";

import AuthFlow, { type AuthMode } from "@/auth/components/auth-flow";
import ChatInviteNotice from "@/auth/components/chat-invite-notice";
import { ClaudeTermsSignUp } from "@/auth/components/claude-terms-sign-up";
import OAuthHandBack, {
  OAuthRequestError,
} from "@/auth/components/oauth-hand-back";
import SignInErrorNotice from "@/auth/components/sign-in-error-notice";
import TermsNotice from "@/auth/components/terms-notice";
import { XEmailSignUp } from "@/auth/components/x-email-sign-up";
import { getSignInProviders } from "@/lib/auth/auth.server";
import type { AuthRedirectSearchParams } from "@/lib/auth/auth.utils";
import { getLastUsedLoginMethodCookieName } from "@/lib/auth/auth-client.plugins";
import { getInvitationEmail } from "@/lib/auth/invitation-email.server";
import { readOAuthRequest } from "@/lib/auth/oauth-request.server";
import { parseLastUsedAuthMethod } from "@/lib/utils/last-used-auth-method";

/** Where Claude's connector, on claude.ai or claude.com, takes the code. */
const CLAUDE_CONNECTOR_CALLBACKS = new Set([
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
]);

/** Core's pending sign-up attempt (`xAttempt`): a SHA-256 hex digest. */
function isSignUpAttempt(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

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
  const { invitationId, error, returnUrl, xAttempt } = await searchParams;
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
  // Claude's connector asks for `cmo:mcp` alone. Only that request offers
  // Sign in with Claude and its terms step (ADR 0097).
  const oauthQuery = new URLSearchParams(oauthRequest?.query);
  const isCmoMcpRequest =
    oauthRequest !== undefined &&
    isCmoMcpOnlyOAuthScope(oauthQuery.get("scope"));
  // The button only for Claude's own connector: until the Console app is
  // Active, other MCP apps' users would get a button that fails for them.
  const isClaudeConnector =
    isCmoMcpRequest &&
    CLAUDE_CONNECTOR_CALLBACKS.has(oauthQuery.get("redirect_uri") ?? "");
  if (
    isCmoMcpRequest &&
    error === "claude_terms_required" &&
    isSignUpAttempt(xAttempt)
  ) {
    return <ClaudeTermsSignUp key={xAttempt} attempt={xAttempt} />;
  }
  // The optional social buttons must not hold up the page: the lookup is
  // passed down as a promise the buttons resolve inside a Suspense boundary.
  // Only the two rare post-OAuth branches read it here, on requests that are
  // dynamic anyway.
  const socialProviders = getSignInProviders();
  const [cookieStore, prefilledEmail] = await Promise.all([
    cookies(),
    getInvitationEmail(invitationId),
  ]);
  const brand = oauthRequest?.client?.brand;
  if (error === "x_email_required" && isSignUpAttempt(xAttempt)) {
    const providers = await socialProviders;
    if (providers.twitter || providers.claude) {
      return (
        <XEmailSignUp
          key={xAttempt}
          attempt={xAttempt}
          prefilledEmail={prefilledEmail}
          brand={brand}
        />
      );
    }
  }
  const lastUsedMethod = parseLastUsedAuthMethod(
    cookieStore.get(getLastUsedLoginMethodCookieName())?.value,
  );
  const claudeSignInEnabled =
    mode === "signIn" && isClaudeConnector
      ? (await socialProviders).claude
      : false;

  return (
    <AuthFlow
      mode={mode}
      client={oauthRequest?.client}
      prefilledEmail={prefilledEmail}
      invitationId={invitationId}
      lastUsedMethod={lastUsedMethod}
      socialProviders={socialProviders}
      claudeSignInEnabled={claudeSignInEnabled}
      notice={
        <>
          <ChatInviteNotice returnUrl={returnUrl} />
          <SignInErrorNotice error={error} brand={brand} />
        </>
      }
    >
      <TermsNotice mode={mode} brand={brand} />
    </AuthFlow>
  );
}
