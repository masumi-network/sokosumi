import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CAPTCHA_PASS, captchaFetchOptions } from "@/test/auth-captcha-mock";
import { XEmailSignUp } from "./x-email-sign-up";

const emailStatus = vi.fn();
const sendVerificationOtp = vi.fn();
const signIn = vi.fn();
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
vi.mock("@/components/auth-captcha", () => import("@/test/auth-captcha-mock"));
vi.mock("@/lib/auth/auth.client", () => ({
  authClient: {
    signIn: { emailOtp: (...args: unknown[]) => signIn(...args) },
    $fetch: (...args: unknown[]) => emailStatus(...args),
    emailOtp: {
      sendVerificationOtp: (...args: unknown[]) => sendVerificationOtp(...args),
    },
  },
}));

async function submitEmail(exists: boolean) {
  emailStatus.mockResolvedValue({
    data: { exists, hasPassword: exists, captchaPass: CAPTCHA_PASS },
    error: null,
  });
  render(<XEmailSignUp attempt="x-attempt" />);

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

  it("automatically sends a captcha-protected link code and submits that attempt", async () => {
    signIn.mockResolvedValue({ error: { code: "INVALID_OTP" } });
    const user = userEvent.setup();
    render(
      <XEmailSignUp attempt="link-attempt" linkEmailHint="a…@example.com" />,
    );
    const field = await screen.findByRole("textbox", { name: "codeLabel" });
    await waitFor(() =>
      expect(sendVerificationOtp).toHaveBeenCalledWith({
        type: "sign-in",
        email: "a…@example.com",
        xLinkAttempt: "link-attempt",
        fetchOptions: captchaFetchOptions,
      }),
    );
    expect(sendVerificationOtp).toHaveBeenCalledOnce();
    expect(screen.getByText("linkReason")).toBeVisible();
    expect(emailStatus).not.toHaveBeenCalled();
    await user.type(field, "234567");
    await user.click(screen.getByRole("button", { name: "linkTitle" }));
    expect(signIn).toHaveBeenCalledWith({
      email: "a…@example.com",
      otp: "234567",
      xLinkAttempt: "link-attempt",
    });
    expect(await screen.findByText("invalid")).toBeVisible();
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
});
