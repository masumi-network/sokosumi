import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { withoutElement } from "@/test/without-element";
import NotFound, { NotFoundImpersonationBanner } from "./not-found";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

vi.mock("@/components/impersonation/impersonation-banner", () => ({
  ImpersonationBanner: ({
    name,
    email,
    impersonatedBy,
  }: {
    name: string;
    email: string;
    impersonatedBy: string | null;
  }) => (
    <div
      data-testid="impersonation-banner"
      data-name={name}
      data-email={email}
      data-impersonated-by={impersonatedBy ?? ""}
    />
  ),
}));

const readRouteSessionMock = vi.fn();
const connectionMock = vi.fn(async () => undefined);

vi.mock("next/server", () => ({ connection: () => connectionMock() }));

vi.mock("@/lib/auth/route-session", () => ({
  readRenderRouteSession: (...args: unknown[]) => readRouteSessionMock(...args),
}));

describe("NotFound", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps the boundary synchronous (async breaks every route, SOK-1080)", () => {
    expect(NotFound.constructor.name).toBe("Function");
  });

  it("renders the card", () => {
    // The async banner cannot render in happy-dom; it is tested below.
    render(withoutElement(NotFound(), NotFoundImpersonationBanner));

    expect(screen.getByText("title")).toBeInTheDocument();
    expect(screen.getByText("message")).toBeInTheDocument();
    expect(screen.getByText("returnHome")).toBeInTheDocument();
  });
});

describe("NotFoundImpersonationBanner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reads no session before the request is live, so a prefetch keeps no outage", async () => {
    connectionMock.mockReturnValueOnce(new Promise(() => {}));

    void NotFoundImpersonationBanner();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(readRouteSessionMock).not.toHaveBeenCalled();
  });

  it("mounts the banner while impersonating", async () => {
    readRouteSessionMock.mockResolvedValue({
      status: "authenticated",
      session: {
        user: {
          id: "user_target",
          name: "Ada Lovelace",
          email: "ada@example.com",
        },
        session: {
          id: "sess_impersonated",
          userId: "user_target",
          impersonatedBy: "user_admin",
        },
      },
    });

    render(await NotFoundImpersonationBanner());

    const banner = screen.getByTestId("impersonation-banner");
    expect(banner).toHaveAttribute("data-name", "Ada Lovelace");
    expect(banner).toHaveAttribute("data-email", "ada@example.com");
    expect(banner).toHaveAttribute("data-impersonated-by", "user_admin");
  });

  it("mounts no banner when signed out", async () => {
    readRouteSessionMock.mockResolvedValue({ status: "signedOut" });

    const { container } = render(await NotFoundImpersonationBanner());

    expect(container).toBeEmptyDOMElement();
  });

  it("mounts no banner when the session read is unavailable", async () => {
    readRouteSessionMock.mockResolvedValue({
      status: "unavailable",
      reason: "timeout",
    });

    const { container } = render(await NotFoundImpersonationBanner());

    expect(container).toBeEmptyDOMElement();
  });
});
