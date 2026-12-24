import { Hono } from "hono";

import { auth } from "@/lib/auth";
import type { AuthEnv } from "@/middleware/auth";

const app = new Hono<Pick<AuthEnv, "Variables">>();

// Same contract as `GET /auth/get-session`, for Web's server, which reads the
// session for many visitors from one address. A direct API call runs Better
// Auth's hooks but not its HTTP router, where the per-address limits live.
app.get("/", async (c) => {
  const response = auth.api.getSession({
    headers: c.req.raw.headers,
    query: c.req.query(),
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
