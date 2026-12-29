import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Sidebar, SidebarProvider } from "@/components/ui/sidebar";

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true }));

// Menu is the phone's navigation, so the sidebar's reads must not run there.
it("mounts nothing on a phone", () => {
  render(
    <SidebarProvider>
      <Sidebar>
        <p>Room list</p>
      </Sidebar>
    </SidebarProvider>,
  );

  expect(screen.queryByText("Room list")).toBeNull();
});
