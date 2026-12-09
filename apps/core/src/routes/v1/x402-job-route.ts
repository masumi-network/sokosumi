import { z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";

import { payloadTooLarge } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created, ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { jobSummarySchema } from "@/schemas/job.schema";
import { X402_JOB_MAX_BODY_BYTES } from "@/schemas/x402-job.schema";
import type { HireX402JobResult } from "@/services/x402-job.service";
import { flattenJob } from "@/types/job";

/** Request and responses shared by both x402 Job hire routes. */

export const x402JobParams = z.object({
  id: z.string().openapi({
    param: { name: "id", in: "path" },
    example: "cmaeygqwa000e8i0s9s7wif8i",
  }),
});

export function x402JobRequestBody<T extends z.ZodType>(schema: T) {
  return {
    required: true,
    content: { "application/json": { schema } },
  };
}

const x402JobHireSchema = z
  .object({
    job: jobSummarySchema,
    quotedCredits: z.number().openapi({
      example: 2,
      description: "The 402 price in credits. On a repeat: the stored charge.",
    }),
    chargedCredits: z.number().openapi({
      example: 2,
      description:
        "The credits this hire charged. 0 where no credits apply. On a repeat: 0 once the charge was refunded.",
    }),
    httpStatus: z.number().int().nullable().openapi({
      example: 200,
      description:
        "The paid call's HTTP status. Null on a repeat or when no answer came.",
    }),
    contentType: z.string().nullable().openapi({
      example: "application/json",
      description:
        "The paid call's media type: type/subtype only, lowercase, without parameters. Null on a repeat, when no answer came, or when the header is not a plain media type.",
    }),
    result: z.string().nullable().openapi({
      example: '{"summary":"x402 answer"}',
      description:
        "What the Job stores: the answer when COMPLETED, else the failure as JSON with a `kind`. Exact text copies of the signed payment header, its signature and its nonce in the answer become `[redacted]`. An encoded or split copy is not caught and is returned as it is: an accepted residual risk, because a leaked EIP-3009 authorization can only pay payTo the debited amount, once.",
    }),
  })
  .openapi("X402JobHire");

export const x402JobResponses = {
  200: jsonSuccessResponse(
    x402JobHireSchema,
    "The Job this idempotencyKey already created. Nothing was charged again.",
  ),
  201: jsonSuccessResponse(
    x402JobHireSchema,
    "Job created. COMPLETED holds the resource's answer; FAILED means the paid call failed or its answer cannot be stored (`unsupported_result`), and the charge stands. When the seller never settles the payment, the charge is refunded within about an hour after the payment authorization expires. A Job left INITIATED for 5 minutes reads as FAILED.",
  ),
  400: jsonErrorResponse(
    "Bad Request. Dynamic pricing needs maxCredits (kind x402_max_credits_required; `quotedCredits` holds the price), the price is above maxCredits, or the balance is too low. Nothing was charged.",
  ),
  401: jsonErrorResponse("Unauthorized"),
  403: jsonErrorResponse("Forbidden"),
  404: jsonErrorResponse("Not Found"),
  409: jsonErrorResponse(
    "Conflict. Branch on `kind`: x402_job_key_reused (the key hired a different agent; use a new key) or concurrency_conflict (retry the same request).",
  ),
  413: jsonErrorResponse("Payload Too Large"),
  422: jsonErrorResponse(
    "Unprocessable Entity. The resource is not https, or it, its 402, or the agent's listing failed verification. Nothing was charged.",
  ),
  429: jsonErrorResponse(
    "Too Many Requests. The payer started too many hires this minute.",
  ),
  500: jsonErrorResponse("Internal Server Error"),
  502: jsonErrorResponse(
    "Bad Gateway. Branch on `kind`: x402_pay_refused (the payment node refused) or x402_pay_outcome_unknown (no usable payment). Nothing was charged. Absent kind: the resource could not be reached.",
  ),
};

export function limitX402JobBody(app: OpenAPIHonoWithAuth, path: string) {
  app.use(
    path,
    bodyLimit({
      maxSize: X402_JOB_MAX_BODY_BYTES,
      onError: () => {
        throw payloadTooLarge(
          `Request body is too large. Maximum size is ${X402_JOB_MAX_BODY_BYTES} bytes.`,
        );
      },
    }),
  );
}

export function x402JobResponse(c: Context, result: HireX402JobResult) {
  const body = x402JobHireSchema.parse({
    job: flattenJob({ ...result.job, network: result.network }),
    quotedCredits: result.quotedCredits,
    chargedCredits: result.chargedCredits,
    httpStatus: result.httpStatus,
    contentType: result.contentType,
    result: result.result,
  });
  return result.created ? created(c, body) : ok(c, body);
}
