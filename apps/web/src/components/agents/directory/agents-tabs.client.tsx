"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { AGENTS_ROUTE } from "@/app/components/sidebar/components/sidebar-sections";
import {
  SEGMENTED_TAB_TRIGGER_CLASS_NAME,
  SEGMENTED_TABS_LIST_CLASS_NAME,
} from "@/components/ui/tabs-classes";
import { SOKO_BOT_ROUTE } from "@/lib/soko-bot/constants";
import { cn } from "@/lib/utils";

/**
 * Settings (your own Soko Bot) and Agents (the team's bots, coworkers and
 * the marketplace): two pages, one switch at the top of each, like Ads and
 * Newsletter. Links, not Radix tabs, since each tab is its own route. Shown
 * on those two pages only; a bot's or an agent's own page has its own header.
 */
export function AgentsTabs() {
  const t = useTranslations("App.Agents.Tabs");
  const pathname = usePathname();
  const tabs = [
    { id: "settings", href: SOKO_BOT_ROUTE, label: t("settings") },
    { id: "agents", href: AGENTS_ROUTE, label: t("agents") },
  ] as const;
  const active = tabs.find((tab) => tab.href === pathname)?.id;
  if (!active) return null;

  return (
    <nav
      aria-label={t("label")}
      className={cn(
        SEGMENTED_TABS_LIST_CLASS_NAME,
        "mb-4 h-9 w-fit max-w-full md:mx-2 md:mt-2",
      )}
    >
      {tabs.map((tab) => (
        <Link
          key={tab.id}
          href={tab.href}
          aria-current={tab.id === active ? "page" : undefined}
          data-state={tab.id === active ? "active" : "inactive"}
          className={cn(
            SEGMENTED_TAB_TRIGGER_CLASS_NAME,
            "press inline-flex h-[calc(100%-1px)] shrink-0 items-center justify-center whitespace-nowrap",
            "focus-visible:ring-ring outline-none focus-visible:ring-2",
          )}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
