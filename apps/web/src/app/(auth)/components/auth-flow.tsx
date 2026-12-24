"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo, useRef, useState } from "react";

import { AuthHeader } from "@/auth/components/auth-header";
import { AuthPage } from "@/auth/components/auth-page";
import { EmailChip } from "@/auth/components/email-chip";
import { EmailStep } from "@/auth/components/email-step";
import { SignInMethodsRemovedDialog } from "@/auth/components/sign-in-methods-removed-dialog";
import SocialButtons from "@/auth/components/social-buttons";
import { useEmailCode } from "@/auth/components/use-email-code";
import SignInForm from "@/auth/signin/components/form";
import SignUpForm from "@/auth/signup/components/form";
import SignInRow, {
  useSignInHref,
} from "@/auth/signup/components/sign-in-link";
import { useAuthFlowHandover } from "@/hooks/effects/use-auth-flow-handover";
import { useTrackView } from "@/hooks/effects/use-track-view";
import { handleUtmConversion } from "@/lib/actions/auth/action";
import {
  buildAuthPageUrl,
  buildSignedOAuthQueryFromSearchParams,
  oauthRequestSignsUpOnWebsite,
  readAuthPageContext,
  readAuthReturnUrl,
} from "@/lib/auth/auth.utils";
import {
  rememberAuthEmailHint,
  rememberAuthEmailHintOnClick,
  takeAuthEmailHint,
} from "@/lib/auth/auth-email-hint";
import type { OAuthRequestClient } from "@/lib/auth/oauth-request.server";
import type { CoreSocialProviders } from "@/lib/auth/social-providers-cache";
import { fireGTMEvent } from "@/lib/gtm-events";
import {
  chooseSignInMethod,
  isEmailAuthMethod,
  type LastUsedAuthMethod,
  type SignInMethod,
} from "@/lib/utils/last-used-auth-method";

/** Log in (`/signin`) or Register (`/signup`). */
export type AuthMode = "signIn" | "signUp";

interface AuthFlowProps {
  mode: AuthMode;
  /** The product that sent the person here through Sign in with Sokosumi. */
  client?: OAuthRequestClient | undefined;
  /**
   * The invitation's address, read from Core by id; it cannot be changed.
   * The URL never carries an address.
   */
  prefilledEmail?: string | undefined;
  /** The invitation `prefilledEmail` belongs to. */
  invitationId?: string | undefined;
  /** How this browser signed in or signed up last, from Better Auth's cookie. */
  lastUsedMethod: LastUsedAuthMethod | null;
  /** The optional social buttons, resolved by `SocialButtons` in Suspense. */
  socialProviders?: Promise<CoreSocialProviders> | undefined;
  /** Continue with Claude, on CMO.xyz's MCP Log in only (ADR 0097). */
  claudeSignInEnabled?: boolean | undefined;
  /** Shown above the email step, e.g. why a sign-in brought the person back. */
  notice?: ReactNode;
  /** Shown under the methods of both steps, e.g. the terms notice. */
  children?: ReactNode;
}

/**
 * Log in and Register, each in two steps. The first asks for the email beside
 * the providers and asks Core whether it has an account. Log in's second step
 * asks for the emailed code or the password, opening as `chooseSignInMethod`
 * decides; Register's asks for the name and the code it emailed, or a
 * password instead. An address on the wrong page goes to the other page's
 * second step, with the code already sent: Log in hands over one without an
 * account, Register one that has an account.
 */
