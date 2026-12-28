import { type LanguageModelMiddleware, wrapLanguageModel } from "ai";
import { z } from "zod";
import { type AiGatewayPurpose, aiGateway } from "@/lib/ai-gateway-purpose";
import { localChatGptPlanModel } from "@/lib/local-chatgpt-plan";
import { wellFormed } from "@/lib/soko-bot/well-formed";
import { evaluationBinding, evaluationMiddleware } from "./evaluation-dispatch";
import { holdModelStream } from "./stream-model-call";

/** Public Gateway catalog checked 2026-09-26. Add exact IDs only after review.
 * Virtual aliases and direct-provider objects cannot bypass regional routing.
 * Jev has no regional support and is intentionally absent: it runs under a
 * separate, owner-approved exception (see `jev.ts`).
 */
const EU_MODELS: Readonly<Record<string, { providers: readonly string[] }>> = {
  "google/gemini-3.6-flash": { providers: ["vertex"] },
  "google/gemini-3.8-flash": { providers: ["vertex"] },
  "anthropic/claude-haiku-4.5": {
    providers: ["vertex", "bedrock"],
  },
  "anthropic/claude-sonnet-5": {
    providers: ["vertex", "bedrock"],
  },
  "anthropic/claude-opus-5.5": {
    providers: ["vertex", "bedrock"],
  },
  // Candidates for the stronger lane (`turn-model.ts`), checked 2026-11-21:
  // Vertex serves both in an EU zone with zero retention and no training.
  "google/gemini-4-hydrogen": { providers: ["vertex"] },
  "google/gemini-4-carbon": { providers: ["vertex"] },
};

/**
 * Agent models the owner approved to run outside the EU (2026-09-29): OpenAI
 * has no EU region on the Gateway, and GPT-6 Luna led the behaviour lab on
 * cost and speed. Owner prompts, tasks and mail reach OpenAI for these; the
 * judge stays EU-only and Jev keeps its own exception in `classifier.ts`.
 */
const GLOBAL_AGENT_MODELS: ReadonlySet<string> = new Set([
  "openai/gpt-6-luna",
  // Cheaper models the owner approved on 2026-11-09 for Cuso's model trials
  // (`cmo-model-trials.ts`), run against eval lanes. Zero retention and no
  // training still apply, so a provider that cannot promise both refuses.
  "alibaba/qwen3.7-flash",
  "openai/gpt-oss-20b",
  "deepseek/deepseek-v4-flash",
  "google/gemini-2.5-flash-lite",
  // The stronger models for background runs and complex chat
  // (`turn-model.ts`), on the same terms: zero retention, no training.
  // Added 2026-11-21 for the owner's review in the routing PR.
  "openai/gpt-6.1-terra",
  "openai/gpt-6.2-sol",
  // Owner-approved 2026-12-14 as the creative harness builder model:
  "openai/gpt-6.3-astra",
  // Owner-approved 2026-12-09 as a global agent model (added for CMO month
  // post writing on `cmo-v32+`): zero retention and no training enforced via
  // the Gateway (verified live on `baseten`).
  "deepseek/deepseek-v4.1-flash",
]);

/** Whether the agent may run on `model` without EU pinning. */
function isSokoBotGlobalAgentModel(model: string): boolean {
  return GLOBAL_AGENT_MODELS.has(model) || sokoBotLabGlobalModels();
}

export type SokoBotModelRole = "agent" | "judge";
export const SOKO_BOT_MODEL_POLICY_VERSION = "eu-2026-09-29";

export class SokoBotModelPolicyError extends Error {
  constructor() {
    super("Model is not approved for this EU inference role");
    this.name = "SokoBotModelPolicyError";
  }
}

/** Check the provider response before the SDK can execute returned tool calls. */
export function sokoBotRegionMiddleware(options: {
  model: string;
  role: SokoBotModelRole;
}): LanguageModelMiddleware {
  return {
    // Half an emoji from clipped text fails the whole call on the Gateway.
    transformParams: async ({ params }) => ({
      ...params,
      prompt: wellFormed(params.prompt),
    }),
    async wrapGenerate({ doGenerate }) {
      const result = await doGenerate();
      assertSokoBotInferenceRegion(result.providerMetadata, options);
      return result;
    },
    wrapStream({ doStream }) {
      // A streamed tool call must not escape before the routing metadata in
      // the stream's finish has been inspected.
      return holdModelStream(doStream, (finish) =>
        assertSokoBotInferenceRegion(finish?.providerMetadata, options),
      );
    },
  };
}

