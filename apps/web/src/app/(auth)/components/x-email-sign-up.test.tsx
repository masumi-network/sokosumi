import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CAPTCHA_PASS } from "@/test/auth-captcha-mock";
import { XEmailSignUp } from "./x-email-sign-up";

const emailStatus = vi.fn();
const sendVerificationOtp = vi.fn();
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
