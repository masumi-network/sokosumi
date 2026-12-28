import { OpenAPIHono } from "@hono/zod-openapi";
import { CALENDAR_CLIENT_VERSION_HEADER } from "@sokosumi/utils";
import { cors } from "hono/cors";

import { TIME } from "@/config/constants.js";
import { resolveCorsAllowOrigin } from "@/config/cors-allow-origin.js";
import { NETWORKS } from "@/lib/network";
import {
  NETWORK_HEADER,
  requestNetworkMiddleware,
} from "@/middleware/network-scope";
import impersonationRouter from "./admin/impersonation/index.js";
import adminRouter from "./admin/index.js";
import agentsRouter from "./agents/index.js";
import categoriesRouter from "./categories/index.js";
import chatRoomInviteLinksRouter from "./chat-room-invite-links/index.js";
import chatsRouter from "./chats/index.js";
import checkoutRouter from "./checkout/index.js";
import cmoRouter from "./cmo/index.js";
import companyRouter from "./company/index.js";
import composioRouter from "./composio/index.js";
import connectionsRouter from "./connections/index.js";
import contactListsRouter from "./contact-lists/index.js";
import contactsRouter from "./contacts/index.js";
import couponsRouter from "./coupons/index.js";
import coworkersRouter from "./coworkers/index.js";
import creditCostsRouter from "./credit-costs/index.js";
import developerRouter from "./developer/index.js";
import driveRouter from "./drive/index.js";
import enterpriseRouter from "./enterprise/index.js";
import exportsRouter from "./exports/index.js";
import fundraisingRouter from "./fundraising/index.js";
import historyRouter from "./history/index.js";
import imageStudioRouter from "./image-studio/index.js";
import imageStudioAgentV1Router from "./image-studio-agent/index.js";
import invitationsRouter from "./invitations/index.js";
import jobsRouter from "./jobs/index.js";
import mailboxesRouter from "./mailboxes/index.js";
import newsletterRouter from "./newsletter/index.js";
import notificationsRouter from "./notifications/index.js";
import omiRouter from "./omi/index.js";
import organizationInviteLinksRouter from "./organization-invite-links/index.js";
import organizationsRouter from "./organizations/index.js";
import productsRouter from "./products/index.js";
import projectsRouter from "./projects/index.js";
import publicChatUploadRouter from "./public/chat-upload/index.js";
import publicCmoRecoveryEmailsRouter from "./public/cmo-recovery-emails/index.js";
import publicNewsletterRouter from "./public/newsletter/index.js";
import publicNewslettersRouter from "./public/newsletters/index.js";
import realtimeRouter from "./realtime/index.js";
import registryAgentsRouter from "./registry/agents/index.js";
import seoRouter from "./seo/index.js";
import seoDerivedRouter from "./seo-derived/index.js";
import seoImpactRouter from "./seo-impact/index.js";
import shareRouter from "./share/index.js";
import sokoBotRuntimeRouter from "./soko-bot-runtime/index.js";
import sokoBotsRouter from "./soko-bots/index.js";
import tasksRouter from "./tasks/index.js";
import toolsRouter from "./tools/index.js";
import transactionsRouter from "./transactions/index.js";
import usersRouter from "./users/index.js";
import vendorsRouter from "./vendors/index.js";
import webhooksRouter from "./webhooks/index.js";
import workspacesRouter from "./workspaces/index.js";

const app = new OpenAPIHono();

app.openAPIRegistry.registerComponent("securitySchemes", "bearerAuth", {
  type: "http",
  scheme: "bearer",
  bearerFormat: "JWT",
  description:
    "Authentication required for all endpoints. Supports Better Auth user credentials and dedicated agent bearer API keys (`coworker_` or `sokoBot_`). Soko Bot sandbox runtime routes are machine-only, left out of this document, and authenticate with a per-turn token.",
});

app.openAPIRegistry.registerComponent("parameters", "OrganizationSlug", {
  name: "X-Organization-Slug",
  in: "header",
  description: "Optional organization slug to set the organization context.",
  required: false,
  schema: {
    type: "string",
    example: "my-organization-slug",
  },
});

