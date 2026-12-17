"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";

import TermsNotice from "@/auth/components/terms-notice";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { handleUtmConversion } from "@/lib/actions/auth/action";
import { authClient } from "@/lib/auth/auth.client";
import {
  buildAuthPageUrl,
  readAuthPageContext,
  readAuthReturnUrl,
} from "@/lib/auth/auth.utils";
import { finishAuthInPlace } from "@/lib/auth/finish-auth.client";

import { AuthPage, AuthPageHeader } from "./auth-page";

/** Core's refusals of `POST /auth/claude/sign-up`. */
type Refusal = "expired" | "exists";
const REFUSALS = new Map<string, Refusal>([
  ["X_SIGN_UP_EXPIRED", "expired"],
  ["x_account_exists", "exists"],
]);

function refusalOf(error: unknown): Refusal | undefined {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? error.code
      : undefined;
  return typeof code === "string" ? REFUSALS.get(code) : undefined;
}

/**
 * The terms step of Sign in with Claude (ADR 0097). Claude confirmed the
 * address of a new identity, so Core parked it as a pending sign-up and sent
 * the connector's request here with `error=claude_terms_required`. The
 * account exists only once the person accepts CMO.xyz's terms with "Create
 * account"; Core then continues the request to the consent page, and the
 * OAuth client plugin sends the signed request along.
 */
export function ClaudeTermsSignUp({ attempt }: { attempt: string }) {
  const t = useTranslations("Auth.ClaudeTermsSignUp");
  const errors = useTranslations("Auth.SignInError");
  const searchParams = useSearchParams();
  const signInHref = buildAuthPageUrl(
    "/signin",
    readAuthPageContext(searchParams),
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [refusal, setRefusal] = useState<Refusal>();
  // State updates late; a second click before the re-render sends nothing.
  const submitted = useRef(false);

  async function handleCreateAccount() {
    if (submitted.current) return;
    submitted.current = true;
    setIsSubmitting(true);
    const result = await authClient
      .$fetch("/claude/sign-up", {
        method: "POST",
        body: { xSignUpAttempt: attempt },
      })
      .catch(() => ({ data: null, error: {} }));
    if (result.error) {
      const refused = refusalOf(result.error);
      if (refused) setRefusal(refused);
      else toast.error(t("error"));
      submitted.current = false;
      setIsSubmitting(false);
      return;
    }
    // On success the browser leaves for the consent page; the button stays busy.
    await finishAuthInPlace({
      eventType: "signUp",
      provider: "claude",
      returnUrl: readAuthReturnUrl(searchParams),
      result: result.data,
      beforeLeaving: handleUtmConversion,
    });
  }

  return (
    <AuthPage
      header={
        <AuthPageHeader title={t("title")} description={t("description")} />
      }
    >
      {refusal ? (
        <Alert variant="destructive">
          <AlertDescription>
            <p>
              {refusal === "expired"
                ? t("expired")
                : errors("accountExistsCmo")}
            </p>
            <Link className="underline" href={signInHref}>
              {refusal === "expired" ? t("restart") : t("signIn")}
            </Link>
          </AlertDescription>
        </Alert>
      ) : (
        <>
          <Button
            type="button"
            variant="primary"
            className="w-full"
            loading={isSubmitting}
            onClick={() => void handleCreateAccount()}
          >
            {t("createAccount")}
          </Button>
          <TermsNotice mode="signUp" brand="cmo" />
          <Link
            href={signInHref}
            className="text-muted-foreground hover:text-foreground mx-auto inline-flex min-h-6 items-center text-sm underline underline-offset-4"
          >
            {t("differentLogin")}
          </Link>
        </>
      )}
    </AuthPage>
  );
}
