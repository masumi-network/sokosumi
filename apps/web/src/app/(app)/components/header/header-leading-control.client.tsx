"use client";

import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { type MouseEvent, useSyncExternalStore } from "react";

import { useChromePathname } from "@/app/chat/components/room-cache-provider";
import {
  getAgentJobsPathAgentId,
  type MobileAppBackLabelKey,
  resolveMobileAppBackTarget,
} from "@/app/components/mobile-app-chrome";
import { useIsAgentUnavailable } from "@/app/components/unavailable-agent.client";
import { getStoredTasksReturnPath } from "@/app/tasks/components/task-navigation";
import { useTasksReturnPath } from "@/app/tasks/components/use-tasks-return-path";
import { BackLink } from "@/components/back-link";
import { SokosumiIcon } from "@/components/masumi-logos";
import { navigateBack, openedFrom } from "@/lib/navigation/navigate-back";
import { cn } from "@/lib/utils";

const noSubscription = () => () => {};
const noCalendarPath = () => null;

/**
 * Mobile header leading slot (`md:hidden` size-10): the Sokosumi icon on a
 * tab, else Back one level up (`resolveMobileAppBackTarget`).
 * - Back to Menu shows "Menu" beside the chevron.
 * - Back to Tasks opens the stored list URL (view/filters) when present; a
 *   task opened from the Calendar goes back to that Calendar view.
 */
export function HeaderLeadingControl(): React.ReactElement {
  const pathname = useChromePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const t = useTranslations("App.Channels.MobileNav");
  const appBack = resolveMobileAppBackTarget(pathname, searchParams);
  // Only a task's own page goes back to the Calendar it was opened from. Read
  // from this tab's history, not stored: the wider screens' button reads the
  // stored path and stays on the board.
  const readCalendarPath = () =>
    isTaskDetailPathname(pathname) ? openedFrom("/calendar") : null;
  const calendarPath = useSyncExternalStore(
    noSubscription,
    readCalendarPath,
    noCalendarPath,
  );
  const boardPath = useTasksReturnPath();
  const tasksReturnPath = calendarPath ?? boardPath;
  const agentUnavailable = useIsAgentUnavailable(
    getAgentJobsPathAgentId(pathname),
  );

  if (!appBack) {
    return (
      <Link
        href="/"
        aria-label={t("goHome")}
        className="inline-flex size-10 shrink-0 items-center justify-center"
      >
        <SokosumiIcon animated={false} className="size-8" />
      </Link>
    );
  }

  const isTasksBack = appBack.href === "/tasks";
  const href = isTasksBack
    ? (tasksReturnPath ?? appBack.href)
    : agentUnavailable
      ? "/agents"
      : appBack.href;

  function handleTasksBackClick(event: MouseEvent<HTMLAnchorElement>) {
    // Read storage at click time: header stays mounted across list→detail,
    // so href state can lag behind TaskDetailLink writing the return path.
    event.preventDefault();
    navigateBack(router, readCalendarPath() ?? getStoredTasksReturnPath());
  }

  return (
    <AppBackLink
      href={href}
      labelKey={appBack.labelKey}
      onClick={isTasksBack ? handleTasksBackClick : undefined}
      prefetchOnMount={!isTasksBack || tasksReturnPath !== null}
    />
  );
}

/** Chevron back; back to Menu also shows "Menu" beside it. */
function AppBackLink({
  labelKey,
  ...props
}: {
  href: string;
  labelKey: MobileAppBackLabelKey;
  onClick: ((event: MouseEvent<HTMLAnchorElement>) => void) | undefined;
  prefetchOnMount: boolean;
}) {
  const t = useTranslations("App.Channels.MobileNav");
  const namesYou = labelKey === "backToYou";
  return (
    <BackLink
      {...props}
      aria-label={t(labelKey)}
      className={cn(
        "text-foreground press hover:bg-accent inline-flex h-10 shrink-0 items-center justify-center rounded-md",
        namesYou ? "gap-0.5 ps-1 pe-2.5 text-sm font-medium" : "size-10",
      )}
    >
      <ChevronLeft className="size-5" aria-hidden />
      {namesYou ? t("you") : null}
    </BackLink>
  );
}

function isTaskDetailPathname(pathname: string) {
  return /^\/tasks\/[^/]+$/.test(pathname) && pathname !== "/tasks/archived";
}

/** Suspense fallback while search params resolve — brand link, never hamburger. */
export function HeaderLeadingBrandFallback(): React.ReactElement {
  const t = useTranslations("App.Channels.MobileNav");
  return (
    <Link
      href="/"
      aria-label={t("goHome")}
      className="inline-flex size-10 shrink-0 items-center justify-center"
    >
      <SokosumiIcon animated={false} className="size-8" />
    </Link>
  );
}
