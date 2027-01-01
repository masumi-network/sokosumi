"use client";

import { X } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Suspense, use } from "react";
import { SiGithub } from "react-icons/si";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import type { SeoGithubOffer } from "../seo-github-data";
import { useSeoGithubDismissal } from "./use-seo-github-dismissal";

const SEO_GITHUB_HREF = "/connections?provider=github";

/** The "..." trigger that keeps the GitHub link; dismissing moves focus to it. */
export const SEO_MENU_ATTRIBUTE = "data-seo-menu";

/** The way to the GitHub connection that stays: connected or dismissed. */
export function SeoGithubMenuItem({
  onSelect,
}: {
  onSelect?: () => void;
} = {}) {
  const t = useTranslations("App.Seo");
  if (onSelect)
    return (
      <DropdownMenuItem onSelect={onSelect}>
        <SiGithub aria-hidden />
        {t("github.manage")}
      </DropdownMenuItem>
    );
  return (
    <DropdownMenuItem asChild>
      <Link href={SEO_GITHUB_HREF} prefetch={false}>
        <SiGithub aria-hidden />
        {t("github.manage")}
      </Link>
    </DropdownMenuItem>
  );
}

/**
 * A notice with the surface, mark column, text sizes and action edge of the Analytics notice, so the
 * two read as one group where they stack. It streams in and never holds the page back.
 */
export function SeoGithubSuggestion({
  offer,
}: {
  offer: Promise<SeoGithubOffer>;
}) {
  return (
    <Suspense fallback={null}>
      <Offered offer={offer} />
    </Suspense>
  );
}

function Offered({ offer }: { offer: Promise<SeoGithubOffer> }) {
  const value = use(offer);
  return value ? <Suggestion viewer={value.viewer} /> : null;
}

/**
 * The "..." trigger of this page, not of a hidden one the router keeps mounted:
 * the closest ancestor that holds a visible trigger wins.
 */
function focusNearestMenu(from: HTMLElement) {
  for (let node = from.parentElement; node; node = node.parentElement) {
    const trigger = Array.from(
      node.querySelectorAll<HTMLElement>(`[${SEO_MENU_ATTRIBUTE}]`),
    ).find((element) => element.checkVisibility?.() ?? true);
    if (trigger) return trigger.focus();
  }
}

function Suggestion({ viewer }: { viewer: string }) {
  const t = useTranslations("App.Seo");
  const { dismissed, dismiss } = useSeoGithubDismissal(viewer);
  if (dismissed) return null;
  return (
    <section
      aria-label={t("github.title")}
      className={cn(
        HOLDER_ITEM_CLASS,
        "mb-3 flex items-start gap-3 p-4 text-sm",
      )}
    >
      {/* The mark fills the column the Analytics warning mark fills; neutral, as this is an offer. */}
      <span
        aria-hidden
        className="bg-muted text-muted-foreground mt-1 flex size-8 shrink-0 items-center justify-center rounded-full"
      >
        <SiGithub className="size-4" />
      </span>
      {/* The text and the action share one wrap: an action that drops stays at the row's end, under the text. */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-32 space-y-1">
          <p className="font-semibold break-words">{t("github.title")}</p>
          <p className="text-muted-foreground text-xs break-words">
            {t("github.body")}
          </p>
        </div>
        <Button
          asChild
          variant="outline"
          size="sm"
          className="ml-auto max-md:min-h-10"
        >
          <Link href={SEO_GITHUB_HREF} prefetch={false}>
            {t("github.connect")}
          </Link>
        </Button>
      </div>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        aria-label={t("github.dismiss")}
        // Its glyph, not its hit area, ends on the edge the Analytics action ends on.
        className="text-muted-foreground -me-3 size-10 shrink-0 md:-me-2 md:mt-1 md:size-8"
        onClick={(event) => {
          focusNearestMenu(event.currentTarget);
          dismiss();
        }}
      >
        <X aria-hidden />
      </Button>
    </section>
  );
}
