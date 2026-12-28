"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import {
  clearedScopeHref,
  isProjectScopedPath,
  scopedHref,
} from "@/app/components/project-scope/project-scope-href";
import { useProjectScope } from "@/app/components/project-scope/use-project-scope";
import {
  useIsUnknownScopeProject,
  useSuggestedProject,
} from "@/app/components/project-scope/use-scope-projects";
import { useInvalidateProjectScopeOnNavigation } from "@/hooks/effects/use-invalidate-project-scope-on-navigation";
import { useRouterRedirect } from "@/hooks/effects/use-router-redirect";
import {
  useScopeCreateOpen,
  useScopeMenuOpen,
  useScopeSheetOpen,
} from "./sidebar-project-scope-state";

function StaleScopeGuard() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { projectId, rememberedProjectId, explicitlyCleared } =
    useProjectScope();
  const creating = useScopeCreateOpen();
  const menuOpen = useScopeMenuOpen();
  const sheetOpen = useScopeSheetOpen();
  // These two pages need a project to work. A bare SEO link still lists standalone audits.
  const restore =
    (pathname === "/studio" || pathname === "/ads") &&
    !projectId &&
    !searchParams?.toString() &&
    !explicitlyCleared &&
    !creating &&
    !menuOpen &&
    !sheetOpen;
  const suggested = useSuggestedProject(rememberedProjectId, restore);
  const scopedPage = isProjectScopedPath(pathname);
  const unknown = useIsUnknownScopeProject(scopedPage ? projectId : null);
  // Null outside the App Router, as in component tests.
  const target = unknown
    ? clearedScopeHref(pathname, searchParams ?? new URLSearchParams())
    : suggested
      ? scopedHref(pathname, suggested.id)
      : null;

  useRouterRedirect(target);

  // A rename or new logo lands with a navigation, as the edit form pushes
  // back to the project. Every trigger then asks again.
  useInvalidateProjectScopeOnNavigation(pathname);
  return null;
}

/** Clear inaccessible scope after a workspace switch and refresh project names. */
export function ProjectScopeGuard() {
  return (
    <Suspense fallback={null}>
      <StaleScopeGuard />
    </Suspense>
  );
}
