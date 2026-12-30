"use client";

import { X } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Suspense, use } from "react";
import { SiGithub } from "react-icons/si";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { SeoGithubOffer } from "../seo-github-data";
import { useSeoGithubDismissal } from "./use-seo-github-dismissal";

const SEO_GITHUB_HREF = "/connections?provider=github";

/** The "..." trigger that keeps the GitHub link; dismissing moves focus to it. */
export const SEO_MENU_ATTRIBUTE = "data-seo-menu";

/** The way to the GitHub connection that stays: connected or dismissed. */
export function SeoGithubMenuItem() {
  const t = useTranslations("App.Seo");
  return (
    <DropdownMenuItem asChild>
      <Link href={SEO_GITHUB_HREF} prefetch={false}>
        <SiGithub aria-hidden />
        {t("github.manage")}
      </Link>
    </DropdownMenuItem>
  );
}

/** One quiet line under the page header. It streams in and never holds the page back. */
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
      className="border-border bg-card-background mb-3 flex items-start gap-3 rounded-lg border py-2 ps-3 pe-2"
    >
      <SiGithub
        aria-hidden
        className="text-muted-foreground mt-3 size-4 shrink-0 md:mt-2"
      />
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-2">
        <p className="min-w-[min(100%,16rem)] flex-1 py-1 text-sm [overflow-wrap:anywhere]">
          <span className="font-medium">{t("github.title")}</span>
          <span className="text-muted-foreground block">
            {t("github.body")}
          </span>
        </p>
        <Button asChild variant="outline" size="sm" className="max-md:min-h-10">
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
        className="text-muted-foreground size-10 shrink-0 md:size-8"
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
