import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  rememberAuthEmailHint,
  takeAuthEmailHint,
  takeSignUpHandover,
} from "@/lib/auth/auth-email-hint";
import { fireGTMEvent } from "@/lib/gtm-events";
import {
  CAPTCHA_PASS,
  captchaFetchOptions,
  captchaPassFetchOptions,
  requestCaptchaMock,
} from "@/test/auth-captcha-mock";

import AuthFlow from "./auth-flow";

const socialButtonsMock = vi.fn();
const signInFormMock = vi.fn();
const emailStatusMock = vi.fn();
const sendEmailCodeMock = vi.fn();
const signInEmailCodeMock = vi.fn();
const pushMock = vi.fn();

let mockSearchParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
  useSearchParams: () => mockSearchParams as unknown as URLSearchParams,
}));

vi.mock("next-intl", () => ({
  useTranslations: () => {
    const t = (key: string, values?: Record<string, string>) =>
      values ? `${key}:${Object.values(values).join(",")}` : key;
    t.has = () => true;
    return t;
  },
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn() },
}));

vi.mock("@/lib/auth/auth.client", () => ({
  authClient: {
    $fetch: (...args: unknown[]) => emailStatusMock(...args),
    emailOtp: {
      sendVerificationOtp: (...args: unknown[]) => sendEmailCodeMock(...args),
    },
    signIn: {
      emailOtp: (...args: unknown[]) => signInEmailCodeMock(...args),
    },
  },
}));

vi.mock("@vercel/analytics", () => ({ track: vi.fn() }));

vi.mock("@/components/auth-captcha", () => import("@/test/auth-captcha-mock"));

vi.mock("@/lib/gtm-events", () => ({
  fireGTMEvent: {
    viewLoginArea: vi.fn(),
    loginAreaFormStart: vi.fn(),
  },
}));

vi.mock("@/auth/components/social-buttons", () => ({
  __esModule: true,
  default: (props: unknown) => {
    socialButtonsMock(props);
    return <div data-testid="social-buttons" />;
  },
}));

vi.mock("@/auth/signin/components/form", () => ({
  __esModule: true,
  default: (props: { onPendingChange: (pending: boolean) => void }) => {
    signInFormMock(props);
    return <div data-testid="sign-in-form" />;
  },
}));

function emailField() {
  return screen.getByLabelText("label");
}

async function continueWith(
  user: ReturnType<typeof userEvent.setup>,
  email: string,
) {
  await user.type(emailField(), email);
  // A marked Continue reads its last-used label after its own.
  await user.click(screen.getByRole("button", { name: /^continueWithEmail/ }));
}

function detour() {
  return screen.getByTestId("email-step-detour");
}

