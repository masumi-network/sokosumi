import { beforeEach, expect, it, vi } from "vitest";

import { SignInProblem } from "../../components/sign-in-problem";
import { CMO_SIGN_IN_ERROR } from "../../lib/sign-in-errors";

const getSession = vi.fn();

let cookie = "";

vi.mock("next/headers", () => ({
  headers: async () => new Headers(cookie ? { cookie } : {}),
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
}));

vi.mock("../../lib/auth", () => ({
  getAuth: () => ({ api: { getSession } }),
}));

vi.mock("../actions", () => ({ signIn: vi.fn() }));

const { default: LoginPage, metadata } = await import("./page");

function render(error?: string | string[], retried?: string) {
  return LoginPage({ searchParams: Promise.resolve({ error, retried }) });
}

beforeEach(() => {
  cookie = "";
  getSession.mockReset();
  getSession.mockResolvedValue(null);
});

it("shows the error a sign in sent back", async () => {
  const page = await render("access_denied");

  expect(page.type).toBe(SignInProblem);
  expect(page.props).toMatchObject({ error: "access_denied" });
});

// A second Sign in replaced the first one's state cookie. The person is
// signed in to Sokosumi by now, so one more try brings them straight in.
it.each(["state_mismatch", "state_invalid", "state_not_found"])(
  "starts a sign in that lost its state again (%s)",
  async (error) => {
    await expect(render(error)).rejects.toThrow("redirect /signin?retry=1");
  },
);

it("shows a lost state once the second try failed too", async () => {
  cookie = "cmo-sign-in-retried=1";

  const page = await render("state_mismatch");

  expect(page.type).toBe(SignInProblem);
  expect(page.props).toMatchObject({ error: "state_mismatch" });
});

it("shows a lost state to a browser that did not keep the retry marker", async () => {
  const page = await render("state_mismatch", "1");

  expect(page.type).toBe(SignInProblem);
});

it("goes straight on to Sokosumi's Log in without an error", async () => {
  await expect(render()).rejects.toThrow("redirect /signin");
});

it("sends a signed-in person home", async () => {
  getSession.mockResolvedValue({ user: { email: "ada@example.com" } });

  await expect(render("state_mismatch")).rejects.toThrow("redirect /");
});

it("asks a person Core no longer accepts to sign in again", async () => {
  getSession.mockResolvedValue({ user: { email: "ada@example.com" } });

  const page = await render(CMO_SIGN_IN_ERROR.signedOut);

  expect(page.type).toBe(SignInProblem);
  expect(page.props).toMatchObject({ error: CMO_SIGN_IN_ERROR.signedOut });
});

it("stays out of search while it is unlinked", () => {
  expect(metadata.robots).toEqual({ index: false, follow: false });
});
