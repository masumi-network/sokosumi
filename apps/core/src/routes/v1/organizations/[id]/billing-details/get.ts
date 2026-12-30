import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { hasAdminRole, requireOwnerUserContext } from "@/middleware/auth";
import { stripeCustomerBillingDetailsSchema } from "@/schemas/stripe.schema";
import { stripeCustomerBillingService } from "@/services/stripe-customer-billing.service";
import { organizationParamsSchema } from "../../params";

const route = createRoute({
  method: "get",
  path: "/{id}/billing-details",
  description:
    "Get billing address and tax IDs stored on the organization's Stripe customer. Organization owners and admins with an interactive session, or platform admins with a user session, may access this route. Coworker actors are not allowed.",
  tags: ["Organizations"],
  request: {
    params: organizationParamsSchema,
  },
  responses: {
    200: jsonSuccessResponse(
      stripeCustomerBillingDetailsSchema,
      "The organization's Stripe billing details",
      {
        data: {
          stripeCustomerId: "cus_org_123",
          email: "billing@acme.example",
          address: null,
          taxIds: [],
        },
        meta: {
          timestamp: "2025-01-01T00:00:00.000Z",
          requestId: "550e8400-e29b-41d4-a716-446655440000",
        },
      },
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse(
      "Forbidden - You are not an owner or admin of this organization",
    ),
    404: jsonErrorResponse("Not Found - Organization not found"),
    500: jsonErrorResponse("Internal Server Error"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const userContext = requireOwnerUserContext(c.var.authContext);
    const { id } = c.req.valid("param");

    // Platform admins with user auth (session or API key) can read org billing
    // without membership. Org members / orch+ctx still use membership checks below.
    // Contextual actors have no platform role on the context payload, and an
    // OAuth token does not carry the admin's platform-wide access.
    const isPlatformAdmin =
      userContext.source === "session" &&
      userContext.authenticationMethod !== "oauth" &&
      hasAdminRole(userContext.role);

    const billingDetails = isPlatformAdmin
      ? await stripeCustomerBillingService.getOrganizationBillingDetailsById(id)
      : await stripeCustomerBillingService.getOrganizationBillingDetails(
          id,
          userContext.userId,
        );

    return ok(c, stripeCustomerBillingDetailsSchema.parse(billingDetails));
  });
}
