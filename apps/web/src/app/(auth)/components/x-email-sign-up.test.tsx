import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CAPTCHA_PASS } from "@/test/auth-captcha-mock";
import { XEmailSignUp } from "./x-email-sign-up";

const emailStatus = vi.fn();
const sendVerificationOtp = vi.fn();
const signInWithEmailOtp = vi.fn();
const email = "ada@example.com";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next-intl", () => ({
  useTranslations: () => {
    const t = (key: string) => key;
    t.has = () => true;
    return t;
  },
}));
vi.mock("@/lib/actions/auth/action", () => ({ handleUtmConversion: vi.fn() }));
vi.mock("@/auth/components/terms-notice", () => ({
  __esModule: true,
  default: ({ brand, mode }: { brand?: string; mode: string }) => (
    <p data-testid="terms-notice" data-brand={brand} data-mode={mode} />
  ),
}));
vi.mock("@/components/auth-captcha", () => import("@/test/auth-captcha-mock"));
vi.mock("@/lib/auth/auth.client", () => ({
  authClient: {
    $fetch: (...args: unknown[]) => emailStatus(...args),
    emailOtp: {
      sendVerificationOtp: (...args: unknown[]) => sendVerificationOtp(...args),
    },
    signIn: {
      emailOtp: (...args: unknown[]) => signInWithEmailOtp(...args),
    },
  },
}));

async function submitEmail(exists: boolean, brand?: "cmo") {
  emailStatus.mockResolvedValue({
    data: { exists, hasPassword: exists, captchaPass: CAPTCHA_PASS },
    error: null,
  });
  render(<XEmailSignUp attempt="x-attempt" brand={brand} />);

  const user = userEvent.setup();
  await user.type(screen.getByLabelText("label"), email);
  await user.click(screen.getByRole("button", { name: "continueWithEmail" }));
}

describe("X email sign-up", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    sendVerificationOtp.mockResolvedValue({
      data: { success: true },
      error: null,
    });
  });

  it("sends a code for a new email and shows the code field", async () => {
    await submitEmail(false);

    expect(
      await screen.findByRole("textbox", { name: "codeLabel" }),
    ).toBeVisible();
    expect(sendVerificationOtp).toHaveBeenCalledOnce();
    expect(sendVerificationOtp).toHaveBeenCalledWith(
      expect.objectContaining({ email, type: "sign-in" }),
    );
  });

  it("offers normal sign-in for an existing email without sending a code", async () => {
    await submitEmail(true);

    const notice = screen.getByTestId("email-step-detour");
    await waitFor(() => expect(notice).toHaveAttribute("data-state", "open"));
    expect(notice).toHaveTextContent("xAccountExists");
    expect(screen.getByRole("link", { name: "signIn" })).toHaveAttribute(
      "href",
      "/signin",
    );
    expect(sendVerificationOtp).not.toHaveBeenCalled();
  });

  it("shows the terms before the account exists", () => {
    render(<XEmailSignUp attempt="x-attempt" />);

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "title",
    );
    expect(screen.getByTestId("terms-notice")).toHaveAttribute(
      "data-mode",
      "signUp",
    );
  });

  // X and Claude both land here on CMO.xyz's MCP sign-in, and the page cannot
  // tell which, so it names neither, nor Sokosumi.
  it("wears CMO.xyz's look and terms for a CMO.xyz request", () => {
    render(<XEmailSignUp attempt="x-attempt" brand="cmo" />);

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "titleCmo",
    );
    expect(screen.getByText("descriptionCmo")).toBeVisible();
    expect(screen.getByTestId("terms-notice")).toHaveAttribute(
      "data-brand",
      "cmo",
    );
  });

  it("explains an address with an account without naming Sokosumi or X", async () => {
    await submitEmail(true, "cmo");

    const notice = screen.getByTestId("email-step-detour");
    await waitFor(() => expect(notice).toHaveAttribute("data-state", "open"));
    expect(notice).toHaveTextContent("accountExistsCmo");
    expect(screen.getByRole("link", { name: "signInCmo" })).toHaveAttribute(
      "href",
      "/signin",
    );
  });

  it.each([
    [undefined, "/signup"],
    // CMO.xyz's Claude button is on Log in only.
    ["cmo" as const, "/signin"],
  ])("restarts an expired %s sign-up at %s", async (brand, href) => {
    signInWithEmailOtp.mockResolvedValue({
      data: null,
      error: { code: "X_SIGN_UP_EXPIRED" },
    });
    await submitEmail(false, brand);

    const user = userEvent.setup();
    await user.type(
      await screen.findByRole("textbox", { name: "codeLabel" }),
      "123456",
    );
    await user.click(screen.getByRole("button", { name: "verify" }));

    expect(
      await screen.findByRole("link", { name: "restart" }),
    ).toHaveAttribute("href", href);
  });
});