app.openAPIRegistry.registerComponent("parameters", "ContextUserId", {
  name: "X-Context-User-Id",
  in: "header",
  description:
    "Optional workspace user id when authenticating as a coworker. Selects which user workspace the request runs in for user-scoped operations. Must be set if X-Context-Organization-Id is present. Only documented on operations that accept coworker context auth.",
  required: false,
  schema: {
    type: "string",
    example: "user_abc123",
  },
});

app.openAPIRegistry.registerComponent("parameters", "ContextOrganizationId", {
  name: "X-Context-Organization-Id",
  in: "header",
  description:
    "Optional workspace organization id when authenticating as a coworker. Requires X-Context-User-Id; the user must be a member of this organization. Only documented on operations that accept coworker context auth.",
  required: false,
  schema: {
    type: "string",
    example: "org_xyz789",
  },
});

app.openAPIRegistry.registerComponent("parameters", "SokosumiClient", {
  name: "X-Sokosumi-Client",
  in: "header",
  description:
    "Native Mac app build, `macos/<build>`. A build older than the minimum gets 426 with `kind: client_update_required` on every operation (ADR 0053).",
  required: false,
  schema: {
    type: "string",
    example: "macos/8040",
  },
});

app.openAPIRegistry.registerComponent("parameters", "SokosumiNetwork", {
  name: NETWORK_HEADER,
  in: "header",
  description:
    "The Network the request is for, `mainnet` or `preprod`. Without it the request is for Mainnet. Any other value gets 400 with `kind: network_unknown` on every operation. On Preprod, an operation on Network data (such as the Agent catalog) answers 403 with `kind: preprod_off` while Preprod is switched off and `kind: preprod_access_required` when the caller has no Preprod access in the workspace. While Preprod is switched on, a Preprod API key (`soko_preprod_`) is for Preprod without the header, and an API key whose Network the header contradicts gets 403 with `kind: api_key_network_mismatch` on Network data; while it is off, unless the deployment is configured as Preprod, a Preprod API key gets 403 with `kind: preprod_off` on every operation that authenticates the caller. While Preprod is switched on, a Coworker's payment (a Task event with `credits` or `masumiPayment`, an x402 payment, usage) is for the Network its payload names (`masumiPayment.PaymentSource.network`, or the 402's chain: Base is Mainnet, Base Sepolia is Preprod), else for the header's, else for Mainnet; a payload and a header that name different Networks get 400 with `kind: network_mismatch`, and a payment on Preprod needs the Preprod access of the billed party (the Organization the payment is billed to, else the billed user), else 403 with `kind: preprod_access_required`; while Preprod is off, a payload names no Network. Operations on shared data are never refused because of the Network.",
  required: false,
  schema: {
    type: "string",
    enum: [...NETWORKS],
    example: "mainnet",
  },
});

const apiCors = cors({
  origin: (origin) => resolveCorsAllowOrigin(origin),
  allowHeaders: [
    "Content-Type",
    "Authorization",
    "If-Match",
    "X-Request-Id",
    "X-Organization-Slug",
    "X-Context-User-Id",
    "X-Context-Organization-Id",
    CALENDAR_CLIENT_VERSION_HEADER,
    NETWORK_HEADER,
  ],
  allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  exposeHeaders: ["Content-Length"],
  maxAge: TIME.CORS_MAX_AGE,
  credentials: true,
});
const newsletterSignupCors = cors({
  origin: "*",
  allowHeaders: ["Content-Type", NETWORK_HEADER],
  allowMethods: ["POST", "OPTIONS"],
  maxAge: TIME.CORS_MAX_AGE,
});
app.use("*", (c, next) => {
  const signup =
    (c.req.method === "POST" || c.req.method === "OPTIONS") &&
    /^\/(?:v1\/)?public\/newsletters\/[^/]+\/subscribe\/?$/.test(c.req.path);
  return (signup ? newsletterSignupCors : apiCors)(c, next);
});
// After CORS, so a browser can read the 400.
app.use("*", requestNetworkMiddleware);

