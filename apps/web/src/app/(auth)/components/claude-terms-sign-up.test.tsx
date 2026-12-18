import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ClaudeTermsSignUp } from "./claude-terms-sign-up";

const fetchMock = vi.fn();
const finishAuthInPlaceMock = vi.fn();
const toastErrorMock = vi.fn();
const handleUtmConversionMock = vi.fn();

// The page Core's Claude callback lands on: the signed request, then the
// error and the attempt it added.
const SIGNED = "client_id=claude-connector&scope=cmo%3Amcp&exp=1&sig=signed";
const PAGE_QUERY = `${SIGNED}&error=claude_terms_required&xAttempt=${"a".repeat(64)}`;

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(PAGE_QUERY),
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("sonner", () => ({
  toast: { error: (...args: unknown[]) => toastErrorMock(...args) },
}));
vi.mock("@/lib/actions/auth/action", () => ({
  handleUtmConversion: () => handleUtmConversionMock(),
}));
vi.mock("@/lib/auth/auth.client", () => ({
  authClient: { $fetch: (...args: unknown[]) => fetchMock(...args) },
}));
vi.mock("@/lib/auth/finish-auth.client", () => ({
  finishAuthInPlace: (...args: unknown[]) => finishAuthInPlaceMock(...args),
}));
vi.mock("@/auth/components/terms-notice", () => ({
  __esModule: true,
  default: ({ brand, mode }: { brand?: string; mode: string }) => (
    <p data-testid="terms-notice" data-brand={brand} data-mode={mode} />
  ),
}));

async function createAccount() {
  render(<ClaudeTermsSignUp attempt="attempt-1" />);
  await userEvent.click(screen.getByRole("button", { name: "createAccount" }));
}

describe("ClaudeTermsSignUp", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    finishAuthInPlaceMock.mockResolvedValue(undefined);
  });

  it("shows CMO.xyz's terms before the account exists, and nothing of Sokosumi", () => {
    render(<ClaudeTermsSignUp attempt="attempt-1" />);

    expect(
      screen.getByRole("heading", { level: 1, name: "title" }),
    ).toBeVisible();
    expect(screen.getByTestId("terms-notice")).toHaveAttribute(
      "data-brand",
      "cmo",
    );
    expect(screen.getByTestId("terms-notice")).toHaveAttribute(
      "data-mode",
      "signUp",
    );
    expect(document.body).not.toHaveTextContent(/sokosumi/i);
    // Nothing is created until the person presses the button.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("offers a different login, keeping the signed request", () => {
    render(<ClaudeTermsSignUp attempt="attempt-1" />);

    expect(
      screen.getByRole("link", { name: "differentLogin" }),
    ).toHaveAttribute("href", `/signin?${SIGNED}`);
  });

  it("creates the account through Core and counts a Claude sign-up", async () => {
    const answer = { redirect: true, url: "https://core.test/oauth/consent" };
    fetchMock.mockResolvedValue({ data: answer, error: null });

    await createAccount();

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith("/claude/sign-up", {
      method: "POST",
      body: { xSignUpAttempt: "attempt-1" },
    });
    expect(finishAuthInPlaceMock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        eventType: "signUp",
        provider: "claude",
        result: answer,
      }),
    );
  });

  it("sends one request however often the button is pressed", async () => {
    fetchMock.mockReturnValue(new Promise(() => {}));
    render(<ClaudeTermsSignUp attempt="attempt-1" />);
    const button = screen.getByRole("button", { name: "createAccount" });

    await userEvent.click(button);
    await userEvent.click(button);

    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("says the sign-up expired and starts again from Log in", async () => {
    fetchMock.mockResolvedValue({
      data: null,
      error: { status: 400, code: "X_SIGN_UP_EXPIRED" },
    });

    await createAccount();

    expect(await screen.findByRole("alert")).toHaveTextContent("expired");
    expect(screen.getByRole("link", { name: "restart" })).toHaveAttribute(
      "href",
      `/signin?${SIGNED}`,
    );
    expect(
      screen.queryByRole("button", { name: "createAccount" }),
    ).not.toBeInTheDocument();
    expect(finishAuthInPlaceMock).not.toHaveBeenCalled();
  });

  it("sends an address that has an account to Log in", async () => {
    fetchMock.mockResolvedValue({
      data: null,
      error: { status: 409, code: "x_account_exists" },
    });

    await createAccount();

    expect(await screen.findByRole("alert")).toHaveTextContent("accountExists");
    expect(screen.getByRole("link", { name: "signIn" })).toHaveAttribute(
      "href",
      `/signin?${SIGNED}`,
    );
  });

  it.each([
    ["Core refuses", () => ({ data: null, error: { status: 500 } })],
    [
      "the network fails",
      () => {
        throw new Error("offline");
      },
    ],
  ])("lets the person try again when %s", async (_case, answer) => {
    fetchMock.mockImplementation(async () => answer());

    await createAccount();

    expect(toastErrorMock).toHaveBeenCalledWith("error");
    expect(screen.getByRole("button", { name: "createAccount" })).toBeEnabled();
    expect(finishAuthInPlaceMock).not.toHaveBeenCalled();
  });
});