/**
 * Local behaviour-lab comparisons only: any Gateway model may run the agent,
 * without EU pinning. Every Vercel deployment sets `VERCEL`, so this can never
 * apply to preprod or production.
 */
export function sokoBotLabGlobalModels(): boolean {
  return (
    process.env.SOKO_BOT_LAB_GLOBAL_MODELS === "true" && !process.env.VERCEL
  );
}

/** Pure validation shared by authoring, selection and inference. */
export function assertSokoBotModelPolicy(options: {
  role: SokoBotModelRole;
  model: string;
  inferenceRegion?: string | null;
}): void {
  if (
    options.role === "agent" &&
    isSokoBotGlobalAgentModel(options.model) &&
    options.inferenceRegion == null
  )
    return;
  const policy = Object.hasOwn(EU_MODELS, options.model)
    ? EU_MODELS[options.model]
    : undefined;
  if (
    !policy ||
    (options.inferenceRegion != null && options.inferenceRegion !== "eu")
  ) {
    throw new SokoBotModelPolicyError();
  }
}

/** No caller-supplied provider options, region overrides or implicit model fallback. */
export function sokoBotModelRequest(options: {
  role: SokoBotModelRole;
  model: string;
  inferenceRegion?: "eu" | "us";
  /** Spend line; the default is the shared Gateway key. */
  purpose?: AiGatewayPurpose;
}) {
  assertSokoBotModelPolicy(options);
  const policy = Object.hasOwn(EU_MODELS, options.model)
    ? EU_MODELS[options.model]
    : undefined;
  const evaluation = process.env.SOKO_BOT_EVALUATION_ALLOWANCE
    ? evaluationBinding()
    : null;
  return {
    model: wrapLanguageModel({
      model:
        localChatGptPlanModel(options.model) ??
        aiGateway(options.purpose).languageModel(options.model),
      middleware: evaluation
        ? [
            sokoBotRegionMiddleware(options),
            evaluationMiddleware(options.model, options.role),
          ]
        : sokoBotRegionMiddleware(options),
    }),
    maxRetries: 0,
    providerOptions: {
      gateway: policy
        ? {
            inferenceRegion: { scope: "zone" as const, geoRegion: "eu" },
            only: [...policy.providers],
          }
        : // Outside the EU the provider must still keep nothing and train on
          // nothing, as every Jev call asks: the owner-approved models, and
          // any the local lab runs against real workspace data.
          { zeroDataRetention: true, disallowPromptTraining: true },
    },
  };
}

const routingSchema = z.object({
  gateway: z.object({
    routing: z
      .object({
        finalProvider: z.string().max(80).optional(),
        modelAttempts: z
          .array(
            z.object({
              providerAttempts: z
                .array(
                  z.object({
                    provider: z.string().max(80).optional(),
                    inferenceEndpoint: z
                      .object({
                        geoRegion: z.string().max(20),
                      })
                      .nullish(),
                  }),
                )
                .max(32)
                .optional(),
            }),
          )
          .max(32)
          .optional(),
      })
      .optional(),
  }),
});

/** Retain only routing evidence, never raw provider metadata or request bodies. */
export function sokoBotInferenceEvidence(metadata: unknown) {
  const parsed = routingSchema.safeParse(metadata);
  const routing = parsed.success ? parsed.data.gateway.routing : undefined;
  const attempts =
    routing?.modelAttempts?.flatMap((attempt) =>
      (attempt.providerAttempts ?? []).map((provider) => ({
        provider: provider.provider ?? null,
        region: provider.inferenceEndpoint?.geoRegion ?? null,
      })),
    ) ?? [];
  return {
    policyVersion: SOKO_BOT_MODEL_POLICY_VERSION,
    requestedRegion: "eu",
    finalProvider: routing?.finalProvider ?? null,
    attempts,
    regionStatus: attempts.some(
      (attempt) => attempt.region && attempt.region !== "eu",
    )
      ? "MISMATCH"
      : attempts.length === 0 || attempts.some((attempt) => !attempt.region)
        ? "UNKNOWN"
        : "EU",
  };
}

/** Missing metadata is not routing proof; explicit contrary evidence is fatal. */
export function assertSokoBotInferenceRegion(
  metadata: unknown,
  options: { model: string; role: SokoBotModelRole },
): void {
  if (options.role === "agent" && isSokoBotGlobalAgentModel(options.model))
    return;
  if (sokoBotInferenceEvidence(metadata).regionStatus === "MISMATCH") {
    throw new SokoBotModelPolicyError();
  }
}
