"use client";

import { useUiMessages } from "@/components/ui/use-ui-messages";

export function SkipToContentLink() {
  const t = useUiMessages();

  return (
    <a
      href="#main-content"
      className="bg-background text-foreground focus-visible:ring-ring sr-only rounded-md border text-sm font-medium shadow-md outline-hidden focus-visible:not-sr-only focus-visible:fixed focus-visible:top-2 focus-visible:left-2 focus-visible:z-50 focus-visible:px-3 focus-visible:py-2 focus-visible:ring-2"
    >
      {t("skipToContent")}
    </a>
  );
}
