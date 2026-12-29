import { createMiddleware } from "hono/factory";

import { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  requireAdminAuthContext,
  requireInteractiveAdminAuthContext,
} from "@/middleware/auth";
import adEvalsRouter from "./ad-evals/index.js";
import agentsRouter from "./agents/index.js";
import badgeCampaignsRouter from "./badge-campaigns/index.js";
import cmoReviewRouter from "./cmo-review/index.js";
import cmoVideoFormatsRouter from "./cmo-video-formats/index.js";
import cmoWaitlistRouter from "./cmo-waitlist/index.js";
import creditsRouter from "./credits/index.js";
import evalsRouter from "./evals/index.js";
import invoicesRouter from "./invoices/index.js";
import mailboxesRouter from "./mailboxes/index.js";
import matchedChannelsRouter from "./matched-channels/index.js";
import networksRouter from "./networks/index.js";
import organizationsRouter from "./organizations/index.js";
import searchRouter from "./search/index.js";
import mountSeoActionImpact from "./seo-action-impact/get.js";
import mountReopenSeoAlert from "./seo-alerts/[id]/handled/delete.js";
import mountMarkSeoAlertHandled from "./seo-alerts/[id]/handled/put.js";
import mountSeoReport from "./seo-alerts/[id]/report/[format]/get.js";
import mountSeoStep from "./seo-alerts/[id]/timeline/[index]/get.js";
import mountSeoTimeline from "./seo-alerts/[id]/timeline/get.js";
import mountSeoAlerts from "./seo-alerts/get.js";
import mountSeoImpact from "./seo-impact/get.js";
import sokoBotsRouter from "./soko-bots/index.js";
import taskPaymentClaimsRouter from "./task-payment-claims/index.js";
import taskX402PaymentsRouter from "./task-x402-payments/index.js";
import tasksRouter from "./tasks/index.js";
import usersRouter from "./users/index.js";
import vendorsRouter from "./vendors/index.js";

const requireAdmin = createMiddleware(async (c, next) => {
  requireAdminAuthContext(c.var.authContext);
  await next();
});

const requireInteractiveAdmin = createMiddleware(async (c, next) => {
  requireInteractiveAdminAuthContext(c.var.authContext);
  await next();
});

// Note: ./impersonation is mounted from the v1 router *before* this
// router — `use("*")` flattens to `/admin/*` on the parent and would
// 403 stop otherwise. See the mount comment in ../index.ts.

const app = new OpenAPIHonoWithAuth({
  mainnetOnly: [
    { path: "/soko-bots/cmo-spend", methods: ["GET"] },
    "/invoices",
    "/invoices/*",
  ],
});

app.use("*", requireAdmin);
// Money, membership, vendor trust and private content need a browser session.
// The operations the CLI runs (agent-surface/admin.json) stay on the role check
// above; adding a member asks for a session itself when the role is elevated.
for (const path of [
  "/ad-evals/export",
  "/credits/*",
  "/invoices/*",
  "/matched-channels/*",
  "/task-payment-claims/*",
  "/task-x402-payments/*",
  "/tasks/*",
  "/vendors/*",
]) {
  app.use(path, requireInteractiveAdmin);
}
app.on(
  "GET",
  ["/soko-bots/:sokoBotId/chats/*", "/soko-bots/turns/*"],
  requireInteractiveAdmin,
);
app.on("DELETE", "/organizations/:slug/members/*", requireInteractiveAdmin);
app.on(
  "PATCH",
  "/organizations/:slug/members/:memberId/role",
  requireInteractiveAdmin,
);
mountSeoAlerts(app);
mountSeoTimeline(app);
mountSeoStep(app);
mountSeoReport(app);
mountMarkSeoAlertHandled(app);
mountReopenSeoAlert(app);
mountSeoActionImpact(app);
mountSeoImpact(app);
app.route("/agents", agentsRouter);
app.route("/badge-campaigns", badgeCampaignsRouter);
app.route("/cmo-review", cmoReviewRouter);
app.route("/cmo-video-formats", cmoVideoFormatsRouter);
app.route("/cmo-waitlist", cmoWaitlistRouter);
app.route("/search", searchRouter);
app.route("/soko-bots", sokoBotsRouter);
app.route("/users", usersRouter);
app.route("/mailboxes", mailboxesRouter);
app.route("/matched-channels", matchedChannelsRouter);
app.route("/networks", networksRouter);
app.route("/organizations", organizationsRouter);
app.route("/invoices", invoicesRouter);
app.route("/credits", creditsRouter);
app.route("/evals", evalsRouter);
app.route("/ad-evals", adEvalsRouter);
app.route("/tasks", tasksRouter);
app.route("/task-payment-claims", taskPaymentClaimsRouter);
app.route("/task-x402-payments", taskX402PaymentsRouter);
app.route("/vendors", vendorsRouter);

export default app;
