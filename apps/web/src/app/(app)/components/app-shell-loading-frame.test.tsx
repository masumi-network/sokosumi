import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// The sidebar and mobile chrome call useSession. The real better-auth session
// atom schedules a nanostores unmount timer that can fire after happy-dom tears
// down `window`.
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({ data: null }),
}));

let pathname = "/notifications";

vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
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

vi.mock("@/hooks/use-mobile", () => ({
  MOBILE_BREAKPOINT: 768,
  useIsMobile: () => false,
}));

import { AppShellLoadingFrame } from "@/app/components/app-shell-loading-frame";
import { YouPageClient } from "@/app/you/components/you-page.client";
import { GlobalModalsContextProvider } from "@/components/modals/global-modals-context";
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

  it("renders the Menu page with a switcher placeholder until the switcher's provider streams in", () => {
    pathname = "/you";
    render(
      <GlobalModalsContextProvider>
        <TestQueryProvider>
          <SidebarProvider defaultOpen>
            <AppShellLoadingFrame>
              <YouPageClient
                sessionUser={{
                  id: "user_1",
                  name: "Test User",
                  email: "test@example.com",
                  emailVerified: true,
                  image: null,
                  createdAt: "2026-01-01T00:00:00.000Z",
                  updatedAt: "2026-01-01T00:00:00.000Z",
                  termsAccepted: true,
                  marketingOptIn: false,
                }}
                planName="Pro"
                totalCredits={100}
                extraCredits={0}
                creditUsage={null}
                subscriptionPeriodEndMs={null}
                currentTimestampMs={1_700_000_000_000}
                lowCreditsThreshold={100}
                buyCreditsLabel="getMoreCredits"
                buyCreditsPath="/billing?tab=credits"
                adminSettingsChrome={{
                  adminMenuEnabled: false,
                  members: [],
                  activeOrganizationId: null,
                  showDeveloperVendors: false,
                }}
              />
            </AppShellLoadingFrame>
          </SidebarProvider>
        </TestQueryProvider>
      </GlobalModalsContextProvider>,
    );

    // The phone's top bar holds the switcher's place, as tall as the loaded one.
    const leading = within(screen.getByTestId("header-leading"));
    expect(
      leading.getByTestId("workspace-switcher-chrome-skeleton"),
    ).toHaveClass("h-10");
    expect(leading.queryByTestId("workspace-switcher-chrome")).toBeNull();
  });
});

vi.mock("@/app/components/sidebar/components/global-rail.client", () => ({
  GlobalRail: () => null,
  SidebarSheetClose: () => null,
}));