describe("AuthFlow signIn", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    mockSearchParams = new URLSearchParams();
    emailStatusMock.mockResolvedValue({
      data: { exists: true, hasPassword: false, captchaPass: CAPTCHA_PASS },
      error: null,
    });
    sendEmailCodeMock.mockResolvedValue({
      data: { success: true },
      error: null,
    });
  });

  it("opens on the email beside the providers and the passkey", () => {
    render(<AuthFlow mode="signIn" lastUsedMethod={null} />);

    expect(emailField()).toHaveAttribute("autocomplete", "username webauthn");
    expect(screen.getByTestId("social-buttons")).toBeInTheDocument();
    expect(socialButtonsMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ showPasskey: true, lastUsedMethod: null }),
    );
    expect(screen.queryByTestId("sign-in-form")).not.toBeInTheDocument();
  });

  it("says so when the code sign-in removed the old sign-in methods", async () => {
    signInEmailCodeMock.mockResolvedValue({
      data: {
        token: "token",
        user: { id: "user-1" },
        signInMethodsRemoved: true,
      },
      error: null,
    });
    const user = userEvent.setup();
    render(<AuthFlow mode="signIn" lastUsedMethod={null} />);
    await continueWith(user, "ada@example.com");
    await waitFor(() => expect(signInFormMock).toHaveBeenCalled());

    const { emailCode } = signInFormMock.mock.lastCall?.[0];
    act(() => {
      void emailCode.signInWithCode("ada@example.com", "042917");
    });

    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      "SignInMethodsRemoved.title",
    );
  });

  it("checks the address and emails a code on Continue when no method is remembered", async () => {
    const user = userEvent.setup();
    render(<AuthFlow mode="signIn" lastUsedMethod={null} />);

    await continueWith(user, "ada@example.com");

    await waitFor(() => expect(signInFormMock).toHaveBeenCalled());
    expect(emailStatusMock).toHaveBeenCalledWith("/sign-up/email-status", {
      method: "POST",
      body: { email: "ada@example.com" },
      headers: captchaFetchOptions.headers,
    });
    expect(sendEmailCodeMock).toHaveBeenCalledWith({
      fetchOptions: captchaPassFetchOptions,
      email: "ada@example.com",
      type: "sign-in",
    });
    // The status check's pass covers the code; the visitor is checked once.
    expect(requestCaptchaMock).toHaveBeenCalledTimes(1);
    expect(signInFormMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        email: "ada@example.com",
        initialMethod: "code",
        emailCode: expect.objectContaining({ sentTo: "ada@example.com" }),
      }),
    );
    expect(screen.getByTestId("auth-email-chip")).toHaveTextContent(
      "ada@example.com",
    );
    expect(screen.queryByTestId("social-buttons")).not.toBeInTheDocument();
  });

  it("opens on the password without emailing a code when the password was used last", async () => {
    const user = userEvent.setup();
    render(<AuthFlow mode="signIn" lastUsedMethod="email" />);

    expect(screen.getByText("lastUsed")).toBeInTheDocument();
    await continueWith(user, "ada@example.com");

    await waitFor(() => expect(signInFormMock).toHaveBeenCalled());
    expect(sendEmailCodeMock).not.toHaveBeenCalled();
    expect(signInFormMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        initialMethod: "password",
        emailCode: expect.objectContaining({ sentTo: null }),
      }),
    );
  });

  // A code sign-in to an account whose address is unproven removes its
  // password, so a new browser asks for the password instead.
  it("opens on the password without emailing a code when the account has one", async () => {
    const user = userEvent.setup();
    emailStatusMock.mockResolvedValue({
      data: { exists: true, hasPassword: true, captchaPass: CAPTCHA_PASS },
      error: null,
    });
    render(<AuthFlow mode="signIn" lastUsedMethod={null} />);

    await continueWith(user, "ada@example.com");

    await waitFor(() => expect(signInFormMock).toHaveBeenCalled());
    expect(sendEmailCodeMock).not.toHaveBeenCalled();
    expect(signInFormMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        initialMethod: "password",
        emailCode: expect.objectContaining({ sentTo: null }),
      }),
    );
  });

  it("asks again after the address changes to one without a password", async () => {
    const user = userEvent.setup();
    emailStatusMock.mockResolvedValueOnce({
      data: { exists: true, hasPassword: true, captchaPass: CAPTCHA_PASS },
      error: null,
    });
    render(<AuthFlow mode="signIn" lastUsedMethod={null} />);
    await continueWith(user, "ada@example.com");
    await waitFor(() => expect(signInFormMock).toHaveBeenCalled());

    await user.click(screen.getByRole("button", { name: /changeEmail$/ }));
    await user.clear(emailField());
    await continueWith(user, "grace@example.com");

    await waitFor(() =>
      expect(signInFormMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          email: "grace@example.com",
          initialMethod: "code",
        }),
      ),
    );
    expect(sendEmailCodeMock).toHaveBeenCalledOnce();
  });

  // The cookie belongs to the browser, not the account: on a shared browser it
  // can name another person's code sign-in.
  it("opens on the password for an account with one, even when the code was used last", async () => {
    const user = userEvent.setup();
    emailStatusMock.mockResolvedValue({
      data: { exists: true, hasPassword: true, captchaPass: CAPTCHA_PASS },
      error: null,
    });
    render(<AuthFlow mode="signIn" lastUsedMethod="email-otp" />);

    await continueWith(user, "ada@example.com");

    await waitFor(() =>
      expect(signInFormMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ initialMethod: "password" }),
      ),
    );
    expect(sendEmailCodeMock).not.toHaveBeenCalled();
  });

  it("emails a code when the code was used last, and marks Continue", async () => {
    const user = userEvent.setup();
    render(<AuthFlow mode="signIn" lastUsedMethod="email-otp" />);

    expect(screen.getByText("lastUsed")).toBeInTheDocument();
    // Announced once, as part of the button's name; the pill is hidden.
    expect(
      screen.getByRole("button", { name: "continueWithEmail (lastUsed)" }),
    ).toBeInTheDocument();
    expect(screen.getByText("lastUsed")).toHaveAttribute("aria-hidden", "true");
    await continueWith(user, "ada@example.com");

    await waitFor(() =>
      expect(signInFormMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ initialMethod: "code" }),
      ),
    );
    expect(sendEmailCodeMock).toHaveBeenCalledOnce();
  });

  it("marks the provider used last, not Continue", async () => {
    const user = userEvent.setup();
    render(<AuthFlow mode="signIn" lastUsedMethod="google" />);

    expect(socialButtonsMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ lastUsedMethod: "google" }),
    );
    expect(screen.queryByText("lastUsed")).not.toBeInTheDocument();
    await continueWith(user, "ada@example.com");

    await waitFor(() =>
      expect(signInFormMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ initialMethod: "code" }),
      ),
    );
  });

  it("opens step 2 without a code when the code could not be sent", async () => {
    const user = userEvent.setup();
    sendEmailCodeMock.mockResolvedValue({
      data: null,
      error: { message: "Too many requests" },
    });
    render(<AuthFlow mode="signIn" lastUsedMethod={null} />);

    await continueWith(user, "ada@example.com");

    await waitFor(() => expect(signInFormMock).toHaveBeenCalled());
    expect(toast.error).toHaveBeenCalled();
    expect(signInFormMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        emailCode: expect.objectContaining({ sentTo: null }),
      }),
    );
  });

  it("offers sign-up instead of a code for an address without an account", async () => {
    const user = userEvent.setup();
    emailStatusMock.mockResolvedValue({
      data: { exists: false, captchaPass: CAPTCHA_PASS },
      error: null,
    });
    render(<AuthFlow mode="signIn" lastUsedMethod={null} />);

    await continueWith(user, "new@example.com");

    await waitFor(() => expect(detour()).toHaveAttribute("data-state", "open"));
    expect(screen.getByRole("status")).toHaveTextContent(
      "NoAccount.title. new@example.com. NoAccount.description",
    );
    expect(sendEmailCodeMock).not.toHaveBeenCalled();
    expect(signInFormMock).not.toHaveBeenCalled();
    expect(
      screen.getByRole("link", { name: "NoAccount.createAccount" }),
    ).toHaveAttribute("href", "/signup");
  });

  async function showCreateAccount(user: ReturnType<typeof userEvent.setup>) {
    emailStatusMock.mockResolvedValue({
      data: { exists: false, captchaPass: CAPTCHA_PASS },
      error: null,
    });
    render(<AuthFlow mode="signIn" lastUsedMethod={null} />);
    await continueWith(user, "new@example.com");
    const createAccount = await screen.findByRole("link", {
      name: "NoAccount.createAccount",
    });
    await waitFor(() => expect(createAccount).toHaveFocus());
    // Past the guard against the second click of a double-click.
    await new Promise((resolve) => setTimeout(resolve, 450));
    sendEmailCodeMock.mockClear();
    return createAccount;
  }

  it("emails the sign-up code from Create account, then opens sign-up on step 2", async () => {
    const user = userEvent.setup();
    const createAccount = await showCreateAccount(user);
    let finishSend!: (result: { data: unknown; error: null }) => void;
    sendEmailCodeMock.mockReturnValueOnce(
      new Promise((resolve) => {
        finishSend = resolve;
      }),
    );

    await user.click(createAccount);

    await waitFor(() =>
      expect(sendEmailCodeMock).toHaveBeenCalledWith({
        fetchOptions: captchaPassFetchOptions,
        email: "new@example.com",
        type: "sign-in",
      }),
    );
    expect(createAccount).toHaveAttribute("aria-busy", "true");
    expect(pushMock).not.toHaveBeenCalled();
    expect(emailField()).toBeEnabled();
    expect(lastSocialProps().disabled).toBe(true);

    await act(async () => {
      finishSend({ data: { success: true }, error: null });
    });

    expect(pushMock).toHaveBeenCalledWith("/signup");
    // Preparing the code is abortable; the dispatched navigation is not.
    expect(emailField()).toBeDisabled();
    expect(lastSocialProps().disabled).toBe(true);
    await user.type(emailField(), ".uk");
    expect(emailField()).toHaveValue("new@example.com");
    expect(lastSocialProps().disabled).toBe(true);
    expect(takeSignUpHandover()).toEqual({
      email: "new@example.com",
      codeSentAt: expect.any(Number),
    });
  });

  it("still opens sign-up on step 2 when the code could not be sent", async () => {
    const user = userEvent.setup();
    const createAccount = await showCreateAccount(user);
    sendEmailCodeMock.mockResolvedValueOnce({
      data: null,
      error: { message: "Too many requests", status: 429 },
    });

    await user.click(createAccount);

    await waitFor(() => expect(pushMock).toHaveBeenCalledWith("/signup"));
    expect(takeSignUpHandover()).toEqual({
      email: "new@example.com",
      codeSentAt: null,
    });
  });

  it("sends nothing for a Create account click that opens another tab", async () => {
    const user = userEvent.setup();
    const createAccount = await showCreateAccount(user);

    fireEvent.click(createAccount, { metaKey: true });

    expect(sendEmailCodeMock).not.toHaveBeenCalled();
    expect(pushMock).not.toHaveBeenCalled();
    expect(takeAuthEmailHint()).toBeNull();
  });

  it("stays when the address is edited while the code is on its way", async () => {
    const user = userEvent.setup();
    const createAccount = await showCreateAccount(user);
    let finishSend!: (result: { data: unknown; error: null }) => void;
    sendEmailCodeMock.mockReturnValueOnce(
      new Promise((resolve) => {
        finishSend = resolve;
      }),
    );
    await user.click(createAccount);
    await waitFor(() => expect(sendEmailCodeMock).toHaveBeenCalled());

    fireEvent.change(emailField(), { target: { value: "bob@example.com" } });
    await act(async () => {
      finishSend({ data: { success: true }, error: null });
    });

    expect(pushMock).not.toHaveBeenCalled();
    expect(takeSignUpHandover()).toBeNull();
  });

  it("keeps a newer detour locked when an older cancelled send finishes", async () => {
    const user = userEvent.setup();
    const createAccount = await showCreateAccount(user);
    let finishFirst!: (result: { data: unknown; error: null }) => void;
    let finishSecond!: (result: { data: unknown; error: null }) => void;
    sendEmailCodeMock
      .mockReturnValueOnce(new Promise((resolve) => (finishFirst = resolve)))
      .mockReturnValueOnce(new Promise((resolve) => (finishSecond = resolve)));

    await user.click(createAccount);
    expect(lastSocialProps().disabled).toBe(true);
    await user.clear(emailField());
    await continueWith(user, "bob@example.com");
    await waitFor(() => expect(detour()).toHaveAttribute("data-state", "open"));
    await new Promise((resolve) => setTimeout(resolve, 450));
    await user.click(createAccount);
    expect(sendEmailCodeMock).toHaveBeenCalledTimes(2);
    expect(lastSocialProps().disabled).toBe(true);

    await act(async () => {
      finishFirst({ data: { success: true }, error: null });
    });
    expect(pushMock).not.toHaveBeenCalled();
    expect(lastSocialProps().disabled).toBe(true);
    expect(createAccount).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      finishSecond({ data: { success: true }, error: null });
    });
    expect(pushMock).toHaveBeenCalledWith("/signup");
    expect(lastSocialProps().disabled).toBe(true);
    expect(emailField()).toBeDisabled();
  });

  it("carries the OAuth request to sign-up", async () => {
    const user = userEvent.setup();
    mockSearchParams = new URLSearchParams({
      client_id: "cmo",
      exp: "1772367377",
      sig: "signed-value",
    });
    emailStatusMock.mockResolvedValue({
      data: { exists: false, captchaPass: CAPTCHA_PASS },
      error: null,
    });
    render(<AuthFlow mode="signIn" lastUsedMethod={null} />);

    expect(screen.getByRole("link", { name: "Register.link" })).toHaveAttribute(
      "href",
      "/signup?client_id=cmo&exp=1772367377&sig=signed-value",
    );
    await continueWith(user, "new@example.com");

    expect(
      await screen.findByRole("link", { name: "NoAccount.createAccount" }),
    ).toHaveAttribute(
      "href",
      "/signup?client_id=cmo&exp=1772367377&sig=signed-value",
    );
  });

  it("sends the Apple app's sign-up to the website in a new window", async () => {
    const user = userEvent.setup();
    // As Core's authorize redirect signs it: every parameter named in ba_param.
    mockSearchParams = new URLSearchParams([
      ["client_id", "apple"],
      ["redirect_uri", "https://app.sokosumi.com/auth/apple/callback"],
      ["exp", "1772367377"],
      ["ba_param", "client_id"],
      ["ba_param", "redirect_uri"],
      ["ba_param", "exp"],
      ["sig", "signed-value"],
    ]);
    emailStatusMock.mockResolvedValue({
      data: { exists: false, captchaPass: CAPTCHA_PASS },
      error: null,
    });
    render(<AuthFlow mode="signIn" lastUsedMethod={null} />);

    const register = screen.getByRole("link", {
      name: "RegisterOnWebsite.link",
    });
    expect(register).toHaveAttribute("href", "/signup");
    expect(register).toHaveAttribute("target", "_blank");
    expect(screen.getByText("RegisterOnWebsite.message")).toBeInTheDocument();

    await continueWith(user, "new@example.com");
    const createAccount = await screen.findByRole("link", {
      name: "NoAccountOnWebsite.createAccount",
    });
    expect(createAccount).toHaveAttribute("href", "/signup");
    expect(createAccount).toHaveAttribute("target", "_blank");
    expect(detour()).toHaveTextContent("NoAccountOnWebsite.description");
    // Create account is the one way on; the line below would repeat it.
    expect(
      screen.queryByRole("link", { name: "RegisterOnWebsite.link" }),
    ).not.toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 450));
    sendEmailCodeMock.mockClear();
    // After the page's own handler: jsdom would load the new window's page.
    document.addEventListener("click", (event) => event.preventDefault(), {
      once: true,
    });

    await user.click(createAccount);

    expect(sendEmailCodeMock).not.toHaveBeenCalled();
    expect(pushMock).not.toHaveBeenCalled();
    expect(createAccount).not.toHaveAttribute("aria-busy", "true");
    expect(emailField()).toBeEnabled();
  });

  // A provider sign-in leaves the page; it comes back to the request.
  it("sends the provider buttons back to the OAuth request", () => {
    mockSearchParams = new URLSearchParams({
      client_id: "cmo",
      exp: "1772367377",
      sig: "signed-value",
    });

    render(<AuthFlow mode="signIn" lastUsedMethod={null} />);

    expect(socialButtonsMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        returnUrl: "/signin?client_id=cmo&exp=1772367377&sig=signed-value",
      }),
    );
  });

  // Password stays on the page, then leaves for the same request.
  it("sends a password sign-in back to the OAuth request", async () => {
    const user = userEvent.setup();
    mockSearchParams = new URLSearchParams({
      client_id: "cmo",
      exp: "1772367377",
      sig: "signed-value",
    });
    render(<AuthFlow mode="signIn" lastUsedMethod="email" />);

    await continueWith(user, "ada@example.com");

    await waitFor(() =>
      expect(signInFormMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          returnUrl: "/signin?client_id=cmo&exp=1772367377&sig=signed-value",
        }),
      ),
    );
  });

  it("says to start again when the OAuth request expired before the first step", async () => {
    const user = userEvent.setup();
    emailStatusMock.mockResolvedValue({
      data: null,
      error: { status: 400, error: "invalid_signature" },
    });
    render(<AuthFlow mode="signIn" lastUsedMethod={null} />);

    await continueWith(user, "ada@example.com");

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("errorDescription"),
    );
    expect(signInFormMock).not.toHaveBeenCalled();
  });

  it("asks Core nothing when the security check is cancelled", async () => {
    const user = userEvent.setup();
    requestCaptchaMock.mockResolvedValue(null);
    render(<AuthFlow mode="signIn" lastUsedMethod={null} />);

    await continueWith(user, "ada@example.com");

    expect(emailStatusMock).not.toHaveBeenCalled();
    expect(signInFormMock).not.toHaveBeenCalled();
  });

  it("returns to the email step with the address kept and focused", async () => {
    const user = userEvent.setup();
    render(<AuthFlow mode="signIn" lastUsedMethod={null} />);
    await continueWith(user, "ada@example.com");
    await waitFor(() => expect(signInFormMock).toHaveBeenCalled());

    await user.click(screen.getByRole("button", { name: /changeEmail$/ }));

    expect(emailField()).toHaveValue("ada@example.com");
    await waitFor(() => expect(emailField()).toHaveFocus());
    expect(screen.getByTestId("social-buttons")).toBeInTheDocument();
  });

  it("locks an invitation's email on both steps", async () => {
    const user = userEvent.setup();
    render(
      <AuthFlow
        mode="signIn"
        lastUsedMethod={null}
        prefilledEmail="invited@example.com"
      />,
    );

    expect(emailField()).toHaveValue("invited@example.com");
    expect(emailField()).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "continueWithEmail" }));

    await waitFor(() => expect(signInFormMock).toHaveBeenCalled());
    expect(
      screen.queryByRole("button", { name: /changeEmail$/ }),
    ).not.toBeInTheDocument();
  });

  it("starts from the email sign-up handed over, editable", async () => {
    rememberAuthEmailHint("ada@example.com");

    render(<AuthFlow mode="signIn" lastUsedMethod={null} />);

    await waitFor(() => expect(emailField()).toHaveValue("ada@example.com"));
    expect(emailField()).toBeEnabled();
    expect(takeAuthEmailHint()).toBeNull();
  });

  it("keeps a locked invitation email over a handed-over one", () => {
    rememberAuthEmailHint("ada@example.com");

    render(
      <AuthFlow
        mode="signIn"
        lastUsedMethod={null}
        prefilledEmail="invited@example.com"
      />,
    );

    expect(emailField()).toHaveValue("invited@example.com");
  });

  it("retains the one-time hint in Strict Mode", async () => {
    rememberAuthEmailHint("ada@example.com");

    render(
      <StrictMode>
        <AuthFlow mode="signIn" lastUsedMethod={null} />
      </StrictMode>,
    );

    await waitFor(() => expect(emailField()).toHaveValue("ada@example.com"));
    expect(takeAuthEmailHint()).toBeNull();
  });

  describe("Register link", () => {
    function register() {
      return screen.getByRole("link", { name: "Register.link" });
    }

    it("is a target at least 24px tall", () => {
      render(<AuthFlow mode="signIn" lastUsedMethod={null} />);

      // WCAG 2.5.8: a bare text-sm link is 20px tall on a phone.
      expect(register()).toHaveClass("min-h-6");
    });

    it("hands the typed email to sign-up instead of putting it in the link", async () => {
      const user = userEvent.setup();
      mockSearchParams = new URLSearchParams({ returnUrl: "/agents" });
      render(<AuthFlow mode="signIn" lastUsedMethod={null} />);

      await user.type(emailField(), "ada@exmaple.com");
      // A query email is an invitation's fixed address.
      expect(register()).toHaveAttribute("href", "/signup?returnUrl=%2Fagents");

      fireEvent.click(register());

      expect(takeAuthEmailHint()).toBe("ada@exmaple.com");
    });

    it("leaves no email behind when sign-up opens in another tab", async () => {
      const user = userEvent.setup();
      render(<AuthFlow mode="signIn" lastUsedMethod={null} />);
      await user.type(emailField(), "ada@example.com");

      // The other tab cannot read this tab's hint, so this tab would show it
      // on its next sign-in or sign-up instead.
      fireEvent.click(register(), { metaKey: true });

      expect(takeAuthEmailHint()).toBeNull();
    });

    it("clears an old hint on a middle click", () => {
      render(<AuthFlow mode="signIn" lastUsedMethod={null} />);
      rememberAuthEmailHint("stale@example.com");

      fireEvent(
        register(),
        new MouseEvent("auxclick", { bubbles: true, button: 1 }),
      );

      expect(takeAuthEmailHint()).toBeNull();
    });

    it("keeps an invitation, not its address, on the links to sign-up", async () => {
      const user = userEvent.setup();
      emailStatusMock.mockResolvedValue({
        data: { exists: false, captchaPass: CAPTCHA_PASS },
        error: null,
      });
      mockSearchParams = new URLSearchParams({
        returnUrl: "/accept-invitation/inv_1",
        invitationId: "inv_1",
      });
      render(
        <AuthFlow
          mode="signIn"
          lastUsedMethod={null}
          prefilledEmail="invited@example.com"
          invitationId="inv_1"
        />,
      );
      const href =
        "/signup?returnUrl=%2Faccept-invitation%2Finv_1&invitationId=inv_1";

      expect(register()).toHaveAttribute("href", href);
      fireEvent.click(register());
      expect(takeAuthEmailHint()).toBeNull();

      await user.click(
        screen.getByRole("button", { name: "continueWithEmail" }),
      );
      expect(
        await screen.findByRole("link", { name: "NoAccount.createAccount" }),
      ).toHaveAttribute("href", href);
    });

    it("hides while the no-account notice offers Create account, and returns on an edit", async () => {
      const user = userEvent.setup();
      emailStatusMock.mockResolvedValue({
        data: { exists: false, captchaPass: CAPTCHA_PASS },
        error: null,
      });
      render(<AuthFlow mode="signIn" lastUsedMethod={null} />);

      await continueWith(user, "new@example.com");
      await waitFor(() =>
        expect(detour()).toHaveAttribute("data-state", "open"),
      );

      expect(
        screen.queryByRole("link", { name: "Register.link" }),
      ).not.toBeInTheDocument();
      expect(screen.queryByText("Register.message")).not.toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: "NoAccount.createAccount" }),
      ).toBeInTheDocument();

      await user.type(emailField(), "x");

      expect(detour()).toHaveAttribute("data-state", "closed");
      expect(register()).toBeInTheDocument();
    });

    it("hands a locked email without an invitation to sign-up as a starting value", () => {
      render(
        <AuthFlow
          mode="signIn"
          lastUsedMethod={null}
          prefilledEmail="invited@example.com"
        />,
      );

      expect(register()).toHaveAttribute("href", "/signup");
      fireEvent.click(register());

      expect(takeAuthEmailHint()).toBe("invited@example.com");
    });
  });

  it("counts the login view once and the form start once", async () => {
    const user = userEvent.setup();
    render(<AuthFlow mode="signIn" lastUsedMethod={null} />);

    await continueWith(user, "ada@example.com");
    await waitFor(() => expect(signInFormMock).toHaveBeenCalled());

    expect(fireGTMEvent.viewLoginArea).toHaveBeenCalledOnce();
    expect(fireGTMEvent.loginAreaFormStart).toHaveBeenCalledOnce();
  });

  it("shows the notice on the email step and the page's children on both", async () => {
    const user = userEvent.setup();
    render(
      <AuthFlow
        mode="signIn"
        lastUsedMethod={null}
        notice={<p>why-you-are-back</p>}
      >
        <p>terms</p>
      </AuthFlow>,
    );

    expect(screen.getByText("why-you-are-back")).toBeInTheDocument();
    expect(screen.getByText("terms")).toBeInTheDocument();
    await continueWith(user, "ada@example.com");
    await waitFor(() => expect(signInFormMock).toHaveBeenCalled());

    expect(screen.queryByText("why-you-are-back")).not.toBeInTheDocument();
    expect(screen.getByText("terms")).toBeInTheDocument();
  });

  function lastSocialProps() {
    return socialButtonsMock.mock.lastCall?.[0] as {
      disabled: boolean;
      onPendingChange: (pending: boolean) => void;
    };
  }

  it("holds the providers while Continue checks the address", async () => {
    const user = userEvent.setup();
    let answer: (value: unknown) => void = () => {};
    emailStatusMock.mockReturnValue(
      new Promise((resolve) => (answer = resolve)),
    );
    render(<AuthFlow mode="signIn" lastUsedMethod={null} />);
    expect(lastSocialProps().disabled).toBe(false);

    await continueWith(user, "ada@example.com");
    expect(lastSocialProps().disabled).toBe(true);

    await act(async () =>
      answer({ data: null, error: { message: "Core is down" } }),
    );
    expect(lastSocialProps().disabled).toBe(false);
  });

  it("frees the providers again when the person changes the address", async () => {
    const user = userEvent.setup();
    render(<AuthFlow mode="signIn" lastUsedMethod={null} />);

    await continueWith(user, "ada@example.com");
    await waitFor(() => expect(signInFormMock).toHaveBeenCalled());
    socialButtonsMock.mockClear();
    await user.click(screen.getByRole("button", { name: /changeEmail$/ }));

    expect(socialButtonsMock).toHaveBeenCalled();
    for (const [props] of socialButtonsMock.mock.calls) {
      expect((props as { disabled: boolean }).disabled).toBe(false);
    }
  });

  it("holds the email while a provider sign-in starts", async () => {
    const user = userEvent.setup();
    render(<AuthFlow mode="signIn" lastUsedMethod={null} />);
    await user.type(emailField(), "ada@example.com");
    const continueButton = screen.getByRole("button", {
      name: "continueWithEmail",
    });

    act(() => lastSocialProps().onPendingChange(true));

    expect(continueButton).toBeDisabled();
    expect(emailField()).toBeDisabled();
    // Enter in the field would submit; nothing may reach Core or send a code.
    fireEvent.submit(emailField().closest("form") as HTMLFormElement);
    await act(async () => {});
    expect(emailStatusMock).not.toHaveBeenCalled();
    expect(sendEmailCodeMock).not.toHaveBeenCalled();

    act(() => lastSocialProps().onPendingChange(false));
    expect(continueButton).toBeEnabled();
    expect(emailField()).toBeEnabled();
  });
});
