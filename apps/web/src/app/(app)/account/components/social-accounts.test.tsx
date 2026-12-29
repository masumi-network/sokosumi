import type { Account } from "@sokosumi/utils";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import messages from "@/../messages/en.json";
import { PageListSearchContext } from "@/components/page-list-search";
import { authClient } from "@/lib/auth/auth.client";
import { SignInAndApps } from "./sign-in-and-apps.client";
import { SocialAccounts } from "./social-accounts";

vi.mock("@/lib/auth/auth.client", () => ({
  authClient: {
    linkSocial: vi.fn(),
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("./authorized-clients", () => ({ OAuthAuthorizedClients: () => null }));

const googleAccount: Account = {
  accountId: "google-account",
  createdAt: "2026-01-01T00:00:00.000Z",
  id: "account-google",
  providerId: "google",
  updatedAt: "2026-01-01T00:00:00.000Z",
  userId: "user-1",
};

function setup(accounts: Account[], xSignInEnabled = false) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <SocialAccounts accounts={accounts} xSignInEnabled={xSignInEnabled} />
    </NextIntlClientProvider>,
  );
}

describe("SocialAccounts", () => {
  it("hides Connect X without credentials", () => {
    setup([]);
    expect(
      screen.queryByRole("button", { name: "Connect X" }),
    ).not.toBeInTheDocument();
  });

  it("starts an explicit link from Connect X", async () => {
    vi.mocked(authClient.linkSocial).mockResolvedValue({
      data: { redirect: false },
      error: null,
    } as Awaited<ReturnType<typeof authClient.linkSocial>>);
    setup([], true);
    const xRow = screen.getByText("X is not connected").closest("div");
    const xSvg = xRow?.querySelector("svg");
    expect(xSvg).toHaveAttribute("width", "26px");
    expect(xSvg).toHaveAttribute("height", "26px");
    expect(xSvg).toHaveAttribute("viewBox", "-4 -4 32 32");
    await userEvent.click(screen.getByRole("button", { name: "Connect X" }));
    const callbackURL = new URL("/account", window.location.origin).href;
    expect(authClient.linkSocial).toHaveBeenCalledWith({
      provider: "twitter",
      callbackURL,
      errorCallbackURL: callbackURL,
    });
  });

  it("names each provider in the row", () => {
    setup([googleAccount]);

    expect(screen.getByText("Google is connected")).toBeVisible();
    expect(screen.getByText("Microsoft is not connected")).toBeVisible();
  });

  it("labels Connect and Disconnect in words, naming the provider", () => {
    setup([googleAccount]);

    const disconnect = screen.getByRole("button", {
      name: "Disconnect Google",
    });
    expect(disconnect).toHaveTextContent("Disconnect");
    const connect = screen.getByRole("button", { name: "Connect Microsoft" });
    expect(connect).toHaveTextContent("Connect");
  });

  it("drops the empty list box when the page filter matches no provider", () => {
    const { container } = render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <PageListSearchContext.Provider
          value={{ query: "nothing-matches", register: () => () => {} }}
        >
          <SocialAccounts accounts={[googleAccount]} />
        </PageListSearchContext.Provider>
      </NextIntlClientProvider>,
    );

    expect(container).toBeEmptyDOMElement();
  });
});

describe("SignInAndApps X linking", () => {
  it("shows the email verification error in Account Settings", () => {
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <SignInAndApps
          accounts={[]}
          xSignInEnabled
          xConnectError="x_link_session_required"
        />
      </NextIntlClientProvider>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Verify your Sokosumi email before connecting this account.",
    );
    expect(screen.getByRole("button", { name: "Connect X" })).toBeVisible();
  });
});
