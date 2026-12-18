import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const replaceMock = vi.fn();
// What the browser answers for Tailwind md (`(min-width: 48rem)`); any other
// query answering here would mean the redirect ignores the rem breakpoint.
let mdUp: boolean | undefined;
const mediaQueryMock = vi.fn((query: string) =>
  query === "(min-width: 48rem)" ? mdUp : !mdUp,
);

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: replaceMock }),
}));

vi.mock("@/hooks/use-media-query", () => ({
  useMediaQuery: (query: string) => mediaQueryMock(query),
}));

import { WideChatsHome } from "@/app/chat/rooms/wide-chats-home.client";

// `/chat/rooms` is the phone's Chats list. On a wide screen the sidebar holds
// that list, and the page was empty.
describe("WideChatsHome", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sends a wide screen Home, painting Home's bones meanwhile", () => {
    mdUp = true;

    render(<WideChatsHome />);

    expect(mediaQueryMock).toHaveBeenCalledWith("(min-width: 48rem)");
    expect(replaceMock).toHaveBeenCalledWith("/chat");
    expect(screen.getByTestId("home-loading").parentElement?.className).toMatch(
      /\bhidden\b.*\bmd:block\b/,
    );
  });

  it("keeps a phone on its Chats list", () => {
    mdUp = false;

    render(<WideChatsHome />);

    expect(replaceMock).not.toHaveBeenCalled();
  });

  it("waits while the screen width is unknown", () => {
    mdUp = undefined;

    render(<WideChatsHome />);

    expect(replaceMock).not.toHaveBeenCalled();
  });
});
