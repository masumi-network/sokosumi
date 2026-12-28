"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { useUiMessages } from "@/components/ui/use-ui-messages";
import {
  type SocialSignupMessageKey,
  useSocialSignupAutoInitiator,
} from "@/hooks/effects/use-social-signup-auto-initiator";
import { readAuthReturnUrl } from "@/lib/auth/auth.utils";
import type { SocialProviderId } from "@/lib/schemas/auth";

/** Each provider's messages under `Auth.Pages.SignUp`. */
const MESSAGE_KEYS = {
  google: "Google",
  microsoft: "Microsoft",
} as const satisfies Partial<Record<SocialProviderId, SocialSignupMessageKey>>;

interface SocialSignupAutoInitiatorProps {
  provider: keyof typeof MESSAGE_KEYS;
}

export default function SocialSignupAutoInitiator({
  provider,
}: SocialSignupAutoInitiatorProps) {
  const t = useTranslations("Auth.Pages.SignUp");
  const tSignIn = useTranslations("Auth.XEmailSignUp");
  const tUi = useUiMessages();
  const messageKey = MESSAGE_KEYS[provider];
  const searchParams = useSearchParams();
  const effectiveReturnUrl = readAuthReturnUrl(searchParams);
  const { error, isInitiating, handleRetry } = useSocialSignupAutoInitiator({
    provider,
    messageKey,
    effectiveReturnUrl,
    t,
  });

  return (
    <div className="flex w-full flex-col items-center justify-center py-6">
      <div className="w-full max-w-md space-y-6 text-center">
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold">{t(`${messageKey}.title`)}</h1>
          <p
            role={error ? "alert" : undefined}
            className="text-muted-foreground"
          >
            {error ?? t(`${messageKey}.description`)}
          </p>
        </div>
        {isInitiating ? (
          <div role="status" aria-live="polite" className="flex justify-center">
            <span className="sr-only">{tUi("loading")}</span>
            <div
              aria-hidden
              className="border-foreground size-8 animate-spin motion-reduce:animate-pulse rounded-full border-4 border-t-transparent"
            />
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <Button onClick={handleRetry} variant="primary" className="w-full">
              {t(`${messageKey}.retry`)}
            </Button>
            <Button asChild variant="outline" className="w-full">
              <Link href="/signin">{tSignIn("signIn")}</Link>
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
