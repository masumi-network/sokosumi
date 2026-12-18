import type { SessionUser } from "@sokosumi/utils";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { WorkspaceAvatar } from "@/app/components/user-avatar/workspace-avatar";
import { stubPendingImageLoad } from "@/test/stub-pending-image-load";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

const sessionUser: SessionUser = {
  id: "user-1",
  name: "Test User",
  email: "test@example.com",
  emailVerified: true,
  image: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  termsAccepted: true,
  marketingOptIn: false,
};

describe("WorkspaceAvatar", () => {
  it("keeps personal compact size-4 for the closed switcher trigger", () => {
    const { container } = render(
      <WorkspaceAvatar
        sessionUser={sessionUser}
        organization={null}
        className="size-4 shrink-0"
        logoSize={12}
        decorative
      />,
    );

    const avatar = container.querySelector("[data-slot='avatar']");
    expect(avatar?.className).toContain("size-4");
    expect(avatar?.className).toContain("shrink-0");
    expect(avatar?.className).not.toContain("size-8");
    expect(avatar?.className).not.toContain("md:size-");
  });

  it("defaults personal avatar to size-8 without a size override", () => {
    const { container } = render(
      <WorkspaceAvatar sessionUser={sessionUser} organization={null} />,
    );

    const avatar = container.querySelector("[data-slot='avatar']");
    expect(avatar?.className).toContain("size-8");
    expect(avatar?.className).not.toContain("md:size-");
  });

  describe("organization without a logo", () => {
    stubPendingImageLoad();

    it("tries the site's own favicon, then shows the initial, never a stock globe", () => {
      const { container } = render(
        <WorkspaceAvatar
          sessionUser={sessionUser}
          organization={{
            name: "Lotus Ceramics",
            logo: null,
            websiteUrl: "https://lotus.example",
          }}
        />,
      );

      const seen: string[] = [];
      for (;;) {
        const image = screen.queryByRole("img", { name: "Lotus Ceramics" });
        if (!image) break;
        seen.push(image.getAttribute("src") ?? "");
        fireEvent.error(image);
      }

      expect(seen).toEqual([
        "https://lotus.example/favicon.ico",
        "https://lotus.example/favicon.png",
      ]);
      expect(container.textContent).toBe("L");
    });
  });
});
