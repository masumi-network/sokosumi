"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { type FormEvent, useRef, useState } from "react";
import {
  EMAIL_CODE_LENGTH,
  EmailCodeField,
  useEmailCodeRefusal,
} from "@/components/auth/email-code-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useXLinkEmailCode } from "@/hooks/effects/use-x-link-email-code";
import { handleUtmConversion } from "@/lib/actions/auth/action";
import {
  buildAuthPageUrl,
  readAuthPageContext,
  readAuthReturnUrl,
} from "@/lib/auth/auth.utils";
import { AuthPage, AuthPageHeader } from "./auth-page";
import { EmailStep } from "./email-step";
import { SubmitButton } from "./form/submit-button";
import { SignInMethodsRemovedDialog } from "./sign-in-methods-removed-dialog";
import { useEmailCode } from "./use-email-code";

export function XEmailSignUp({
  attempt,
  prefilledEmail,
  linkEmailHint,
}: {
  attempt: string;
  linkEmailHint?: string | undefined;
  prefilledEmail?: string | undefined;
}) {
  const t = useTranslations("Auth.XEmailSignUp");
  const errors = useTranslations("Auth.SignInError");
  const searchParams = useSearchParams();
  const pageContext = readAuthPageContext(searchParams);
  const signInHref = buildAuthPageUrl("/signin", pageContext);
  const restartHref = buildAuthPageUrl(
    linkEmailHint ? "/signin" : "/signup",
    pageContext,
  );
  const {
    captcha,
    isSending,
    sendCode,
    sentAt,
    signInWithCode,
    removedSignInMethods,
  } = useEmailCode({
    eventType: linkEmailHint ? "signIn" : "signUp",
    returnUrl: readAuthReturnUrl(searchParams),
    ...(linkEmailHint
      ? { xLinkAttempt: attempt }
      : { xSignUpAttempt: attempt, beforeLeaving: handleUtmConversion }),
  });
  const initialSendFinished = useXLinkEmailCode(linkEmailHint, sendCode);
  const [email, setEmail] = useState(linkEmailHint ?? prefilledEmail ?? "");
  const [codeStep, setCodeStep] = useState(Boolean(linkEmailHint));
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string>();
  const [refusal, setRefusal] = useState<"expired" | "exists">();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const codeInput = useRef<HTMLInputElement>(null);
  const { refuse } = useEmailCodeRefusal({
    clear: () => setCode(""),
    focus: () => codeInput.current?.focus(),
    isLocked: isSubmitting,
  });

  async function submitCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting || code.length !== EMAIL_CODE_LENGTH) return;
    setIsSubmitting(true);
    try {
      const error = await signInWithCode(email, code);
      if (!error) return;
      if (error.code === "X_SIGN_UP_EXPIRED") setRefusal("expired");
      else if (error.code === "x_account_exists") setRefusal("exists");
      else setCodeError(refuse(error));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <AuthPage
      blockReplay
      header={
        <AuthPageHeader
          title={t(linkEmailHint ? "linkTitle" : "title")}
          description={t(linkEmailHint ? "linkDescription" : "description")}
        />
      }
    >
      {refusal ? (
        <Alert variant="destructive">
          <AlertDescription>
            <p>
              {refusal === "expired"
                ? t(linkEmailHint ? "linkExpired" : "expired")
                : errors("xAccountExists")}
            </p>
            <Link
              className="underline"
              href={refusal === "expired" ? restartHref : signInHref}
            >
              {refusal === "expired" ? t("restart") : t("signIn")}
            </Link>
          </AlertDescription>
        </Alert>
      ) : codeStep ? (
        <form className="flex flex-col gap-4" onSubmit={submitCode}>
          {captcha}
          {!initialSendFinished ? (
            <p role="status">{t("sendingCode")}</p>
          ) : (
            <>
              <EmailCodeField
                value={code}
                onChange={(value) => {
                  setCode(value);
                  setCodeError(undefined);
                }}
                email={email}
                notice={linkEmailHint && sentAt ? t("linkReason") : undefined}
                unsent={Boolean(linkEmailHint && !sentAt)}
                error={codeError}
                sentAt={sentAt}
                onResend={() => void sendCode(email)}
                isResending={isSending}
                disabled={isSubmitting}
                inputRef={codeInput}
                autoFocus
              />
              <SubmitButton
                label={t(linkEmailHint ? "linkTitle" : "verify")}
                isSubmitting={isSubmitting}
                disabled={code.length !== EMAIL_CODE_LENGTH}
              />
              {linkEmailHint && !sentAt && (
                <Link className="text-sm underline" href={restartHref}>
                  {t("restart")}
                </Link>
              )}
            </>
          )}
          {!prefilledEmail && !linkEmailHint && (
            <button
              className="text-sm underline"
              type="button"
              disabled={isSubmitting}
              onClick={() => {
                setCodeStep(false);
                setCode("");
                setCodeError(undefined);
              }}
            >
              {t("changeEmail")}
            </button>
          )}
        </form>
      ) : (
        <EmailStep
          defaultEmail={email}
          emailLocked={Boolean(prefilledEmail)}
          autoFocus={false}
          autoComplete="email"
          captchaEntry="signup"
          detour={{
            when: "exists",
            title: t("alreadyRegistered"),
            description: errors("xAccountExists"),
            label: t("signIn"),
            href: signInHref,
          }}
          onFormStart={() => {}}
          onContinue={async (address, signal, { captchaPass }) => {
            if (
              (await sendCode(address, { signal, captchaPass })) &&
              !signal.aborted
            ) {
              setEmail(address);
              setCodeStep(true);
            }
          }}
        />
      )}
      {linkEmailHint && (
        <SignInMethodsRemovedDialog removed={removedSignInMethods} />
      )}
    </AuthPage>
  );
}
