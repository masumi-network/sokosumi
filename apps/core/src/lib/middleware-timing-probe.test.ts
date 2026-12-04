import { Hono } from "hono";
import { expect, it } from "vitest";

import type { EnvVariables } from "@/lib/hono";

import {
  recordProbeStatement,
  startMiddlewareTimingProbe,
  timeProbeMiddleware,
  timeProbeStage,
} from "./middleware-timing-probe";

it("attributes overlapping requests' statements to their own stages", async () => {
  const app = new Hono<EnvVariables>();
  app.use(
    startMiddlewareTimingProbe(
      "postgresql://db.example.eu-central-1.aws.neon.tech/sokosumi",
    ),
  );
  app.use(
    timeProbeMiddleware<EnvVariables>("auth", async (c, next) => {
      c.set("authContext", {
        actor: "user",
        userId: "user",
        organizationId: "organization",
        role: "user",
      });
      if (c.req.query("query") === "auth") recordProbeStatement();
      await Promise.resolve();
      await next();
      recordProbeStatement();
    }),
  );
  app.get("/v1/tasks", (c) =>
    timeProbeStage("handler", async () => {
      if (c.req.query("query") === "handler") recordProbeStatement();
      return c.json([]);
    }),
  );

  const headers = { "x-core-middleware-timing": "1" };
  const [auth, handler, ordinary] = await Promise.all([
    app.request("/v1/tasks?query=auth", { headers }),
    app.request("/v1/tasks?query=handler", { headers }),
    app.request("/v1/tasks"),
  ]);
  expect(auth.headers.get("server-timing")).toMatch(
    /auth;dur=[\d.]+;desc="1", handler;dur=[\d.]+;desc="0"/,
  );
  expect(handler.headers.get("server-timing")).toMatch(
    /auth;dur=[\d.]+;desc="0", handler;dur=[\d.]+;desc="1"/,
  );
  expect(ordinary.headers.has("server-timing")).toBe(false);
});
