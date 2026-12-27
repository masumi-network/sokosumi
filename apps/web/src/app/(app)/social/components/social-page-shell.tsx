import { LIST_MOBILE_CREATE_FAB_CLEARANCE } from "@/app/components/mobile-create-fab-geometry";
import { WorkspacePageShell } from "@/app/components/workspace-page-shell";

/**
 * Social as a destination of its own.
 *
 * Same shell as Ads and other project-scoped pages, plus bottom clearance for
 * the mobile create FAB. The tabs inside render the `PageHeader`, whose title
 * is the page's one heading.
 */
export function SocialPageShell({ children }: { children: React.ReactNode }) {
  return (
    <WorkspacePageShell className={LIST_MOBILE_CREATE_FAB_CLEARANCE}>
      {children}
    </WorkspacePageShell>
  );
}
