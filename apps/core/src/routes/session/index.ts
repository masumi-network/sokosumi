import { createHash } from "node:crypto";
import { createAuthEndpoint } from "better-auth/api";
import { Hono } from "hono";

import { tooManyRequests } from "@/helpers/error";
import { auth } from "@/lib/auth";
import { incrementRedisRateLimit } from "@/lib/redis-rate-limit";
import type { AuthEnv } from "@/middleware/auth";

/**
 * Reads one session may make per minute. Web reads the session up to twice per
 * request (the app frame and the private caches), and link prefetches are
 * requests too: a page with 30 prefetched links costs about 70 reads, so ten
 * such tabs opened at once stay near 700. An address gets 600 a minute on
 * `/auth/get-session`.
 */
export const SESSION_READS_PER_MINUTE = 1_200;
const SESSION_READ_WINDOW_SECONDS = 60;

// Better Auth's own cookie check, so this and `getSession` always agree on
// which token a request carries. Verifies the signature only; no database read.
const readSessionToken = createAuthEndpoint({ method: "GET" }, async (ctx) => {
  const { authCookies, secret } = await auth.$context;
  return await ctx.getSignedCookie(authCookies.sessionToken.name, secret);
});

/** Counts per session, never per address. Fails open without Redis. */
async function isOverSessionReadLimit(headers: Headers): Promise<boolean> {
  const token = await readSessionToken({ headers });
  if (!token) return false;
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const count = await incrementRedisRateLimit(
    `auth:session-read:${auth.options.advanced?.cookiePrefix}:${tokenHash}`,
    SESSION_READ_WINDOW_SECONDS,
  );
  return typeof count === "number" && count > SESSION_READS_PER_MINUTE;
}

const app = new Hono<Pick<AuthEnv, "Variables">>();

// Same contract as `GET /auth/get-session`, for Web's server, which reads the
// session for many visitors from one address. A direct API call runs Better
// Auth's hooks but not its HTTP router, where the per-address limits live.
app.get("/", async (c) => {
  const { headers } = c.req.raw;
  if (await isOverSessionReadLimit(headers)) {
    // Request logging would otherwise read the session to name the user.
    c.set("sessionLookup", Promise.resolve(null));
    throw tooManyRequests("Too many session reads. Try again later.", {
      retryAfterSeconds: SESSION_READ_WINDOW_SECONDS,
    });
  }

  const response = auth.api.getSession({
    headers,
    // A repeated option is an array, as in Better Auth's HTTP router.
    query: Object.fromEntries(
      Object.entries(c.req.queries()).map(([key, values]) => [
        key,
        values?.length === 1 ? values[0] : values,
      ]),
    ),
    asResponse: true,
  });
  // Request logging identifies the user from this result; without it, it would
  // read the session a second time.
  c.set(
    "sessionLookup",
    response.then(
      (result) => (result.ok ? result.clone().json() : null),
      () => null,
    ),
  );
  return await response;
});

export default app;
