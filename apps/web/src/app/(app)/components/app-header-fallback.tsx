import {
  HeaderCenter,
  HeaderMobileNewTask,
} from "./header/header-center.client";
import { HeaderChrome } from "./header/header-chrome.client";
import { HeaderLeadingControl } from "./header/header-leading-control.client";
import { HeaderProjectScopeFallback } from "./header/header-project-scope-fallback";
import { SidebarToggle } from "./header/sidebar-toggle.client";

interface AppHeaderFallbackProps {
  className?: string;
  isPreprod?: boolean;
}

export function AppHeaderFallback({
  className,
  isPreprod = false,
}: AppHeaderFallbackProps) {
  return (
    <HeaderChrome className={className} isPreprod={isPreprod}>
      <HeaderLeadingControl />

      <div
        className="flex min-w-0 shrink-0 items-center gap-1"
        data-testid="header-workspace-controls"
      >
        <SidebarToggle />
        <ActionPlaceholder />
        <HeaderMobileNewTask>
          <ActionPlaceholder />
        </HeaderMobileNewTask>
      </div>

      <HeaderCenter>
        <HeaderProjectScopeFallback />
      </HeaderCenter>
    </HeaderChrome>
  );
}

function ActionPlaceholder() {
  return (
    <span
      aria-hidden
      className="bg-muted size-10 shrink-0 animate-pulse rounded-md md:hidden"
    />
  );
}
