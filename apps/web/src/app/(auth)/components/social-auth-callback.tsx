"use client";

import { useUiMessages } from "@/components/ui/use-ui-messages";
import { useSocialAuthCallback } from "@/hooks/effects/use-social-auth-callback";

interface SocialAuthCallbackProps {
  eventType: "signUp" | "signIn";
}

export default function SocialAuthCallback({
  eventType,
}: SocialAuthCallbackProps) {
  const tUi = useUiMessages();
  useSocialAuthCallback(eventType);

  return (
    <main className="flex min-h-dvh items-center justify-center">
      <h1 className="sr-only">{tUi("loading")}</h1>
      <div
        role="status"
        aria-live="polite"
        className="flex items-center justify-center"
      >
        <span className="sr-only">{tUi("loading")}</span>
        <div
          aria-hidden
          className="border-foreground size-8 animate-spin motion-reduce:animate-pulse rounded-full border-4 border-t-transparent"
        />
      </div>
    </main>
  );
}
