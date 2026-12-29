"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCoreNetwork } from "@/contexts/core-network-context";
import {
  PROJECT_SCOPE_STORAGE_PREFIX,
  useRememberedProjectScope,
} from "@/hooks/effects/use-remembered-project-scope";
import { useSession } from "@/lib/auth/auth.client";

import {
  isProjectScopedPath,
  projectPageSection,
  readProjectScope,
  scopedHref,
  switchScopeHref,
} from "./project-scope-href";
import { useMarkedProjectId } from "./project-scope-marker";

/** URL and detail-page scope wins; neutral pages retain the last selection. */
export function useProjectScope() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const markedProjectId = useMarkedProjectId(pathname);
  // Null outside the App Router, as in component tests.
  const routeProjectId =
    readProjectScope(pathname, searchParams ?? new URLSearchParams()) ??
    markedProjectId ??
    null;
  const hasRouteScope =
    isProjectScopedPath(pathname) ||
    projectPageSection(pathname) !== null ||
    markedProjectId !== undefined ||
    pathname === "/projects";
  const { data: session, isPending, error } = useSession();
  const network = useCoreNetwork();
  const storageKey =
    session && !isPending && !error
      ? JSON.stringify([
          PROJECT_SCOPE_STORAGE_PREFIX,
          network,
          session.user.id,
          session.session.activeOrganizationId ?? null,
        ])
      : null;
  // Bare destinations should not erase a choice before the access check.
  const retainSelection =
    routeProjectId === null &&
    (pathname === "/studio" || pathname === "/ads" || pathname === "/seo");
  const { rememberedProjectId, rememberProjectId, explicitlyCleared } =
    useRememberedProjectScope({
      storageKey,
      hasRouteScope: hasRouteScope && !retainSelection,
      pathname,
      routeProjectId,
    });

  const projectId = hasRouteScope ? routeProjectId : rememberedProjectId;

  return {
    projectId,
    rememberedProjectId,
    explicitlyCleared,
    /** Remember an explicit choice even on a page whose URL has no scope. */
    rememberProjectId,
    /** A navigation link that keeps the current scope. */
    hrefFor: (href: string) => scopedHref(href, projectId),
    /** Where choosing a project, or the workspace as null, leads. */
    switchHref: (nextProjectId: string | null) =>
      switchScopeHref(pathname, nextProjectId),
  };
}

/**
 * Sends focus back to the switcher when Create project closes. Without it,
 * focus falls to the page body, because the menu that opened the dialog is
 * gone.
 */
export function returnFocusTo(opener: HTMLElement | null) {
  return (event: Event) => {
    if (opener && focusOpener(opener)) event.preventDefault();
  };
}

/** Focuses the opener, or the header's first control where it is hidden. */
export function focusOpener(opener: HTMLElement): boolean {
  // A chat room hides some openers, and a navigation can remove one.
  const target = isVisible(opener) ? opener : firstVisibleHeaderControl();
  target?.focus();
  return target !== null;
}

function isVisible(element: HTMLElement): boolean {
  return element.isConnected && element.getClientRects().length > 0;
}

/** The header's first visible control: a fallback that is always there. */
function firstVisibleHeaderControl(): HTMLElement | null {
  const controls = document.querySelectorAll<HTMLElement>(
    "header a[href], header button",
  );
  return Array.from(controls).find(isVisible) ?? null;
}

/** Navigate when the reader chooses a different project scope. */
export function useProjectScopeSwitch() {
  const router = useRouter();
  const scope = useProjectScope();

  function select(nextProjectId: string | null) {
    // Re-picking the scope in hand would only wipe the page's own filters.
    scope.rememberProjectId(nextProjectId);
    if (nextProjectId === scope.projectId) return;
    router.push(scope.switchHref(nextProjectId));
  }

  return { ...scope, select };
}
