"use client";

import { track } from "@vercel/analytics";
import { KeyRound } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type ComponentProps,
  type ReactNode,
  Suspense,
  use,
  useCallback,
  useState,
} from "react";
import {
  createButton,
  GoogleLoginButton,
  MicrosoftLoginButton,
  XLoginButton,
} from "react-social-login-buttons";
import { toast } from "sonner";

import { LastUsedBadge, LastUsedName } from "@/auth/components/last-used-badge";
import { ClaudeIcon, XIcon } from "@/components/social-icons";
import { Button } from "@/components/ui/button";
import { ButtonLoadingBar } from "@/components/ui/button-loading-bar";
import { useConditionalPasskeyAutofill } from "@/hooks/effects/use-conditional-passkey-autofill";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { authClient } from "@/lib/auth/auth.client";
import { buildSocialCallbackUrls } from "@/lib/auth/auth.utils";
import { finishAuthInPlace } from "@/lib/auth/finish-auth.client";
import type { CoreSocialProviders } from "@/lib/auth/social-providers-cache";
import { cn } from "@/lib/utils";
import type {
  LastUsedAuthMethod,
  ProviderAuthMethod,
} from "@/lib/utils/last-used-auth-method";

type SocialButtonProviderId = Exclude<ProviderAuthMethod, "passkey">;

interface SocialButtonsProps {
  /**
   * Where a sign-in started here ends: `AuthFlow`'s return URL, which falls
   * back to resuming the page's OAuth request.
   */
  returnUrl?: string;
  lastUsedMethod?: LastUsedAuthMethod | null;
  showPasskey?: boolean;
  /**
   * Which optional providers Core has, resolved in Suspense boundaries so the
   * rest of the buttons never wait on Core. Without it, X and Claude are off.
   */
  socialProviders?: Promise<CoreSocialProviders> | undefined;
  /**
   * Sign in with Claude if `socialProviders` has it: offered only on CMO.xyz's
   * MCP sign-in (ADR 0097).
   * Core starts it by itself for Claude's `idp_hint`, so the page never does.
   */
  offerClaudeSignIn?: boolean | undefined;
  /** Which intent the provider buttons report to Vercel Analytics. */
  eventType?: "signIn" | "signUp";
  /** Another sign-in is starting, e.g. with the email; every button waits. */
  disabled?: boolean;
  /** Whether a sign-in started here is still running. */
  onPendingChange?: (pending: boolean) => void;
}

const ClaudeLoginButton = createButton();

const socialButtons: Array<{
  key: SocialButtonProviderId;
  name: string;
  Button: React.FC<ComponentProps<typeof GoogleLoginButton>>;
  icon?: ComponentProps<typeof GoogleLoginButton>["icon"];
}> = [
  {
    key: "claude",
    name: "Claude",
    Button: ClaudeLoginButton,
    icon: ClaudeIcon,
  },
  {
    key: "google",
    name: "Google",
    Button: GoogleLoginButton,
  },
  {
    key: "microsoft",
    name: "Microsoft",
    Button: MicrosoftLoginButton,
  },
  { key: "twitter", name: "X", Button: XLoginButton, icon: XIcon },
];

/**
 * The person closed the browser's passkey prompt, let it time out, or another
 * prompt replaced it. Better Auth passes simplewebauthn's code on without the
 * underlying error, so a `NotAllowedError` (the passthrough code) cannot be
 * told apart further; by spec it means cancelled, timed out or not permitted.
 */
function isPasskeyPromptDismissed(code: string | undefined): boolean {
  return (
    code === "AUTH_CANCELLED" ||
    code === "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY" ||
    code === "ERROR_CEREMONY_ABORTED"
  );
}

