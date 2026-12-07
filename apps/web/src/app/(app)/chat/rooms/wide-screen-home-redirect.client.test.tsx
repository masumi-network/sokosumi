import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const replace = vi.fn();
const media: { isMobile: boolean | undefined } = { isMobile: undefined };

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
}));

vi.mock("@/hooks/effects/use-mobile", () => ({
  useIsMobileMedia: () => media.isMobile,
}));

import { WideScreenHomeRedirect } from "./wide-screen-home-redirect.client";

describe("WideScreenHomeRedirect", () => {
  beforeEach(() => {
    replace.mockReset();
  });

  it("sends a tablet or desktop window to Home", () => {
    media.isMobile = false;
    render(<WideScreenHomeRedirect />);
    expect(replace).toHaveBeenCalledWith("/chat");
  });

  it("keeps a phone on the Chats list", () => {
    media.isMobile = true;
    render(<WideScreenHomeRedirect />);
    expect(replace).not.toHaveBeenCalled();
  });

  it("waits while the screen width is unknown", () => {
    media.isMobile = undefined;
    render(<WideScreenHomeRedirect />);
    expect(replace).not.toHaveBeenCalled();
  });

  it("leaves when a phone rotates to a wide screen", () => {
    media.isMobile = true;
    const view = render(<WideScreenHomeRedirect />);
    expect(replace).not.toHaveBeenCalled();
    media.isMobile = false;
    view.rerender(<WideScreenHomeRedirect />);
    expect(replace).toHaveBeenCalledWith("/chat");
  });
});
