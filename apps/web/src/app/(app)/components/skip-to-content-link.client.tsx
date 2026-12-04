"use client";

import { useTranslations } from "next-intl";
import type { MouseEvent } from "react";

/**
 * The first Tab stop of the app: hidden until focused, it moves focus past
 * the sidebar, rail and header into `main`. A native `#` jump would push a
 * history entry Next.js cannot restore, so it focuses the target instead.
 * `main` takes focus only for this jump, so a click inside it never does.
 * Focused, it covers the whole header row, so no control shows half hidden.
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
      className="bg-background text-foreground border-border sr-only text-sm font-medium focus:not-sr-only focus:fixed focus:inset-x-0 focus:top-0 focus:z-[60] focus:flex focus:h-[calc(4rem+env(safe-area-inset-top))] focus:items-center focus:border-b focus:px-4 focus:pt-[env(safe-area-inset-top)] focus:-outline-offset-4"
    >
      {t("skipToContent")}
    </a>
  );
}