export default function SocialButtons({
  returnUrl,
  lastUsedMethod,
  showPasskey,
  socialProviders,
  offerClaudeSignIn,
  eventType,
  disabled,
  onPendingChange,
}: SocialButtonsProps) {
  const t = useTranslations("Auth.SocialButtons");
  // The sign-in that is starting. Every button waits while one runs.
  const [pendingMethod, setPendingMethod] = useState<ProviderAuthMethod | null>(
    null,
  );

  const isWaiting = pendingMethod !== null || disabled;

  // Every change goes through here, so the parent hears it from the same event.
  function changePendingMethod(method: ProviderAuthMethod | null) {
    setPendingMethod(method);
    onPendingChange?.(method !== null);
  }

  // Back from the provider restores this page as it was left, mid sign-in.
  useEventListener("window", "pageshow", (event) => {
    if (event.persisted) changePendingMethod(null);
  });

  const finishPasskeySignIn = useCallback(
    (result: unknown) =>
      finishAuthInPlace({
        eventType: "signIn",
        provider: "passkey",
        returnUrl,
        result,
      }),
    [returnUrl],
  );

  const handlePasskeySignIn = async () => {
    track("Sign In", { provider: "passkey", direct_signup_link: false });
    changePendingMethod("passkey");

    try {
      const result = await authClient.signIn.passkey();

      if (result.error) {
        const errorCode =
          "code" in result.error ? result.error.code : undefined;

        if (!isPasskeyPromptDismissed(errorCode)) {
          toast.error(t("passkeyError"));
        }
        return;
      }

      await finishPasskeySignIn(result.data);
    } catch {
      toast.error(t("passkeyError"));
    } finally {
      changePendingMethod(null);
    }
  };

  useConditionalPasskeyAutofill(showPasskey, finishPasskeySignIn);

  const handleClick = async (key: SocialButtonProviderId) => {
    if (isWaiting) return;
    changePendingMethod(key);
    track(eventType === "signUp" ? "Sign Up" : "Sign In", {
      provider: key,
      direct_signup_link: false,
    });

    // On success the browser leaves for the provider, so the buttons stay busy.
    const result = await authClient.signIn
      .social({
        provider: key,
        ...buildSocialCallbackUrls(key, returnUrl),
      })
      .catch(() => ({ error: { message: undefined } }));
    if (result.error) {
      changePendingMethod(null);
      const errorMessage = result.error.message ?? t("error");
      toast.error(errorMessage);
    }
  };

  const renderSocialButton = (
    socialButton: (typeof socialButtons)[number],
  ): ReactNode => {
    const isLastUsed = lastUsedMethod === socialButton.key;
    const isPending = pendingMethod === socialButton.key;
    const text = t("continueWith", { provider: socialButton.name });

    return (
      <div className="group/provider relative" key={socialButton.key}>
        <div
          className={cn(
            "relative flex flex-col",
            // The provider button is third-party, so it cannot take
            // `loading`: draw the same bar over it and keep its logo.
            isPending && "text-foreground overflow-hidden rounded-md",
          )}
          aria-busy={isPending || undefined}
        >
          <socialButton.Button
            onClick={() => handleClick(socialButton.key)}
            // The pending one stays enabled, so it keeps focus and full
            // contrast; handleClick already ignores clicks while waiting.
            disabled={isWaiting && !isPending}
            className={cn(
              "text-foreground! m-0! flex h-auto! min-h-10! w-full! rounded-md! border! px-4! py-1! text-sm! shadow-none! transition-colors! duration-300! disabled:pointer-events-none! disabled:opacity-50! [&>div]:justify-center! [&>div]:gap-2! [&>div_div]:w-auto! [&>div>div:nth-child(2)]:hidden!",
              isPending && "cursor-progress!",
              isLastUsed
                ? "border-border! bg-muted! hover:bg-quinary!"
                : "bg-senary! hover:bg-quinary! border-transparent!",
            )}
            align="center"
            // Its own 26px logo and spacer sit far from the label. The logos
            // carry padding, so 20px draws them as big as Passkey's 16px key.
            iconSize="20px"
            {...(socialButton.icon ? { icon: socialButton.icon } : {})}
            iconColor={
              socialButton.key === "twitter" ? "currentColor" : undefined
            }
          >
            {text}
            {isLastUsed && <LastUsedName label={t("lastUsed")} />}
          </socialButton.Button>
          {isPending && <ButtonLoadingBar label={text} />}
        </div>
        {isLastUsed && (
          <LastUsedBadge
            label={t("lastUsed")}
            className="group-has-[:disabled]/provider:opacity-50"
          />
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-3">
      {socialButtons.map((socialButton) => {
        const { key } = socialButton;
        if (key !== "twitter" && key !== "claude") {
          return renderSocialButton(socialButton);
        }
        if (!socialProviders || (key === "claude" && !offerClaudeSignIn)) {
          return null;
        }
        // The row keeps a button's height whatever Core answers, so the form
        // below never shifts.
        return (
          <div key={key} className="min-h-10">
            <Suspense fallback={null}>
              <OptionalProvider provider={key} providers={socialProviders}>
                {renderSocialButton(socialButton)}
              </OptionalProvider>
            </Suspense>
          </div>
        );
      })}
      {showPasskey && (
        <div className="group/provider relative flex flex-col">
          <Button
            type="button"
            variant="secondary"
            className={cn(
              "text-foreground h-10 w-full justify-center gap-2 rounded-md border px-4 py-2 text-sm font-normal shadow-none",
              lastUsedMethod === "passkey"
                ? "border-border bg-muted hover:bg-quinary"
                : "bg-senary hover:bg-quinary border-transparent",
            )}
            disabled={isWaiting}
            loading={pendingMethod === "passkey"}
            onClick={() => {
              void handlePasskeySignIn();
            }}
          >
            <KeyRound className="size-4" />
            {t("continueWith", { provider: t("passkeyProvider") })}
            {lastUsedMethod === "passkey" && (
              <LastUsedName label={t("lastUsed")} />
            )}
          </Button>
          {lastUsedMethod === "passkey" && (
            <LastUsedBadge
              label={t("lastUsed")}
              className="group-has-[:disabled]/provider:opacity-50"
            />
          )}
        </div>
      )}
    </div>
  );
}

/** Shows its button once Core reports the provider as enabled. */
function OptionalProvider({
  provider,
  providers,
  children,
}: {
  provider: keyof CoreSocialProviders;
  providers: Promise<CoreSocialProviders>;
  children: ReactNode;
}) {
  return use(providers)[provider] ? children : null;
}
