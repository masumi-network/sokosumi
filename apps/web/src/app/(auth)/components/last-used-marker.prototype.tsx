"use client";

/**
 * PROTOTYPE, throwaway. Lives only on branch `prototype/last-used-badge`.
 *
 * Question: how should Log in mark the method used last without moving the
 * button stack? Five variants of the marker on the real sign-in buttons,
 * switchable with `?variant=A..E` (plus `current`, today's badge, to compare)
 * and the floating bar. `?lastUsed=google|microsoft|twitter|passkey|email|none`
 * overrides the last-login cookie so every button can be marked.
 *
 * Hard rule for every variant: the marker is drawn over the button (absolute,
 * ring, or inline in the button's single line), never as its own row, so the
 * stack keeps the same height, spacing and order marked or not.
 */

import { Check } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useLocale } from "next-intl";
import type { ReactNode } from "react";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  type LastUsedAuthMethod,
  parseLastUsedAuthMethod,
} from "@/lib/utils/last-used-auth-method";

export const LAST_USED_VARIANTS = [
  { key: "current", name: "Today: pill on its own row" },
  { key: "A", name: "Pill inside, right edge" },
  { key: "B", name: "Pill on the top-right border" },
  { key: "C", name: "Accent ring + short label" },
  { key: "D", name: "Check by the icon + tooltip" },
  { key: "E", name: "Text in the button" },
] as const;

export type LastUsedVariant = (typeof LAST_USED_VARIANTS)[number]["key"];

/** The variant from the URL and the last-used method, overridable from the URL. */
export function useLastUsedPrototype(
  cookieMethod: LastUsedAuthMethod | null | undefined,
): { variant: LastUsedVariant; lastUsedMethod: LastUsedAuthMethod | null } {
  const params = useSearchParams();
  const raw = params.get("variant");
  const variant =
    LAST_USED_VARIANTS.find((v) => v.key === raw)?.key ?? "current";
  const override = params.get("lastUsed");
  const lastUsedMethod =
    override === null
      ? (cookieMethod ?? null)
      : override === "none"
        ? null
        : parseLastUsedAuthMethod(override);
  return { variant, lastUsedMethod };
}

function useShortCopy() {
  const de = useLocale().startsWith("de");
  return {
    short: de ? "Zuletzt" : "Last used",
    suffix: de ? "zuletzt verwendet" : "last used",
  };
}

const PILL =
  "bg-background text-foreground border-border pointer-events-none rounded-full border px-2 py-0.5 text-2xs leading-none font-medium whitespace-nowrap";

/**
 * Classes for the box that holds one button. The same for marked and unmarked
 * buttons, except C's ring, which is a box-shadow and takes no space.
 */
export function markerWrapperClass(
  variant: LastUsedVariant,
  isLastUsed: boolean,
): string {
  return cn(
    "relative",
    variant === "C" &&
      isLastUsed &&
      "ring-primary ring-offset-background rounded-md ring-2 ring-offset-2",
  );
}

/** The fill/border of a marked button, per variant. */
export function markedButtonClass(
  variant: LastUsedVariant,
  important: boolean,
): string {
  const bang = important ? "!" : "";
  // C marks with the ring alone; the others keep today's muted fill + border.
  if (variant === "C") return "";
  return `border-border${bang} bg-muted${bang}`;
}

/**
 * Variants A and C put a label at the right edge, so every button's content
 * starts at the left in those variants, marked or not, to keep the label off
 * a centred provider name at 360px.
 */
export function contentAlignsStart(variant: LastUsedVariant): boolean {
  return variant === "A" || variant === "C";
}

/** The marker drawn over the button, if the variant draws one there. */
export function LastUsedOverlay({
  variant,
  label,
}: {
  variant: LastUsedVariant;
  label: string;
}) {
  const { short } = useShortCopy();
  if (variant === "A") {
    return (
      <span
        aria-hidden="true"
        className={cn(PILL, "absolute top-1/2 right-2 z-10 -translate-y-1/2")}
      >
        {/* At phone width the full label would run into a long provider
            name ("Weiter mit Microsoft"), so it shortens there. */}
        <span className="sm:hidden">{short}</span>
        <span className="hidden sm:inline">{label}</span>
      </span>
    );
  }
  if (variant === "B") {
    return (
      <span
        aria-hidden="true"
        className={cn(
          PILL,
          "border-primary/60 absolute -top-2 right-3 z-10 py-[3px]",
        )}
      >
        {label}
      </span>
    );
  }
  if (variant === "C") {
    return (
      <span
        aria-hidden="true"
        className="text-primary pointer-events-none absolute top-1/2 right-3 z-10 -translate-y-1/2 text-xs font-medium whitespace-nowrap"
      >
        {short}
      </span>
    );
  }
  return null;
}

/** D: a check beside the icon, the label in a tooltip (hover/focus only). */
export function LastUsedCheck({ label }: { label: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="bg-primary text-primary-foreground inline-flex size-4 shrink-0 items-center justify-center rounded-full">
          <Check className="size-3" strokeWidth={3} aria-hidden="true" />
          <span className="sr-only">{label}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The button's own content for D and E: the text, with the marker inline on
 * the same single line. Null means "use the plain text".
 */
export function useMarkedContent(
  variant: LastUsedVariant,
  isLastUsed: boolean,
  text: string,
  label: string,
): ReactNode | null {
  const { suffix } = useShortCopy();
  if (!isLastUsed) return null;
  if (variant === "D") {
    return (
      <span className="inline-flex min-w-0 items-center gap-2">
        <LastUsedCheck label={label} />
        <span className="truncate">{text}</span>
      </span>
    );
  }
  if (variant === "E") {
    return (
      <span className="flex min-w-0 items-baseline gap-1 whitespace-nowrap">
        <span className="shrink-0">{text}</span>
        <span className="truncate text-xs opacity-70">· {suffix}</span>
      </span>
    );
  }
  return null;
}
