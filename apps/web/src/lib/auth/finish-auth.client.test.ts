import { EMAIL_CODE_SIGN_IN_CREATED_ACCOUNT } from "@sokosumi/utils";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { finishAuthInPlace } from "./finish-auth.client";

const mockWaitForAuthSession = vi.fn();
const mockSignInEvent = vi.fn();
const mockSignUpEvent = vi.fn();
const mockLocationReplace = vi.fn();

vi.mock("@/lib/auth/auth.client", () => ({
  authClient: { getSession: vi.fn() },
}));

vi.mock("@/lib/auth/auth.utils", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/auth.utils")>(
    "@/lib/auth/auth.utils",
  );
  return {
    ...actual,
    waitForAuthSession: (...args: unknown[]) => mockWaitForAuthSession(...args),
  };
});

vi.mock("@/lib/gtm-events", () => ({
  fireGTMEvent: {
    signIn: (...args: unknown[]) => mockSignInEvent(...args),
    signUp: (...args: unknown[]) => mockSignUpEvent(...args),
  },
}));

vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn() }));

describe("finishAuthInPlace", () => {
  const originalLocation = window.location;

  beforeAll(() => {
    Object.defineProperty(window, "location", {
      configurable: true,
      value: {
        origin: "http://localhost",
        replace: (...args: unknown[]) => mockLocationReplace(...args),
      } as unknown as Location,
    });
  });

  afterAll(() => {
    Object.defineProperty(window, "location", {
      configurable: true,
      value: originalLocation,
    });
  });

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("counts the login and leaves for the return URL once a session exists", async () => {
    mockWaitForAuthSession.mockResolvedValue({ id: "session-1" });

    await finishAuthInPlace({
      eventType: "signIn",
      provider: "credential",
      returnUrl: "/chat",
      result: {},
    });

    expect(mockSignInEvent).toHaveBeenCalledWith("credential");
    expect(mockLocationReplace).toHaveBeenCalledWith("/chat");
  });

  it("still leaves for the app without counting a login when no session appears", async () => {
    mockWaitForAuthSession.mockResolvedValue(null);

    await finishAuthInPlace({
      eventType: "signIn",
      provider: "passkey",
      returnUrl: undefined,
      result: {},
    });

    expect(mockSignInEvent).not.toHaveBeenCalled();
    expect(mockLocationReplace).toHaveBeenCalledWith("/");
  });

  it("counts a signup with the sign_up event, not login", async () => {
    mockWaitForAuthSession.mockResolvedValue({ id: "session-1" });

    await finishAuthInPlace({
      eventType: "signUp",
      provider: "credential",
      returnUrl: "/",
      result: {},
    });

    expect(mockSignUpEvent).toHaveBeenCalledWith("credential");
    expect(mockSignInEvent).not.toHaveBeenCalled();
  });

  it("leaves the navigation to the OAuth provider's answer and counts at once", async () => {
    const order: string[] = [];
    mockSignUpEvent.mockImplementation(() => order.push("counted"));
    const beforeLeaving = vi.fn(async () => {
      order.push("before leaving");
    });

    // Better Auth's client is already on its way to this address.
    await finishAuthInPlace({
      eventType: "signUp",
      provider: "credential",
      returnUrl: "/signin?client_id=cmo&sig=signed",
      result: {
        redirect: true,
        url: "https://app.cmo.xyz/api/auth/callback/sokosumi?code=abc",
      },
      beforeLeaving,
    });

    // The provider only answers once a session exists, and the page is
    // unloading: waiting for the session would lose the event.
    expect(order).toEqual(["counted", "before leaving"]);
    expect(mockSignUpEvent).toHaveBeenCalledWith("credential");
    expect(mockWaitForAuthSession).not.toHaveBeenCalled();
    expect(mockLocationReplace).not.toHaveBeenCalled();
  });

  it("finishes the work that must precede leaving before it navigates", async () => {
    const order: string[] = [];
    mockWaitForAuthSession.mockResolvedValue({ id: "session-1" });
    mockLocationReplace.mockImplementation(() => order.push("navigated"));

    await finishAuthInPlace({
      eventType: "signUp",
      provider: "credential",
      returnUrl: "/",
      result: {},
      beforeLeaving: async () => {
        order.push("before leaving");
      },
    });

    expect(order).toEqual(["before leaving", "navigated"]);
  });

  it("sends an account Core created, with no return URL, straight to setup", async () => {
    mockWaitForAuthSession.mockResolvedValue({ id: "session-1" });

    await finishAuthInPlace({
      eventType: "signUp",
      provider: "email-otp",
      returnUrl: undefined,
      result: { [EMAIL_CODE_SIGN_IN_CREATED_ACCOUNT]: true },
    });

    expect(mockLocationReplace).toHaveBeenCalledWith("/setup");
  });

  it("sends an existing account Register signed in with a code Home", async () => {
    mockWaitForAuthSession.mockResolvedValue({ id: "session-1" });

    await finishAuthInPlace({
      eventType: "signUp",
      provider: "email-otp",
      returnUrl: undefined,
      result: { user: { id: "user-1" } },
    });

    expect(mockLocationReplace).toHaveBeenCalledWith("/");
  });

  it("keeps an explicit Home return URL for a new account", async () => {
    mockWaitForAuthSession.mockResolvedValue({ id: "session-1" });

    await finishAuthInPlace({
      eventType: "signUp",
      provider: "email-otp",
      returnUrl: "/",
      result: { [EMAIL_CODE_SIGN_IN_CREATED_ACCOUNT]: true },
    });

    expect(mockLocationReplace).toHaveBeenCalledWith("/");
  });

  it("keeps a new account's own return URL", async () => {
    mockWaitForAuthSession.mockResolvedValue({ id: "session-1" });

    await finishAuthInPlace({
      eventType: "signUp",
      provider: "email-otp",
      returnUrl: "/chat/join/abc",
      result: { [EMAIL_CODE_SIGN_IN_CREATED_ACCOUNT]: true },
    });

    expect(mockLocationReplace).toHaveBeenCalledWith("/chat/join/abc");
  });

  it("never navigates off-origin", async () => {
    mockWaitForAuthSession.mockResolvedValue({ id: "session-1" });

    await finishAuthInPlace({
      eventType: "signIn",
      provider: "credential",
      returnUrl: "https://evil.example/phish",
      result: {},
    });

    expect(mockLocationReplace).toHaveBeenCalledWith("/");
  });
});
