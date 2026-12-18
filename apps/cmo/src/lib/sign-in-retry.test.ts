import { describe, expect, it } from "vitest";

import { signInRetryStep, signInWasRetried } from "./sign-in-retry";

const CMO = "https://app.cmo.xyz";

function get(path: string, cookie?: string): Request {
  return new Request(`${CMO}${path}`, {
    headers: cookie ? { cookie } : {},
  });
}

describe("sign-in retry", () => {
  it("leaves an ordinary sign in alone", () => {
    expect(signInRetryStep(get("/signin"))).toBeNull();
    expect(signInRetryStep(get("/signin?url=nmkr.io"))).toBeNull();
  });

  it("marks the retry as spent before it starts", () => {
    const response = signInRetryStep(get("/signin?retry=1"));

    expect(response?.status).toBe(302);
    expect(response?.headers.get("location")).toBe("/signin?retry=2");
    expect(response?.headers.get("cache-control")).toBe("no-store");
    const cookie = response?.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^cmo-sign-in-retried=1; /);
    for (const attribute of [
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      "Max-Age=120",
      "Secure",
    ]) {
      expect(cookie).toContain(attribute);
    }
  });

  it("starts the sign in once the browser sent the marker back", () => {
    const request = get("/signin?retry=2", "cmo-sign-in-retried=1");

    expect(signInWasRetried(request.headers)).toBe(true);
    expect(signInRetryStep(request)).toBeNull();
  });

  // Without the marker nothing would stop the next failure from retrying
  // again, through Sokosumi and back, without end.
  it("stops when the browser did not keep the marker", () => {
    const response = signInRetryStep(get("/signin?retry=2"));

    expect(response?.status).toBe(302);
    expect(response?.headers.get("location")).toBe(
      "/login?error=state_mismatch&retried=1",
    );
    expect(response?.headers.has("set-cookie")).toBe(false);
  });
});
