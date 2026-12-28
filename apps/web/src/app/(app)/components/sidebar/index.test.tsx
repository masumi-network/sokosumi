vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));

import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

let pathname = "/";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ prefetch: vi.fn() }),
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: ReactNode;
    href: string;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/hooks/use-mobile", () => ({
  MOBILE_BREAKPOINT: 768,
  useIsMobile: () => false,
}));

// The sidebar's own regions, each tested at its own seam. Here only where
// they sit matters.
vi.mock("@/app/components/sidebar/components/personal-assistant-nav", () => ({
  default: () => <a href="/personal-assistant">sokoBot</a>,
}));
vi.mock("@/app/components/sidebar/components/menu-items", () => ({
  default: () => <nav aria-label="menuItems" />,
}));
vi.mock("@/app/components/sidebar/components/announcement-cards", () => ({
  default: () => null,
}));
vi.mock(
  "@/app/components/sidebar/components/sidebar-new-task-button.client",
  () => ({
    SidebarNewTaskButton: () => <button type="button">newTask</button>,
  }),
);
vi.mock(
  "@/app/components/sidebar/components/sidebar-search-button.client",
  () => ({
    SidebarSearchButton: () => <button type="button">search</button>,
  }),
);

import Sidebar from "@/app/components/sidebar";
import { SidebarProvider } from "@/components/ui/sidebar";

function renderSidebar(path = "/agents") {
  pathname = path;
  return render(
    <SidebarProvider defaultOpen>
      <Sidebar
        chatList={<nav aria-label="chatList" />}
        newsletterEnabled={false}
        companyManage={false}
      />
    </SidebarProvider>,
  );
}

describe("Sidebar panels", () => {
  it("shows the chat list in Chats", () => {
    renderSidebar("/chat/example");

    expect(screen.getByRole("navigation", { name: "chatList" })).toBeVisible();
    expect(screen.queryByRole("navigation", { name: "menuItems" })).toBeNull();
  });
});

it("keeps SidebarFooter flush with the fixed account row height", () => {
  const { container } = renderSidebar();
  const footer = container.querySelector('[data-slot="sidebar-footer"]');
  expect(footer).toHaveClass("p-0", "gap-0");
  expect(footer).not.toHaveClass("p-2", "gap-2");
});
