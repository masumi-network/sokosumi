import { OpenAPIHono } from "@hono/zod-openapi";

import { defaultValidationHook, OpenAPIHonoWithAuth } from "@/lib/hono";

import mountGetAgentById from "./[id]/get.js";
import mountGetAgentInferableInputs from "./[id]/inferable-inputs/get.js";
import mountGetAgentInputSchema from "./[id]/input-schema/get.js";
import mountGetJobsByAgentId from "./[id]/jobs/get.js";
import mountPostAgentJob from "./[id]/jobs/post.js";
import mountGetAgentRatingEligibility from "./[id]/ratings/eligibility/get.js";
import mountPostAgentRating from "./[id]/ratings/post.js";
import mountGetAgentReviews from "./[id]/reviews/get.js";
import mountGetMyAgentReview from "./[id]/reviews/me/get.js";
import mountPostAgentX402Job from "./[id]/x402-jobs/post.js";
import mountGetAgents from "./get.js";

// GET / is public catalog — cookie-free `'use cache'` consumers need anonymous
// access. It must NOT sit on OpenAPIHonoWithAuth. Still needs defaultValidationHook
// so query validation returns 422 (same as OpenAPIHonoWithAuth), not raw 400.
const publicRoutes = new OpenAPIHono({
  defaultHook: defaultValidationHook,
});
mountGetAgents(publicRoutes);

// Agent by-id and nested routes remain authenticated.
const authedRoutes = new OpenAPIHonoWithAuth({
  includeWorkspaceContext: true,
  coworkerRouteGroup: "agents",
});

mountGetAgentById(authedRoutes);
mountGetAgentReviews(authedRoutes);
mountGetMyAgentReview(authedRoutes);
mountGetAgentRatingEligibility(authedRoutes);
mountPostAgentRating(authedRoutes);
mountGetAgentInputSchema(authedRoutes);
mountGetAgentInferableInputs(authedRoutes);
mountGetJobsByAgentId(authedRoutes);
mountPostAgentJob(authedRoutes);
mountPostAgentX402Job(authedRoutes);

const app = new OpenAPIHono();
app.route("/", publicRoutes);
app.route("/", authedRoutes);

export default app;
