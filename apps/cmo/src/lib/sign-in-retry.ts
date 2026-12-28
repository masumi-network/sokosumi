import { parseCookies } from "better-auth/cookies";

/**
 * One automatic second sign in after a callback lost its state. The browser
 * keeps one state cookie, so a second Sign in (another tab, the link again)
 * replaces the first one's state and the first callback is refused. By then
 * the person is signed in to Sokosumi, so a fresh sign in goes straight
 * through. This cookie marks that the second try was spent; without it a
 * browser that drops cookies would circle through Sokosumi without end.
 */
export const SIGN_IN_RETRIED_COOKIE = "cmo-sign-in-retried";

/** Long enough for the round trip through Sokosumi, no longer. */
const SIGN_IN_RETRIED_MAX_AGE = 120;

/** Where `/login` sends a state failure that has not been retried yet. */
export const SIGN_IN_RETRY_PATH = "/signin?retry=1";

/** Where the retry ends when the browser did not keep the marker cookie. */
const RETRY_REFUSED_PATH = "/login?error=state_mismatch&retried=1";

export function signInWasRetried(headers: Headers): boolean {
  return parseCookies(headers.get("cookie") ?? "").has(SIGN_IN_RETRIED_COOKIE);
}

function redirectTo(location: string, setCookie?: string): Response {
  const headers = new Headers({ location, "cache-control": "no-store" });
  if (setCookie) headers.set("set-cookie", setCookie);
  return new Response(null, { status: 302, headers });
}

/**
 * The retry's two steps on `/signin`, or null for an ordinary sign in.
 * Step 1 sets the marker cookie and step 2 starts the sign in only when the
 * browser sent it back.
 */
export function signInRetryStep(request: Request): Response | null {
  const url = new URL(request.url);
  const step = url.searchParams.get("retry");
  if (step === "1") {
    const secure =
      process.env.NODE_ENV === "production" || url.protocol === "https:";
    return redirectTo(
      "/signin?retry=2",
      [
        `${SIGN_IN_RETRIED_COOKIE}=1`,
        "Path=/",
        "HttpOnly",
        "SameSite=Lax",
        `Max-Age=${SIGN_IN_RETRIED_MAX_AGE}`,
        ...(secure ? ["Secure"] : []),
      ].join("; "),
    );
  }
  if (step === "2" && !signInWasRetried(request.headers)) {
    return redirectTo(RETRY_REFUSED_PATH);
  }
  return null;
}
