import { createRoute, z } from "@hono/zod-openapi";

import { forbidden } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { isGlobalSeoExecutor } from "@/lib/seo/analysis-executor-config";
import {
  type AuthenticationContext,
  requireCoworkerAuthContext,
} from "@/middleware/auth";
import {
  seoDerivedClaimRequestSchema,
  seoDerivedClaimSchema,
  seoDerivedReceiptSchema,
  seoDerivedResultSchema,
} from "@/schemas/seo-derived.schema";
import {
  claimSeoDerived,
  recordSeoDerivedResult,
} from "@/services/seo-derived-claims";

const errors = {
  401: jsonErrorResponse("Unauthorized"),
  403: jsonErrorResponse("Forbidden"),
};

const claimRoute = createRoute({
  method: "post",
  path: "/claims",
  tags: ["SEO"],
  description:
    "The global SEO worker claims the oldest stored sync or audit that waits for its derivation, in one of the feeds it names, with the input Core built from it. Feeds Core does not know are left out. Answers null when none waits or the dispatch is off.",
  request: {
    body: {
      required: true,
      content: {
        "application/json": { schema: seoDerivedClaimRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(seoDerivedClaimSchema, "A claim, or null"),
    ...errors,
  },
});

const resultRoute = createRoute({
  method: "post",
  path: "/claims/{claimId}/result",
  tags: ["SEO"],
  description:
    "The global SEO worker saves its result for its claim, covering a sync's opportunities and insight or an audit's page discovery. A new result requires an unexpired claim and current access. The same result again gets the same answer.",
  request: {
    params: z.object({ claimId: z.uuid() }),
    body: {
      required: true,
      content: {
        "application/json": { schema: seoDerivedResultSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(seoDerivedReceiptSchema, "Result saved"),
    ...errors,
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

/** Only the configured global SEO worker, on a direct call. */
function requireSeoDerivedWorker(authContext: AuthenticationContext) {
  const worker = requireCoworkerAuthContext(authContext);
  if (!isGlobalSeoExecutor(worker) || !worker.vendorId)
    throw forbidden("Only the global SEO worker can use the derivation queue.");
  return worker.vendorId;
}

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(claimRoute, async (c) => {
    const vendorId = requireSeoDerivedWorker(c.var.authContext);
    c.header("Cache-Control", "no-store");
    return ok(c, await claimSeoDerived(vendorId, c.req.valid("json").feeds));
  });
  app.openapi(resultRoute, async (c) => {
    const vendorId = requireSeoDerivedWorker(c.var.authContext);
    c.header("Cache-Control", "no-store");
    return ok(
      c,
      await recordSeoDerivedResult(
        vendorId,
        c.req.valid("param").claimId,
        c.req.valid("json"),
      ),
    );
  });
}
