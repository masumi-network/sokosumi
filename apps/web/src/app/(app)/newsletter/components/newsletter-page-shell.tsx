import { WorkspacePageShell } from "@/app/components/workspace-page-shell";
import type { ProjectTab } from "@/app/projects/components/project-tabs";
import { CmoProjectBanner } from "@/components/cmo-project-banner";
import { PageHeader } from "@/components/page-header";
import { cn } from "@/lib/utils";

import { NewsletterTabs } from "./newsletter-tabs";

type NewsletterPageShellProps = {
  children: React.ReactNode;
  /** A CMO Project's id: the "Managed by CMO" banner leads the page. */
  cmoProjectId?: string;
} & (
  | {
      /** The page puts its own search and buttons in the header. */
      ownHeader: true;
    }
  | {
      ownHeader?: false;
      navigationLabel?: string;
      tabs?: readonly ProjectTab[];
      title: string;
    }
);

/**
 * Newsletter as a destination of its own, in the same shell as Social. The
 * title stays the same on every section; the sidebar's project selector, which
 * reads `?projectId=`, says whose newsletter this is.
 *
 * A single tab is not navigation (setup has only Settings), so the bar shows
 * once there is somewhere else to go.
 */
export function NewsletterPageShell(props: NewsletterPageShellProps) {
  const { children, cmoProjectId } = props;

  return (
    <WorkspacePageShell>
      {cmoProjectId ? (
        <CmoProjectBanner className="mb-4" projectId={cmoProjectId} />
      ) : null}
      {props.ownHeader ? null : (
        <PageHeader
          title={props.title}
          tabs={
            props.tabs && props.tabs.length > 1 && props.navigationLabel ? (
              <NewsletterTabs
                ariaLabel={props.navigationLabel}
                tabs={props.tabs}
              />
            ) : null
          }
        />
      )}
      <div className={cn("min-w-0", !props.ownHeader && "space-y-6")}>
        {children}
      </div>
    </WorkspacePageShell>
  );
}
