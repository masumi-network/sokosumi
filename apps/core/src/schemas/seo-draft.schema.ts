import { z } from "@hono/zod-openapi";
import { taskWorkerContextSchema } from "./task-worker-context.schema";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const page = z
  .httpUrl()
  .max(8192)
  .refine((value) => {
    const url = new URL(value);
    const privateKey =
      /^(?:access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|token|secret|client[_-]?secret|password|authorization|cookie|session[_-]?id|user[_-]?id|client[_-]?id|user_pseudo_id|email)$/i;
    return (
      !url.username &&
      !url.password &&
      url.href === value &&
      ![url.searchParams, new URLSearchParams(url.hash.slice(1))].some(
        (params) => [...params.keys()].some((key) => privateKey.test(key)),
      )
    );
  });
export const draftRead = z.strictObject({
  expectedContext: taskWorkerContextSchema,
  evidence: digest,
  page,
});
export const draftConsent = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("share"),
    page,
    pathname: z.string().min(1).max(1024),
    sha256: digest,
    expectedContext: taskWorkerContextSchema,
    allowTaskReport: z.literal(true),
  }),
  z.strictObject({ action: z.literal("withdraw"), evidence: digest }),
]);
const text = z.string().min(1).max(1000);
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/);
const scope = z.strictObject({
  product: text.nullable(),
  version: text.nullable(),
  market: text.nullable(),
  population: text.nullable(),
  conditions: z.array(text).max(12),
});
const claim = z.strictObject({
  id,
  proposition: z.string().trim().min(1).max(4000),
  scope,
});
export const draftResult = z.strictObject({
  version: z.literal(1),
  taskId: z.string(),
  evidence: digest,
  page,
  claims: z.array(claim).max(30),
});
export const draftReceipt = z.strictObject({
  evidence: digest,
  active: z.boolean(),
});
const at = z.iso.datetime({ offset: true });
const long = z.string().trim().min(1).max(4000);
const reference = text.trim().min(1);
const refs = z.array(reference).min(1).max(12);

// Parse only fields used to decide publication. Raw source material stays in the owner's file.
export const draftPacket = z.object({
  schema: z.literal("seo-bot.content-evidence/1"),
  createdAt: at,
  sourceUse: z.object({
    authorized: z.literal(true),
    purpose: z.literal("diagnostic_content_brief"),
    containsPersonalData: z.literal(false),
  }),
  permission: z.object({
    read: z.literal(true),
    agreedAt: at,
    retainUntil: at,
    reference,
    retentionBasis: reference,
    evaluationUse: z.boolean(),
  }),
  draftUse: z.object({
    target: z.literal("section_draft"),
    siteUrl: page,
    authorized: z.literal(true),
    agreedAt: at,
    reference,
  }),
  sources: z
    .array(
      z.object({
        id,
        kind: text,
        text: z.string().max(20000),
        capturedAt: at,
        scope,
        reference,
        suppliedBy: reference,
        coverage: z.object({
          state: z.enum([
            "complete_supplied_representation",
            "clipped",
            "unavailable",
          ]),
        }),
        firstHand: z
          .object({
            state: z.enum(["planned", "completed"]),
            responsible: reference,
            method: long,
            environment: reference,
            collectedAt: at.nullable(),
            inputs: refs.or(z.tuple([])),
            outputs: refs.or(z.tuple([])),
            result: long.nullable(),
            publicationPermission: z.boolean(),
          })
          .optional(),
      }),
    )
    .max(20),
  observations: z
    .array(
      z.object({
        id,
        sourceId: id,
        quote: z
          .string()
          .max(2000)
          .refine((v) => !!v.trim()),
        policy: z.enum(["exact", "nfc_whitespace"]),
      }),
    )
    .max(60),
  claims: z
    .array(
      claim.extend({
        publisherOrigin: z.string().optional(),
        evidence: z
          .array(
            z.object({
              observationId: id,
              relation: z.enum(["supports", "contradicts"]),
              applicability: z.enum(["applies", "mismatch", "not_determined"]),
              review: z.object({
                reviewer: reference,
                reviewedAt: at,
                method: reference,
                rationale: long,
              }),
            }),
          )
          .max(12),
      }),
    )
    .max(30),
});
