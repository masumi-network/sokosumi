import { render, screen } from "@testing-library/react";
import {
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getRequestNetworkMock = vi.fn();

vi.mock("@/lib/network/request-network.server", () => ({
  getRequestNetwork: () => getRequestNetworkMock(),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/agents",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn() }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({ data: null }),
}));

vi.mock("@/hooks/use-mobile", () => ({
  MOBILE_BREAKPOINT: 768,
  useIsMobile: () => false,
}));

vi.mock("@/app/components/history-search-dialog-provider", () => ({
  useOptionalHistorySearch: () => ({
    openHistorySearch: vi.fn(),
    searchShortcutLabel: "Ctrl+K",
  }),
}));

vi.mock("@/app/components/sidebar/components/global-rail.client", () => ({
  GlobalRail: () => null,
}));

vi.mock("@/i18n/client-message-boundary", () => ({
  ClientMessageBoundary: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("@/contexts/query-provider", () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@/components/chat/use-other-workspace-rooms", () => ({
  OtherWorkspaceRoomsLive: () => null,
  useLiveOtherWorkspaceRooms: () => [],
}));

vi.mock("@/app/components/auth-session-guard", () => ({
  AuthSessionGuard: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@/app/components/authenticated-app-frame", () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@/app/components/sidebar-boot-script", () => ({
  SidebarBootScript: () => null,
}));

function findFallback(node: ReactNode): ReactElement<{
  isPreprod?: boolean;
  children?: ReactNode;
}> | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findFallback(item);
      if (hit) return hit;
    }
    return null;
  }
  const el = node as ReactElement<{
    fallback?: ReactElement<{ isPreprod?: boolean; children?: ReactNode }>;
    children?: ReactNode;
  }>;
  if (el.props?.fallback) return el.props.fallback;
  return findFallback(el.props?.children);
}

type LayoutElement = ReactElement<{
  fallback?: ReactElement;
  children?: ReactNode;
}>;

function elementsIn(node: ReactNode): LayoutElement[] {
  return Children.toArray(node).flatMap((child) =>
    isValidElement<LayoutElement["props"]>(child)
      ? [child, ...elementsIn(child.props.children)]
      : [],
  );
}

describe("AppLayout server-rendered Preprod strip", () => {
  beforeEach(() => {
    getRequestNetworkMock.mockReset();
  });

  it("renders the Preprod strip inside the Suspense fallback ahead of page children in DOM order", async () => {
    getRequestNetworkMock.mockResolvedValue({
      network: "preprod",
      workspaceId: "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c01",
    });

    const { default: AppLayout } = await import("@/app/layout");
    const { SidebarProvider } = await import("@/components/ui/sidebar");
    const { TestQueryProvider } = await import("@/test/query-provider");

    const tree = await AppLayout({
      children: <div data-testid="streamed-page">preprod-data</div>,
    });
    const fallback = findFallback(tree);
    expect(fallback?.props.isPreprod).toBe(true);

    const { container } = render(
      <TestQueryProvider>
        <SidebarProvider defaultOpen>{fallback}</SidebarProvider>
      </TestQueryProvider>,
    );

    const strip = screen.getByTestId("preprod-strip");
    const page = screen.getByTestId("streamed-page");
    expect(
      strip.compareDocumentPosition(page) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const content = container.querySelector<HTMLElement>("[data-app-content]");
    const main = container.querySelector("[data-app-main]");
    expect(content?.style.getPropertyValue("--app-strip-height")).toBe(
      "2.5rem",
    );
    expect(content?.className).toContain(
      "md:pt-[calc(4rem+var(--app-strip-height,0px))]",
    );
    expect(main?.className).toContain(
      "pt-[calc(5rem+var(--app-strip-height,0px)+env(safe-area-inset-top))]",
    );
    expect(main?.className).toContain(
      "md:min-h-[calc(100dvh-4rem-var(--app-strip-height,0px)-env(safe-area-inset-top))]",
    );
    expect(main?.className).toContain(
      "md:max-h-[calc(100dvh-4rem-var(--app-strip-height,0px)-env(safe-area-inset-top))]",
    );
  });

  it("renders no strip and leaves --app-strip-height unset on Mainnet", async () => {
    getRequestNetworkMock.mockResolvedValue({
      network: "mainnet",
      workspaceId: null,
    });

    const { default: AppLayout } = await import("@/app/layout");
    const { SidebarProvider } = await import("@/components/ui/sidebar");
    const { TestQueryProvider } = await import("@/test/query-provider");

    const tree = await AppLayout({
      children: <div data-testid="streamed-page">mainnet-data</div>,
    });
    const fallback = findFallback(tree);
    expect(fallback?.props.isPreprod).toBe(false);

    const { container } = render(
      <TestQueryProvider>
        <SidebarProvider defaultOpen>{fallback}</SidebarProvider>
      </TestQueryProvider>,
    );

    expect(screen.queryByTestId("preprod-strip")).not.toBeInTheDocument();
    const content = container.querySelector<HTMLElement>("[data-app-content]");
    const main = container.querySelector("[data-app-main]");
    expect(content?.className).not.toContain("--app-strip-height:2.5rem");
    expect(content?.className).toContain(
      "md:pt-[calc(4rem+var(--app-strip-height,0px))]",
    );
    expect(main?.className).toContain(
      "pt-[calc(5rem+var(--app-strip-height,0px)+env(safe-area-inset-top))]",
    );
  });

  it("blocks Network-scoped children and renders PreprodStatusGate for stale and unavailable states", async () => {
    const { default: AppLayout } = await import("@/app/layout");
    const { PreprodStatusGate } = await import(
      "@/components/network/preprod-outage-banner.client"
    );

    for (const status of ["stale", "unavailable"] as const) {
      getRequestNetworkMock.mockResolvedValue({
        network: "mainnet",
        workspaceId: null,
        status,
      });

      const tree = (await AppLayout({
        children: <div data-testid="streamed-page">secret-page</div>,
      })) as ReactElement<{ children: ReactElement<{ status: string }> }>;

      expect(findFallback(tree)).toBeNull();
      expect(tree.props.children.type).toBe(PreprodStatusGate);
      expect(tree.props.children.props.status).toBe(status);
    }
  });

  it("keeps Ably out of the root and has one shell fallback", async () => {
    getRequestNetworkMock.mockResolvedValue({
      network: "mainnet",
      workspaceId: null,
    });
    const { default: AppLayout } = await import("@/app/layout");
    const { AppShellLoadingFrame } = await import(
      "@/app/components/app-shell-loading-frame"
    );
    const { default: LazyAblyProvider } = await import(
      "@/contexts/lazy-ably-provider"
    );

    const elements = elementsIn(await AppLayout({ children: null }));

    expect(elements.map(({ type }) => type)).not.toContain(LazyAblyProvider);
    expect(elements.flatMap(({ props }) => props.fallback?.type ?? [])).toEqual(
      [AppShellLoadingFrame],
    );
  });
});
