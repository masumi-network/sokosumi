"use client";

import {
  AlertTriangle,
  AtSign,
  CalendarDays,
  ChartColumn,
  type LucideIcon,
  PencilLine,
} from "lucide-react";

import { parseAsStringLiteral, useQueryState } from "nuqs";

import { CornerCountBadge } from "@/components/common/corner-count-badge";
import {
  SEGMENTED_TAB_TRIGGER_CLASS_NAME,
  TabsTrigger,
} from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

import { SOCIAL_TABS, type SocialTab } from "./constants";

/** Only the visible tab loads complete search results, so its URL change must reach the server. */
export function useSocialTab() {
  const [query] = useQueryState("q");
  return useQueryState(
    "tab",
    parseAsStringLiteral(SOCIAL_TABS).withOptions({ shallow: !query?.trim() }),
  );
}

const SOCIAL_TAB_ICONS: Record<SocialTab, LucideIcon> = {
  calendar: CalendarDays,
  drafts: PencilLine,
  attention: AlertTriangle,
  statistics: ChartColumn,
  accounts: AtSign,
};

/**
 * One of Social's tabs. Five labels (up to ~39rem in Spanish, with counts) do
 * not fit a phone, or a narrow column beside the sidebar. So where the page
 * header has less than 42rem of room each tab is an icon with its count on the
 * corner; the full name (and count) stays in the tab as
 * screen-reader text, so the tab is announced exactly as with the labels.
 */
export function SocialTabTrigger({
  tab,
  label,
  count,
  alert = false,
}: {
  tab: SocialTab;
  label: string;
  /** Shown beside the label, e.g. `3` or `20+`. */
  count?: string | null;
  /** Needs attention with something in it: the warning glyph shows on desktop too. */
  alert?: boolean;
}) {
  const Icon = SOCIAL_TAB_ICONS[tab];
  return (
    <TabsTrigger
      className={cn(SEGMENTED_TAB_TRIGGER_CLASS_NAME, "@max-[42rem]:px-4")}
      data-testid={`social-posts-tab-${tab}`}
      value={tab}
    >
      <span
        className={cn("relative flex", !alert && "@min-[42rem]:hidden")}
        data-testid="social-posts-tab-icon"
      >
        <Icon
          aria-hidden
          className={cn("size-4", alert && "text-foreground")}
        />
        {count ? (
          <CornerCountBadge className="bg-muted text-foreground -top-2 -right-3 @min-[42rem]:hidden">
            {count}
          </CornerCountBadge>
        ) : null}
      </span>
      <span className="@max-[42rem]:sr-only">{label}</span>
      {count ? (
        <>
          {" "}
          <span className="text-muted-foreground tabular-nums @max-[42rem]:sr-only">
            {count}
          </span>
        </>
      ) : null}
    </TabsTrigger>
  );
}