export default function AuthFlow({
  mode,
  client,
  prefilledEmail,
  invitationId,
  lastUsedMethod,
  socialProviders,
  claudeSignInEnabled,
  notice,
  children,
}: AuthFlowProps) {
  const isSignIn = mode === "signIn";
  const signInT = useTranslations("Auth.Pages.SignIn.Form");
  const socialT = useTranslations("Auth.SocialButtons");
  const searchParams = useSearchParams();
  const router = useRouter();
  const effectiveReturnUrl = useMemo(
    () => readAuthReturnUrl(searchParams),
    [searchParams],
  );
  const emailLocked = Boolean(prefilledEmail);
  // The invitation whose address this page locked; the other page locks it too.
  const lockedInvitationId = emailLocked ? invitationId : undefined;
  const signUpHref = buildAuthPageUrl("/signup", {
    ...readAuthPageContext(searchParams),
    invitationId: lockedInvitationId,
  });
  const signInHref = useSignInHref();
  // The Apple app's people register on the website, outside its sign-in sheet.
  const oauthQuery = buildSignedOAuthQueryFromSearchParams(searchParams);
  const signsUpOnWebsite =
    oauthQuery !== undefined && oauthRequestSignsUpOnWebsite(oauthQuery);
  // Lives here, not in step 2: Continue sends the code before step 2 opens.
  const emailCode = useEmailCode({
    eventType: mode,
    returnUrl: effectiveReturnUrl,
    // Record UTM attribution for every successful signup.
    beforeLeaving: isSignIn ? undefined : handleUtmConversion,
  });
  const [email, setEmail] = useState(prefilledEmail ?? "");
  // What step 1's field holds now, for Log in's Register link beside it.
  const [typedEmail, setTypedEmail] = useState(prefilledEmail ?? "");
  // Log in only. The no-account notice offers Create account, so the
  // Register line below would be a second way to the same page.
  const [isDetoured, setIsDetoured] = useState(false);
  const [step, setStep] = useState<"email" | "finish">("email");
  const [cameBack, setCameBack] = useState(false);
  const [isFinishPending, setIsFinishPending] = useState(false);
  // Step 1 starts one attempt at a time: the email or a provider.
  const [isEmailPending, setIsEmailPending] = useState(false);
  const [isProviderPending, setIsProviderPending] = useState(false);
  // Log in only. Set on Continue, from this browser and the account.
  const [initialMethod, setInitialMethod] = useState<SignInMethod>("code");
  // Log in only. Register found an account and handed the address over.
  const [handedOver, setHandedOver] = useState(false);
  const formStarted = useRef(false);

  // The other page handed an address over, so step 2 opens at once. A layout
  // effect: after a client navigation the email step never paints.
  useAuthFlowHandover({
    isSignIn,
    prefilledEmail,
    emailLocked,
    onSignInHandover: (handover) => {
      setEmail(handover.email);
      setInitialMethod(handover.method);
      if (handover.method === "code" && handover.codeSentAt !== null) {
        emailCode.adoptSentCode(handover.email, handover.codeSentAt);
      }
      setHandedOver(true);
      setStep("finish");
    },
    onSignUpHandover: (handover) => {
      setEmail(handover.email);
      if (handover.codeSentAt !== null) {
        emailCode.adoptSentCode(handover.email, handover.codeSentAt);
      }
      setStep("finish");
    },
  });

  // when user first sees the login or register area
  useTrackView(isSignIn ? "view_login_area" : "view_register_area");

  // when user starts typing, on whichever step that happens
  function handleFormStart() {
    if (formStarted.current) {
      return;
    }
    formStarted.current = true;
    if (isSignIn) fireGTMEvent.loginAreaFormStart();
    else fireGTMEvent.registerFormStart();
  }

  function frame(content: ReactNode) {
    return (
      <AuthPage
        header={
          <AuthHeader mode={mode} client={client} invitationId={invitationId} />
        }
      >
        {content}
        {children}
      </AuthPage>
    );
  }

  if (step === "finish") {
    return frame(
      <>
        <EmailChip
          email={email}
          onChange={
            // An invitation fixes the address.
            emailLocked
              ? undefined
              : () => {
                  setCameBack(true);
                  setHandedOver(false);
                  setStep("email");
                }
          }
          disabled={isFinishPending}
        />
        {isSignIn ? (
          <SignInForm
            email={email}
            returnUrl={effectiveReturnUrl}
            initialMethod={initialMethod}
            handedOver={handedOver}
            emailCode={emailCode}
            onFormStart={handleFormStart}
            onPendingChange={setIsFinishPending}
          />
        ) : (
          <SignUpForm
            email={email}
            emailCode={emailCode}
            onFormStart={handleFormStart}
            onPendingChange={setIsFinishPending}
          />
        )}
        <SignInMethodsRemovedDialog removed={emailCode.removedSignInMethods} />
      </>,
    );
  }

  return frame(
    <>
      {notice}
      <EmailStep
        defaultEmail={email}
        emailLocked={emailLocked}
        autoFocus={cameBack}
        autoComplete={isSignIn ? "username webauthn" : "email"}
        captchaEntry={isSignIn ? "signin" : "signup"}
        lastUsedLabel={
          isSignIn && isEmailAuthMethod(lastUsedMethod)
            ? signInT("lastUsed")
            : undefined
        }
        detour={
          isSignIn && signsUpOnWebsite
            ? {
                title: signInT("NoAccountOnWebsite.title"),
                description: signInT("NoAccountOnWebsite.description"),
                label: signInT("NoAccountOnWebsite.createAccount"),
                href: "/signup",
              }
            : isSignIn
              ? {
                  title: signInT("NoAccount.title"),
                  description: signInT("NoAccount.description"),
                  label: signInT("NoAccount.createAccount"),
                  href: signUpHref,
                  // Register's first step would only ask Core again and send
                  // this code, so it is sent here and Register opens on its
                  // second step.
                  follow: async (newEmail, signal, { captchaPass }) => {
                    const codeSentAt = await emailCode.sendCode(newEmail, {
                      signal,
                      captchaPass,
                    });
                    if (signal.aborted) return;
                    rememberAuthEmailHint(newEmail, { signUp: { codeSentAt } });
                    router.push(signUpHref);
                  },
                }
              : {
                  // Log in's first step would only ask Core again and send this
                  // code, so it opens on its second step, an invitation's too.
                  handOver: async (knownEmail, signal, account) => {
                    const method = chooseSignInMethod(lastUsedMethod, account);
                    const codeSentAt =
                      method === "code"
                        ? await emailCode.sendCode(knownEmail, {
                            signal,
                            captchaPass: account.captchaPass,
                          })
                        : null;
                    if (signal.aborted) return;
                    rememberAuthEmailHint(knownEmail, {
                      signIn:
                        method === "code" ? { method, codeSentAt } : { method },
                    });
                    router.push(signInHref);
                  },
                }
        }
        onFormStart={handleFormStart}
        onDetourChange={setIsDetoured}
        onEmailChange={setTypedEmail}
        onContinue={async (confirmedEmail, signal, account) => {
          setEmail(confirmedEmail);
          // Register always emails a code; Log in may open on the password.
          const method = isSignIn
            ? chooseSignInMethod(lastUsedMethod, account)
            : "code";
          setInitialMethod(method);
          // A failed send has said so; step 2 then opens on the password.
          if (method === "code") {
            await emailCode.sendCode(confirmedEmail, {
              signal,
              captchaPass: account.captchaPass,
            });
          }
          if (!signal.aborted) setStep("finish");
        }}
        disabled={isProviderPending}
        onPendingChange={setIsEmailPending}
      />
      <div className="flex items-center justify-between gap-2">
        <hr className="h-0 flex-1 border-0 border-t border-border" />
        <span className="text-xs text-muted-foreground">
          {socialT("orDivider")}
        </span>
        <hr className="h-0 flex-1 border-0 border-t border-border" />
      </div>
      <SocialButtons
        returnUrl={effectiveReturnUrl}
        lastUsedMethod={lastUsedMethod}
        showPasskey={isSignIn}
        socialProviders={socialProviders}
        claudeSignInEnabled={claudeSignInEnabled}
        eventType={mode}
        disabled={isEmailPending}
        onPendingChange={setIsProviderPending}
      />
      {isSignIn && isDetoured ? null : isSignIn && signsUpOnWebsite ? (
        <div className="flex flex-row flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center">
          <span className="text-muted-foreground text-sm">
            {signInT("RegisterOnWebsite.message")}
          </span>
          <Link
            href="/signup"
            target="_blank"
            rel="noopener"
            className="text-foreground inline-flex min-h-6 items-center text-sm font-medium underline underline-offset-4"
          >
            {signInT("RegisterOnWebsite.link")}
          </Link>
        </div>
      ) : isSignIn ? (
        <div className="flex flex-row items-center justify-center gap-2">
          <span className="text-muted-foreground text-sm">
            {signInT("Register.message")}
          </span>
          <Link
            href={signUpHref}
            className="text-foreground inline-flex min-h-6 items-center text-sm font-medium underline underline-offset-4"
            onAuxClick={() => takeAuthEmailHint()}
            // A typed email travels as an editable hint. Register looks up an
            // invitation's address itself.
            onClick={(event) => {
              rememberAuthEmailHintOnClick(
                event,
                lockedInvitationId ? "" : typedEmail,
              );
            }}
          >
            {signInT("Register.link")}
          </Link>
        </div>
      ) : (
        <SignInRow />
      )}
    </>,
  );
}
