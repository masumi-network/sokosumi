import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function SidebarWorkspaceRow({
  children,
  mobile = false,
  actions,
}: {
  children: ReactNode;
  mobile?: boolean;
  actions?: ReactNode;
}) {
  return (
    <div
      data-slot="sidebar-workspace-row"
      className={cn(
        "bg-sidebar border-sidebar-border items-center gap-2 border-b px-2",
        mobile
          ? "flex h-12 shrink-0 md:hidden"
          : "fixed start-0 top-0 z-[42] hidden h-16 w-[calc(var(--app-rail-width)+var(--sidebar-width))] border-e md:flex md:sidebar-hidden:hidden",
      )}
    >
      <div className="min-w-0 flex-1">{children}</div>
      {actions ? (
        <div className="flex shrink-0 items-center gap-1">{actions}</div>
      ) : null}
    </div>
  );
}

/** The rail's top cell: holds the Workspace switcher while the row above is hidden with the sidebar. */
export function RailWorkspaceCell({ children }: { children: ReactNode }) {
  return (
    <div
      data-slot="rail-workspace-cell"
      className="bg-sidebar border-sidebar-border fixed start-0 top-0 z-[42] hidden h-16 w-(--app-rail-width) items-center justify-center border-e border-b md:sidebar-hidden:flex"
    >
      {children}
    </div>
  );
}

/**
 * The organization row's twin at the bottom: fixed across the rail and the
 * sidebar, so the account's face sits at the organization's x. It narrows to
 * the rail when the sidebar is hidden.
 */
export function SidebarAccountRow({ children }: { children: ReactNode }) {
  return (
    <div
      data-slot="sidebar-account-row"
      className="bg-sidebar border-sidebar-border fixed start-0 bottom-0 z-[42] hidden h-12 w-[calc(var(--app-rail-width)+var(--sidebar-width))] items-center border-e border-t px-2 md:flex md:sidebar-hidden:w-(--app-rail-width) md:sidebar-hidden:justify-center md:sidebar-hidden:px-0"
    >
      {children}
    </div>
  );
}