// Building takes over a second, so the first request builds it (every router
// below is mounted by then) and later ones are served the same string.
let openApiJson: string | undefined;
app.get("/openapi.json", (c) => {
  openApiJson ??= JSON.stringify(
    app.getOpenAPI31Document({
      openapi: "3.1.0",
      info: {
        version: "1.0.0",
        title: "Sokosumi API",
        description:
          "Sokosumi API documentation.\n\nEvery operation can also answer 426 `client_update_required` to an outdated Apple build (see the `X-Sokosumi-Client` parameter), 400 `network_unknown` to an `X-Sokosumi-Network` value that names no Network (see the `X-Sokosumi-Network` parameter), and a path or method Core does not serve answers 404 `route_not_found`.",
      },
      servers: [
        {
          url: "/v1",
        },
      ],
      security: [{ bearerAuth: [] }],
    }),
  );
  return c.body(openApiJson, 200, { "Content-Type": "application/json" });
});

// Mount Routes
// Impersonation MUST be registered before `/admin`. Hono flattens
// `admin.use("*", requireAdmin)` onto the parent as `/admin/*`, which also
// matches `/admin/impersonation`. Stop runs as the impersonated (non-admin)
// caller; start must answer 409 rather than the admin guard's 403. Both
// handlers still guard themselves. Do not reverse these two `route` calls.
app.route("/admin/impersonation", impersonationRouter);
app.route("/admin", adminRouter);
app.route("/agents", agentsRouter);
app.route("/categories", categoriesRouter);
app.route("/chats", chatsRouter);
app.route("/checkout", checkoutRouter);
app.route("/composio", composioRouter);
app.route("/contact-lists", contactListsRouter);
app.route("/contacts", contactsRouter);
app.route("/coupons", couponsRouter);
app.route("/connections", connectionsRouter);
app.route("/credit-costs", creditCostsRouter);
app.route("/developer", developerRouter);
app.route("/drive", driveRouter);
app.route("/enterprise", enterpriseRouter);
app.route("/exports", exportsRouter);
app.route("/company", companyRouter);
app.route("/fundraising", fundraisingRouter);
app.route("/history", historyRouter);
app.route("/image-studio-agent", imageStudioAgentV1Router);
app.route("/image-studio", imageStudioRouter);
app.route("/mailboxes", mailboxesRouter);
app.route("/newsletter", newsletterRouter);
app.route("/omi", omiRouter);
app.route("/users", usersRouter);
app.route("/organizations", organizationsRouter);
app.route("/organization-invite-links", organizationInviteLinksRouter);
app.route("/chat-room-invite-links", chatRoomInviteLinksRouter);
app.route("/projects", projectsRouter);
app.route("/seo", seoRouter);
app.route("/seo-derived", seoDerivedRouter);
app.route("/seo-impact", seoImpactRouter);
app.route("/public/chat-upload", publicChatUploadRouter);
app.route("/public/cmo-recovery-emails", publicCmoRecoveryEmailsRouter);
app.route("/public/newsletter", publicNewsletterRouter);
app.route("/public/newsletters", publicNewslettersRouter);
app.route("/jobs", jobsRouter);
app.route("/notifications", notificationsRouter);
app.route("/invitations", invitationsRouter);
app.route("/share", shareRouter);
app.route("/cmo", cmoRouter);
app.route("/soko-bot-runtime", sokoBotRuntimeRouter);
app.route("/soko-bots", sokoBotsRouter);
app.route("/coworkers", coworkersRouter);
app.route("/tasks", tasksRouter);
app.route("/tools", toolsRouter);
app.route("/transactions", transactionsRouter);
app.route("/products", productsRouter);
app.route("/realtime", realtimeRouter);
app.route("/registry/agents", registryAgentsRouter);
app.route("/vendors", vendorsRouter);
app.route("/webhooks", webhooksRouter);
app.route("/workspaces", workspacesRouter);

export default app;
