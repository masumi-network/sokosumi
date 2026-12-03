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
import { handleUtmConversion } from "@/lib/actions/auth/action";
import {
  buildAuthPageUrl,
  readAuthPageContext,
  readAuthReturnUrl,
} from "@/lib/auth/auth.utils";
import { AuthPage, AuthPageHeader } from "./auth-page";
import { EmailStep } from "./email-step";
import { SubmitButton } from "./form/submit-button";
import { useEmailCode } from "./use-email-code";

export function XEmailSignUp({
  attempt,
  prefilledEmail,
}: {
  attempt: string;
  prefilledEmail?: string | undefined;
}) {
  const t = useTranslations("Auth.XEmailSignUp");
  const errors = useTranslations("Auth.SignInError");
  const searchParams = useSearchParams();
  const pageContext = readAuthPageContext(searchParams);
  const signInHref = buildAuthPageUrl("/signin", pageContext);
  const restartHref = buildAuthPageUrl("/signup", pageContext);
  const { captcha, isSending, sendCode, sentAt, signInWithCode } = useEmailCode(
    {
      eventType: "signUp",
      returnUrl: readAuthReturnUrl(searchParams),
      xSignUpAttempt: attempt,
      beforeLeaving: handleUtmConversion,
    },
  );
  const [email, setEmail] = useState(prefilledEmail ?? "");
  const [codeStep, setCodeStep] = useState(false);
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
        <AuthPageHeader title={t("title")} description={t("description")} />
      }
    >
      {refusal ? (
        <Alert variant="destructive">
          <AlertDescription>
            <p>
              {refusal === "expired" ? t("expired") : errors("xAccountExists")}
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
          <EmailCodeField
            value={code}
            onChange={(value) => {
              setCode(value);
              setCodeError(undefined);
            }}
            email={email}
            error={codeError}
            sentAt={sentAt}
            onResend={() => void sendCode(email)}
            isResending={isSending}
            disabled={isSubmitting}
            inputRef={codeInput}
            autoFocus
          />
          <SubmitButton
            label={t("verify")}
            isSubmitting={isSubmitting}
            disabled={code.length !== EMAIL_CODE_LENGTH}
          />
          {!prefilledEmail && (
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
    </AuthPage>
  );
}
