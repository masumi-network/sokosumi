import { VendorTrustTier } from "@sokosumi/database";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import type { NetworkScope } from "@/lib/db/network-scope";
import type { AuthEnv, AuthenticationContext } from "@/middleware/auth";

import {
  isThirdPartyCoworkerRouteAllowed,
  type ThirdPartyCoworkerRouteGroup,
  thirdPartyCoworkerRoutePolicyMiddleware,
} from "./third-party-coworker-route-policy";

function buildApp(
  authContext: AuthenticationContext,
  group?: ThirdPartyCoworkerRouteGroup,
  network: "mainnet" | "preprod" = "mainnet",
) {
  const app = new Hono<
    AuthEnv & {
      Variables: AuthEnv["Variables"] & { networkScope?: NetworkScope };
    }
  >();
  app.onError(errorHandler);
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    c.set("networkScope", { network } as NetworkScope);
    await next();
  });
  app.use("*", thirdPartyCoworkerRoutePolicyMiddleware(group));
  app.all("*", (c) => c.json({ ok: true }, 200));
  return app;
}

describe("thirdPartyCoworkerRoutePolicyMiddleware", () => {
  const thirdParty: AuthenticationContext = {
    actor: "coworker",
    coworkerId: "cow_tp",
    vendorId: "ven_tp",
    trustTier: VendorTrustTier.THIRD_PARTY,
    legacyUnrestricted: false,
  };

  it("blocks every ungrouped router (Drive, Projects, Contacts, Fundraising, CMO, Registry)", async () => {
    const app = buildApp(thirdParty, undefined);
    for (const [method, path] of [
      ["POST", "/v1/contacts/c_1/enrich"],
      ["POST", "/v1/contact-lists/cl_1/find"],
      ["POST", "/v1/projects/p_1/competitors/check"],
      ["PUT", "/v1/projects/p_1/competitors/checks"],
      ["PUT", "/v1/drive/shares"],
      ["GET", "/v1/drive/data-rooms"],
      ["POST", "/v1/drive/files/transcript"],
      ["POST", "/v1/drive/resources/r_1/reindex"],
      ["GET", "/v1/fundraising/access"],
      ["GET", "/v1/cmo/plans"],
      ["GET", "/v1/registry/agents"],
      ["GET", "/v1/users/registered"],
    ] as const) {
      const res = await app.request(path, { method });
      expect(res.status, `${method} ${path}`).toBe(403);
      const body = (await res.json()) as { kind?: string };
      expect(body.kind).toBe(CORE_API_ERROR_KINDS.THIRD_PARTY_ROUTE_FORBIDDEN);
    }
  });

  it("blocks high-risk subpaths inside allowed router groups", () => {
    expect(
      isThirdPartyCoworkerRouteAllowed("users", "GET", "/v1/users/registered"),
    ).toBe(false);
    expect(
      isThirdPartyCoworkerRouteAllowed(
        "agents",
        "POST",
        "/v1/agents/a_1/ratings",
      ),
    ).toBe(false);
    expect(
      isThirdPartyCoworkerRouteAllowed(
        "agents",
        "GET",
        "/v1/agents/a_1/reviews/me",
      ),
    ).toBe(false);
    expect(
      isThirdPartyCoworkerRouteAllowed("jobs", "PUT", "/v1/jobs/j_1/share"),
    ).toBe(false);
    expect(
      isThirdPartyCoworkerRouteAllowed("chats", "POST", "/v1/chats/rooms"),
    ).toBe(false);
    expect(
      isThirdPartyCoworkerRouteAllowed("tasks", "GET", "/v1/tasks/schedules"),
    ).toBe(false);
    expect(
      isThirdPartyCoworkerRouteAllowed(
        "tasks",
        "POST",
        "/v1/tasks/t_1/seo-indexing/context-v1",
      ),
    ).toBe(false);
    expect(
      isThirdPartyCoworkerRouteAllowed(
        "workspaces",
        "GET",
        "/v1/workspaces/design-md",
      ),
    ).toBe(false);
    expect(
      isThirdPartyCoworkerRouteAllowed(
        "workspaces",
        "GET",
        "/v1/workspaces/social-posts",
      ),
    ).toBe(false);
    expect(
      isThirdPartyCoworkerRouteAllowed(
        "workspaces",
        "GET",
        "/v1/workspaces/22222222-2222-4222-8222-222222222222",
      ),
    ).toBe(true);
  });

  it("allows task collaboration, listed agent hire, and existing chat room reply paths", () => {
    expect(
      isThirdPartyCoworkerRouteAllowed("coworkers", "GET", "/v1/coworkers/me"),
    ).toBe(true);
    expect(
      isThirdPartyCoworkerRouteAllowed("tasks", "POST", "/v1/tasks/t_1/events"),
    ).toBe(true);
    expect(
      isThirdPartyCoworkerRouteAllowed("tasks", "POST", "/v1/tasks/t_1/jobs"),
    ).toBe(true);
    expect(
      isThirdPartyCoworkerRouteAllowed(
        "tasks",
        "POST",
        "/v1/tasks/t_1/x402-jobs",
      ),
    ).toBe(true);
    expect(
      isThirdPartyCoworkerRouteAllowed(
        "tasks",
        "POST",
        "/v1/tasks/t_1/x402-payments",
      ),
    ).toBe(true);
    expect(
      isThirdPartyCoworkerRouteAllowed("agents", "GET", "/v1/agents/a_1"),
    ).toBe(true);
    expect(
      isThirdPartyCoworkerRouteAllowed("jobs", "POST", "/v1/jobs/j_1/inputs"),
    ).toBe(true);
    expect(
      isThirdPartyCoworkerRouteAllowed(
        "chats",
        "POST",
        "/v1/chats/rooms/r_1/messages",
      ),
    ).toBe(true);
    expect(
      isThirdPartyCoworkerRouteAllowed(
        "users",
        "GET",
        "/v1/users/u_1/workspaces",
      ),
    ).toBe(true);
  });

  it("allows FIRST_PARTY and legacyUnrestricted coworkers on ungrouped routers", async () => {
    const firstPartyApp = buildApp(
      {
        actor: "coworker",
        coworkerId: "cow_fp",
        vendorId: "ven_fp",
        trustTier: VendorTrustTier.FIRST_PARTY,
        legacyUnrestricted: false,
      },
      undefined,
    );
    expect((await firstPartyApp.request("/v1/drive/files")).status).toBe(200);

    const legacyMainnetApp = buildApp(
      {
        actor: "coworker",
        coworkerId: "cow_legacy",
        vendorId: "ven_legacy",
        trustTier: VendorTrustTier.THIRD_PARTY,
        legacyUnrestricted: true,
      },
      undefined,
      "mainnet",
    );
    expect((await legacyMainnetApp.request("/v1/drive/files")).status).toBe(
      200,
    );

    const legacyPreprodApp = buildApp(
      {
        actor: "coworker",
        coworkerId: "cow_legacy",
        vendorId: "ven_legacy",
        trustTier: VendorTrustTier.THIRD_PARTY,
        legacyUnrestricted: true,
      },
      undefined,
      "preprod",
    );
    expect((await legacyPreprodApp.request("/v1/drive/files")).status).toBe(
      403,
    );
  });
});
