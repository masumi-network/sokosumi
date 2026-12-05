import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// The sidebar and mobile chrome call useSession. The real better-auth session
// atom schedules a nanostores unmount timer that can fire after happy-dom tears
// down `window`.
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({ data: null }),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/notifications",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({
    push: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/app/components/history-search-dialog-provider", () => ({
  useOptionalHistorySearch: () => ({
    openHistorySearch: vi.fn(),
    searchShortcutLabel: "Ctrl+K",
  }),
}));

vi.mock("@/hooks/effects/use-mobile", () => ({
  MOBILE_BREAKPOINT: 768,
  useIsMobile: () => false,
}));

import { AppShellLoadingFrame } from "@/app/components/app-shell-loading-frame";
import { SidebarProvider } from "@/components/ui/sidebar";
import { useAccountNotice } from "@/contexts/account-notice-provider";
import { useNotifications } from "@/contexts/notification-provider";
import { TestQueryProvider } from "@/test/query-provider";

/**
 * Instant Nav keeps `(app)` layout sync and streams AuthenticatedAppFrame
 * under Suspense. The fallback deliberately re-renders page `{children}`
 * (see layout.tsx) so the page can paint while session chrome streams.
 *
 * Those children still call framed providers (SOKOSUMI-QJ: notifications
 * page → useAccountNotice / useNotifications). The loading frame must
 * supply the same contexts — without REST/Ably side effects.
 *
 * SidebarProvider mirrors `(app)/layout.tsx` (outside Suspense); this test
 * isolates the loading-frame provider hole.
 */
function InstantNavPageProbe() {
  const { notice } = useAccountNotice();
  const { unreadCount, isLoading } = useNotifications();

  return (
    <div data-testid="instant-nav-page-probe">
      {notice === null ? "notice-null" : "notice-set"}:{unreadCount}:
      {String(isLoading)}
    </div>
  );
}

describe("AppShellLoadingFrame Instant Nav page children", () => {
  it("provides AccountNotice and Notification contexts so page children do not throw", () => {
    render(
      <TestQueryProvider>
        <SidebarProvider defaultOpen>
          <AppShellLoadingFrame>
            <InstantNavPageProbe />
          </AppShellLoadingFrame>
        </SidebarProvider>
      </TestQueryProvider>,
    );

    expect(screen.getByTestId("instant-nav-page-probe")).toHaveTextContent(
      "notice-null:0:true",
    );
  });
});

vi.mock("@/app/components/sidebar/components/global-rail.client", () => ({
  GlobalRail: () => null,
  MobileSidebarClose: () => null,
}));
