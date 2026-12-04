"use client";

import { useTranslations } from "next-intl";
import type { MouseEvent } from "react";

/**
 * The first Tab stop of the app: hidden until focused, it moves focus past
 * the sidebar, rail and header into `main`. A native `#` jump would push a
 * history entry Next.js cannot restore, so it focuses the target instead.
 * `main` takes focus only for this jump, so a click inside it never does.
 */
export function SkipToContentLink({ targetId }: { targetId: string }) {
  const t = useTranslations("App.Header");

  function skip(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    const target = document.getElementById(targetId);
    if (!target) return;
    target.tabIndex = -1;
    target.addEventListener("blur", () => target.removeAttribute("tabindex"), {
      once: true,
    });
    target.focus();
  }

  return (
    <a
      href={`#${targetId}`}
      onClick={skip}
      className="bg-background text-foreground border-border sr-only rounded-md border text-sm font-medium shadow-lg focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[60] focus:px-3 focus:py-2"
    >
      {t("skipToContent")}
    </a>
  );
}
