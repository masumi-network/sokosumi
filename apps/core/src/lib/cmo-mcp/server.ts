import {
  type CallToolResult,
  McpServer,
  ProtocolError,
  ProtocolErrorCode,
  ResourceNotFoundError,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import type { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import { CMO_BRAND_SECTION_KEYS } from "@sokosumi/soko-bot";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";

import {
  PROJECT_SOCIAL_PROVIDERS,
  type ProjectSocialProvider,
} from "@/config/social-providers";
import { tikTokPostSettingsSchema } from "@/schemas/social-post.schema";
import {
  confirmBrandBrain,
  getBrandBrain,
  parseBrandBrain,
  saveBrandBrain,
} from "@/services/brand-brain.service";
import { getCmoCatalog } from "@/services/cmo-catalog.service";
import { startCmoPlanCheckout } from "@/services/cmo-checkout.service";
import {
  CmoConflictError,
  CmoError,
  CmoForbiddenError,
  CmoNotFoundError,
  listCusosForUser,
  startCmoProductionForProject,
} from "@/services/cmo-cuso.service";
import {
  approveCmoDraft,
  declineCmoDraft,
  editCmoDraft,
} from "@/services/cmo-drafts.service";
import {
  answerCmoBrandQuestion,
  applyCmoPlanAnswers,
  fixCmoBrandSection,
  pauseCmoCalendarEntry,
  requestCmoStrategy,
  requireCmoStrategyFitted,
} from "@/services/cmo-strategy.service";
import {
  answerMarketingStrategyQuestion,
  approveMarketingStrategy,
  newestMarketingStrategy,
} from "@/services/marketing-strategy.service";
import { initiateProjectSocialConnection } from "@/services/project-social-connections.service";

import type { CmoMcpCaller } from "./auth";
import { signCmoSocialCallbackState } from "./callbacks";
import { listCmoMcpChatHistory, sendCmoMcpChatMessage } from "./chat";
import {
  CmoMcpRegisterError,
  cusoRegisterInputSchema,
  registerCusoForAgent,
} from "./register";
import { cmoMcpCallbackUrl } from "./resource";
import { CMO_MCP_INSTRUCTIONS, readCmoMcpSkills } from "./skills";
import {
  assertCmoMcpPaidForWork,
  CMO_MCP_STATUS_SECTIONS,
  CMO_MCP_WAIT_TARGETS,
  formatCmoMcpStatus,
  requireCmoMcpCuso,
  requireCmoMcpOverview,
  waitForCmoMcpTarget,
} from "./status";

export interface CmoMcpRequestContext {
  caller: CmoMcpCaller | null;
  clientIp: string;
  requestUrl: string;
  hostHeader: string | null;
  /** Optional test override for `cuso_wait` polling interval. */
  waitPollIntervalMs?: number;
}

const brandSectionSchema = z.enum(CMO_BRAND_SECTION_KEYS);
const socialProviderSchema = z.enum(
  Object.keys(PROJECT_SOCIAL_PROVIDERS) as [
    ProjectSocialProvider,
    ...ProjectSocialProvider[],
  ],
);

function jsonToolResult(payload: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function errorToolResult(
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): CallToolResult {
  const safeMessage = sanitizeCmoErrorMessage(message);
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify(
          { error: code, message: safeMessage, ...extra },
          null,
          2,
        ),
      },
    ],
  };
}

/**
 * Ensures zero non-CMO branding or internal URLs leak through error text.
 */
export function sanitizeCmoErrorMessage(message: string): string {
  return message
    .replace(/https?:\/\/[^\s]*sokosumi\.com[^\s]*/gi, "CMO.xyz")
    .replace(/sokosumi/gi, "CMO.xyz");
}

function mapToolError(error: unknown): CallToolResult {
  if (error instanceof CmoMcpRegisterError) {
    return errorToolResult(
      error.code,
      error.message,
      error.retryAfterSeconds
        ? { retryAfterSeconds: error.retryAfterSeconds }
        : undefined,
    );
  }
  if (error instanceof CmoForbiddenError) {
    return errorToolResult("forbidden", error.message);
  }
  if (error instanceof CmoNotFoundError) {
    return errorToolResult("not_found", error.message);
  }
  if (error instanceof CmoConflictError) {
    return errorToolResult("conflict", error.message);
  }
  if (error instanceof CmoError) {
    return errorToolResult("cmo_error", error.message);
  }
  if (error instanceof HTTPException) {
    const code =
      error.status === 401
        ? "unauthorized"
        : error.status === 403
          ? "forbidden"
          : error.status === 404
            ? "not_found"
            : error.status === 409
              ? "conflict"
              : error.status === 422
                ? "invalid_input"
                : error.status === 503
                  ? "service_unavailable"
                  : "request_failed";
    return errorToolResult(code, error.message || "Request failed.");
  }
  return errorToolResult(
    "internal_error",
    "CMO.xyz could not complete that action right now. Please try again.",
  );
}

function requireAuthenticatedCaller(
  context: CmoMcpRequestContext,
): CmoMcpCaller {
  if (!context.caller) {
    throw new CmoForbiddenError(
      "Authentication required. Pass Authorization: Bearer <agentToken> or sign in via OAuth, or call cuso_register to create a new Cuso.",
    );
  }
  return context.caller;
}

function runTool(
  fn: () => Promise<CallToolResult> | CallToolResult,
): Promise<CallToolResult> {
  return Promise.resolve()
    .then(fn)
    .catch((error) => mapToolError(error));
}

function resolveTemplateVariable(
  variables: Record<string, string | string[]>,
  key: string,
): string {
  const value = variables[key];
  const resolved = Array.isArray(value) ? value[0] : value;
  if (!resolved) {
    throw new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      `Missing resource parameter: ${key}`,
    );
  }
  return resolved;
}

/**
 * Creates a stateless per-request CMO.xyz (Cuso) MCP server with:
 * - Official SEP-2640 Skills (`SkillsExtension` with `skill://cuso/{slug}/SKILL.md`)
 * - 14 curated Phase 1 tools
 * - 7 live read-only `cuso://` resources & templates
 * - 3 operational MCP prompts
 */
export function createCmoMcpServer(
  context: CmoMcpRequestContext,
  skillCatalog: SkillCatalog,
): McpServer {
  const server = new McpServer(
    { name: "cmo-xyz", version: "1.0.0" },
    { instructions: CMO_MCP_INSTRUCTIONS },
  );

  // Attach official SEP-2640 skills extension before connecting: registers
  // `skills/list`, `skills/get`, `skill://cuso/{slug}/SKILL.md` resources,
  // SHA-256 digests, and `capabilities.extensions["io.modelcontextprotocol/skills"]`.
  skillCatalog.attach(server);

  // ===========================================================================
  // 1. cuso_register (unauthenticated Polar-first bootstrap)
  // ===========================================================================
  server.registerTool(
    "cuso_register",
    {
      title: "Register a new CMO.xyz Cuso",
      description:
        "Provisions a new CMO.xyz owner account and pending Cuso for a website without starting any paid LLM research yet. Returns a scoped agentToken (use as Authorization: Bearer) and a direct Polar checkoutUrl. Once Polar confirms payment, Cuso starts Brand Brain research automatically.",
      inputSchema: cusoRegisterInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (args) =>
      runTool(async () => {
        const result = await registerCusoForAgent({
          args,
          clientIp: context.clientIp,
          requestUrl: context.requestUrl,
          hostHeader: context.hostHeader,
        });
        return jsonToolResult({ ...result });
      }),
  );

  // ===========================================================================
  // 2. cuso_list
  // ===========================================================================
  server.registerTool(
    "cuso_list",
    {
      title: "List Cusos",
      description:
        "Lists live CMO.xyz Cuso projects accessible to the authenticated caller.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    () =>
      runTool(async () => {
        const caller = requireAuthenticatedCaller(context);
        const all = await listCusosForUser(caller.userId);
        const items = caller.boundProjectId
          ? all.filter((item) => item.projectId === caller.boundProjectId)
          : all;
        return jsonToolResult({
          cusos: items.map((item) => ({
            projectId: item.projectId,
            businessName: item.businessName,
            websiteUrl: item.websiteUrl,
            organizationId: item.organizationId,
            organizationName: item.organizationName,
            hiring: item.hiring,
            createdAt: item.createdAt.toISOString(),
          })),
        });
      }),
  );

  // ===========================================================================
  // 3. cuso_get_status
  // ===========================================================================
  server.registerTool(
    "cuso_get_status",
    {
      title: "Get Cuso status",
      description:
        "Reads Cuso's current lifecycle stage and a focused slice of state: overview, brand_brain, strategy, calendar, production, drafts, channels, or billing.",
      inputSchema: z.object({
        projectId: z.string().uuid(),
        section: z
          .enum(CMO_MCP_STATUS_SECTIONS)
          .default("overview")
          .describe("Focused state slice to return."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args) =>
      runTool(async () => {
        const caller = requireAuthenticatedCaller(context);
        const overview = await requireCmoMcpOverview(caller, args.projectId);
        return jsonToolResult(formatCmoMcpStatus(overview, args.section));
      }),
  );

  // ===========================================================================
  // 4. cuso_wait (bounded polling with notifications/progress)
  // ===========================================================================
  server.registerTool(
    "cuso_wait",
    {
      title: "Wait for Cuso background work",
      description:
        "Waits up to 25 seconds for asynchronous CMO.xyz work (subscription confirmation, Brand Brain research, strategy generation, a chat/edit turn, or monthly production) while emitting MCP progress notifications. Call again if timedOut is true.",
      inputSchema: z.object({
        projectId: z.string().uuid(),
        target: z.enum(CMO_MCP_WAIT_TARGETS),
        turnId: z
          .string()
          .min(1)
          .optional()
          .describe("Specific turn ID to wait on when target is 'turn'."),
        timeoutSeconds: z
          .number()
          .int()
          .min(1)
          .max(25)
          .default(20)
          .describe("Maximum wait window in seconds (1 to 25)."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args, ctx) =>
      runTool(async () => {
        const caller = requireAuthenticatedCaller(context);
        const progressToken = ctx.mcpReq._meta?.progressToken;
        const result = await waitForCmoMcpTarget({
          caller,
          projectId: args.projectId,
          target: args.target,
          ...(args.turnId ? { turnId: args.turnId } : {}),
          timeoutSeconds: args.timeoutSeconds,
          ...(context.waitPollIntervalMs !== undefined
            ? { pollIntervalMs: context.waitPollIntervalMs }
            : {}),
          signal: ctx.mcpReq.signal,
          onProgress:
            progressToken !== undefined
              ? async ({ progress, total, message }) => {
                  await ctx.mcpReq
                    .notify({
                      method: "notifications/progress",
                      params: {
                        progressToken,
                        progress,
                        total,
                        message,
                      },
                    })
                    .catch(() => undefined);
                }
              : undefined,
        });
        return jsonToolResult(result);
      }),
  );

  // ===========================================================================
  // 5. cuso_brand_update
  // ===========================================================================
  server.registerTool(
    "cuso_brand_update",
    {
      title: "Update or confirm Brand Brain",
      description:
        "Confirms the Brand Brain, answers one of Cuso's yes/no Brand Brain questions, requests a targeted section fix, or updates summary/audience/tone copy directly.",
      inputSchema: z.object({
        projectId: z.string().uuid(),
        action: z.enum([
          "confirm",
          "answer_question",
          "request_fix",
          "update_copy",
        ]),
        questionId: z
          .string()
          .min(1)
          .optional()
          .describe("Required for action='answer_question'."),
        answer: z
          .enum(["yes", "no", "unsure"])
          .optional()
          .describe("Required for action='answer_question'."),
        section: brandSectionSchema
          .optional()
          .describe("Required for action='request_fix'."),
        note: z
          .string()
          .trim()
          .min(1)
          .max(1_000)
          .optional()
          .describe(
            "Correction note for action='request_fix' or optional detail for action='answer_question'.",
          ),
        summary: z
          .string()
          .trim()
          .min(1)
          .max(1_000)
          .optional()
          .describe("Updated brand summary for action='update_copy'."),
        audience: z
          .array(z.string().trim().min(1).max(300))
          .min(1)
          .max(20)
          .optional()
          .describe(
            "Updated target audience segments for action='update_copy'.",
          ),
        tone: z
          .string()
          .trim()
          .min(1)
          .max(500)
          .optional()
          .describe("Updated brand voice tone for action='update_copy'."),
        approvedLines: z
          .array(z.string().trim().min(1).max(400))
          .max(12)
          .optional()
          .describe("Approved example lines for action='update_copy'."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (args) =>
      runTool(async () => {
        const caller = requireAuthenticatedCaller(context);
        const cuso = await requireCmoMcpCuso(caller, args.projectId);

        if (args.action === "confirm") {
          const confirmed = await confirmBrandBrain(
            cuso.projectId,
            caller.userId,
          );
          return jsonToolResult({
            action: "confirm",
            projectId: cuso.projectId,
            confirmedAt: confirmed.confirmedAt?.toISOString() ?? null,
            nextAction:
              "Brand Brain confirmed. Call cuso_strategy_request to generate the 4-week marketing strategy.",
          });
        }

        if (args.action === "answer_question") {
          if (!args.questionId || !args.answer) {
            return errorToolResult(
              "invalid_input",
              "questionId and answer are required when action is 'answer_question'.",
            );
          }
          if (args.answer === "no") {
            await assertCmoMcpPaidForWork(cuso);
          }
          await answerCmoBrandQuestion({
            userId: caller.userId,
            projectId: cuso.projectId,
            questionId: args.questionId,
            answer: args.answer,
            ...(args.note ? { note: args.note } : {}),
          });
          return jsonToolResult({
            action: "answer_question",
            projectId: cuso.projectId,
            questionId: args.questionId,
            answer: args.answer,
            saved: true,
          });
        }

        if (args.action === "request_fix") {
          if (!args.section || !args.note) {
            return errorToolResult(
              "invalid_input",
              "section and note are required when action is 'request_fix'.",
            );
          }
          await assertCmoMcpPaidForWork(cuso);
          const started = await fixCmoBrandSection({
            userId: caller.userId,
            projectId: cuso.projectId,
            section: args.section,
            note: args.note,
          });
          return jsonToolResult({
            action: "request_fix",
            projectId: cuso.projectId,
            section: args.section,
            turnId: "turnId" in started ? started.turnId : null,
            queued: !("turnId" in started),
          });
        }

        // action === "update_copy"
        if (
          !args.summary &&
          !args.audience &&
          !args.tone &&
          !args.approvedLines
        ) {
          return errorToolResult(
            "invalid_input",
            "Provide at least one of summary, audience, tone, or approvedLines for action='update_copy'.",
          );
        }
        const existingRow = await getBrandBrain(cuso.projectId);
        const existing = parseBrandBrain(existingRow?.body);
        if (!existing) {
          return errorToolResult(
            "conflict",
            "Brand Brain is not ready yet. Wait for Brand Brain research to finish before updating copy.",
          );
        }
        const updated = await saveBrandBrain(cuso.projectId, {
          brandBrain: {
            ...existing,
            ...(args.summary ? { summary: args.summary } : {}),
            ...(args.audience ? { audience: args.audience } : {}),
            voice: {
              ...existing.voice,
              ...(args.tone ? { tone: args.tone } : {}),
              ...(args.approvedLines ? { examples: args.approvedLines } : {}),
            },
          },
        });
        return jsonToolResult({
          action: "update_copy",
          projectId: cuso.projectId,
          updatedAt: updated.updatedAt?.toISOString() ?? null,
        });
      }),
  );

  // ===========================================================================
  // 6. cuso_strategy_request
  // ===========================================================================
  server.registerTool(
    "cuso_strategy_request",
    {
      title: "Request 4-week marketing strategy",
      description:
        "Asks Cuso to write or refresh the 4-week marketing strategy from the Brand Brain. Starts an asynchronous strategy turn.",
      inputSchema: z.object({
        projectId: z.string().uuid(),
        note: z
          .string()
          .trim()
          .max(2_000)
          .optional()
          .describe(
            "Optional guidance, campaign priorities, or changes to apply.",
          ),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (args) =>
      runTool(async () => {
        const caller = requireAuthenticatedCaller(context);
        const cuso = await requireCmoMcpCuso(caller, args.projectId);
        await assertCmoMcpPaidForWork(cuso);
        const started = await requestCmoStrategy({
          userId: caller.userId,
          projectId: cuso.projectId,
          ...(args.note ? { note: args.note } : {}),
        });
        return jsonToolResult({
          projectId: cuso.projectId,
          turnId: started.turnId,
          status: "planning",
          nextAction:
            "Call cuso_wait with target='strategy' to wait for Cuso to finish writing the plan.",
        });
      }),
  );

  // ===========================================================================
  // 7. cuso_strategy_answer_question
  // ===========================================================================
  server.registerTool(
    "cuso_strategy_answer_question",
    {
      title: "Answer strategy assumption question",
      description:
        "Records the owner's answer to a yes/no question on the current strategy draft, and optionally triggers Cuso to patch the strategy around the answers.",
      inputSchema: z.object({
        projectId: z.string().uuid(),
        strategyId: z
          .string()
          .uuid()
          .optional()
          .describe("Defaults to the newest strategy version when omitted."),
        questionId: z.string().min(1),
        answer: z.enum(["yes", "no", "unsure"]),
        note: z.string().trim().max(1_000).optional(),
        applyChanges: z
          .boolean()
          .default(false)
          .describe(
            "Set true after recording answers to ask Cuso to update the strategy immediately.",
          ),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (args) =>
      runTool(async () => {
        const caller = requireAuthenticatedCaller(context);
        const cuso = await requireCmoMcpCuso(caller, args.projectId);
        const targetStrategyId =
          args.strategyId ??
          (await newestMarketingStrategy(cuso.projectId))?.id;
        if (!targetStrategyId) {
          return errorToolResult(
            "not_found",
            "No marketing strategy exists for this project yet.",
          );
        }
        await answerMarketingStrategyQuestion({
          projectId: cuso.projectId,
          strategyId: targetStrategyId,
          questionId: args.questionId,
          answer: args.answer,
          ...(args.note ? { note: args.note } : {}),
        });
        let appliedTurnId: string | null = null;
        if (args.applyChanges) {
          await assertCmoMcpPaidForWork(cuso);
          const started = await applyCmoPlanAnswers({
            userId: caller.userId,
            projectId: cuso.projectId,
          });
          appliedTurnId = started.turnId;
        }
        return jsonToolResult({
          projectId: cuso.projectId,
          strategyId: targetStrategyId,
          questionId: args.questionId,
          answer: args.answer,
          appliedTurnId,
        });
      }),
  );

  // ===========================================================================
  // 8. cuso_strategy_approve (ADR 0077 explicit human confirmation gate)
  // ===========================================================================
  server.registerTool(
    "cuso_strategy_approve",
    {
      title: "Approve marketing strategy",
      description:
        "Approves the current 4-week marketing strategy and starts monthly content production. Requires an organization owner or admin and explicit human confirmation (confirm: true).",
      inputSchema: z.object({
        projectId: z.string().uuid(),
        strategyId: z
          .string()
          .uuid()
          .optional()
          .describe("Defaults to the newest strategy version when omitted."),
        confirm: z
          .boolean()
          .describe(
            "Must be true only after the human owner explicitly approved this strategy.",
          ),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (args) =>
      runTool(async () => {
        const caller = requireAuthenticatedCaller(context);
        const cuso = await requireCmoMcpCuso(caller, args.projectId);
        if (args.confirm !== true) {
          return errorToolResult(
            "confirmation_required",
            "Strategy approval commits Cuso to produce and schedule the month. Present the strategy summary to the human owner first, then call cuso_strategy_approve with confirm: true.",
          );
        }
        const targetStrategyId =
          args.strategyId ??
          (await newestMarketingStrategy(cuso.projectId))?.id;
        if (!targetStrategyId) {
          return errorToolResult(
            "not_found",
            "No marketing strategy exists for this project yet.",
          );
        }
        await requireCmoStrategyFitted(cuso, targetStrategyId);
        const approved = await approveMarketingStrategy({
          userId: caller.userId,
          projectId: cuso.projectId,
          workspaceId: cuso.workspaceId,
          strategyId: targetStrategyId,
        });
        await startCmoProductionForProject(cuso.projectId);
        return jsonToolResult({
          projectId: cuso.projectId,
          strategyId: approved.id,
          approvedAt: approved.approvedAt?.toISOString() ?? null,
          status: "producing",
          nextAction:
            "Strategy approved and monthly production started. Call cuso_wait(target='production') or connect social channels with cuso_connect_channel.",
        });
      }),
  );

  // ===========================================================================
  // 9. cuso_get_checkout_link
  // ===========================================================================
  server.registerTool(
    "cuso_get_checkout_link",
    {
      title: "Get Polar subscription checkout link",
      description:
        "Creates a direct Polar checkout URL for this Cuso's CMO.xyz subscription so the human owner can subscribe without visiting a web dashboard.",
      inputSchema: z.object({
        projectId: z.string().uuid(),
        planTier: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe("Preferred CMO.xyz plan tier."),
        billingInterval: z.enum(["month", "year"]).default("month"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (args) =>
      runTool(async () => {
        const caller = requireAuthenticatedCaller(context);
        const cuso = await requireCmoMcpCuso(caller, args.projectId);
        const doneBase = cmoMcpCallbackUrl(
          "/callbacks/polar-done",
          context.requestUrl,
          context.hostHeader,
        );
        const returnUrl = new URL(doneBase);
        returnUrl.searchParams.set("projectId", cuso.projectId);
        const backUrl = new URL(doneBase);
        backUrl.searchParams.set("projectId", cuso.projectId);
        backUrl.searchParams.set("cancelled", "1");

        const [checkout, catalog] = await Promise.all([
          startCmoPlanCheckout({
            userId: caller.userId,
            projectId: cuso.projectId,
            interval: args.billingInterval,
            ...(args.planTier ? { tier: args.planTier } : {}),
            returnUrl: returnUrl.href,
            backUrl: backUrl.href,
          }),
          getCmoCatalog().catch(() => null),
        ]);

        return jsonToolResult({
          projectId: cuso.projectId,
          checkoutUrl: checkout.url,
          billingInterval: args.billingInterval,
          planTier: args.planTier ?? null,
          availablePlans:
            catalog?.plans
              .filter((plan) => plan.interval === args.billingInterval)
              .map((plan) => ({
                tier: plan.tier,
                name: plan.name,
                interval: plan.interval,
                credits: plan.credits,
                priceAmount: plan.priceAmount,
                currency: plan.currency,
              })) ?? [],
          instructions:
            "Share checkoutUrl with the human owner. After paying they will see a 'Subscribed' confirmation page and can close the tab. Call cuso_wait(target='subscription') to confirm activation.",
        });
      }),
  );

  // ===========================================================================
  // 10. cuso_connect_channel (direct provider OAuth + signed callback)
  // ===========================================================================
  server.registerTool(
    "cuso_connect_channel",
    {
      title: "Connect a social channel",
      description:
        "Generates a direct social OAuth link for X, LinkedIn, Instagram, Facebook, YouTube, or TikTok. The signed callback finalizes the connection directly without a web dashboard login.",
      inputSchema: z.object({
        projectId: z.string().uuid(),
        provider: socialProviderSchema,
        action: z.enum(["connect", "reconnect", "replace"]).default("connect"),
        socialConnectionId: z
          .string()
          .uuid()
          .optional()
          .describe(
            "Required when action is 'reconnect' or 'replace' (from cuso_get_status section='channels').",
          ),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (args) =>
      runTool(async () => {
        const caller = requireAuthenticatedCaller(context);
        const cuso = await requireCmoMcpCuso(caller, args.projectId);

        if (args.action !== "connect" && !args.socialConnectionId) {
          return errorToolResult(
            "invalid_input",
            "socialConnectionId is required when action is 'reconnect' or 'replace'.",
          );
        }

        const state = signCmoSocialCallbackState({
          userId: caller.userId,
          projectId: cuso.projectId,
          workspaceId: cuso.workspaceId,
          provider: args.provider,
        });
        const callbackUrl = new URL(
          cmoMcpCallbackUrl(
            "/callbacks/social",
            context.requestUrl,
            context.hostHeader,
          ),
        );
        callbackUrl.searchParams.set("state", state);

        const initiated = await initiateProjectSocialConnection(
          args.action === "connect"
            ? {
                projectId: cuso.projectId,
                workspaceId: cuso.workspaceId,
                userId: caller.userId,
                action: "connect",
                provider: args.provider,
                callbackUrl: callbackUrl.href,
                accountChoice: true,
              }
            : {
                projectId: cuso.projectId,
                workspaceId: cuso.workspaceId,
                userId: caller.userId,
                action: args.action,
                socialConnectionId: args.socialConnectionId as string,
                callbackUrl: callbackUrl.href,
                accountChoice: true,
              },
        );

        return jsonToolResult({
          projectId: cuso.projectId,
          provider: args.provider,
          connectionId: initiated.connectionId,
          connectUrl: initiated.redirectUrl,
          instructions:
            "Send connectUrl to the human owner. After authorizing in their browser (and picking a Page if prompted), they will see a 'Connected' confirmation and can close the tab. Check cuso_get_status(section='channels') to verify.",
        });
      }),
  );

  // ===========================================================================
  // 11. cuso_chat_send
  // ===========================================================================
  server.registerTool(
    "cuso_chat_send",
    {
      title: "Send a message to Cuso",
      description:
        "Sends a message into Cuso's shared room with MCP provenance and triggers Cuso asynchronously. Use cuso_wait(target='turn') and cuso_chat_history to read Cuso's reply.",
      inputSchema: z.object({
        projectId: z.string().uuid(),
        message: z.string().trim().min(1).max(8_000),
        clientMessageId: z
          .string()
          .trim()
          .min(1)
          .max(128)
          .optional()
          .describe("Optional idempotency key to avoid duplicate sends."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (args) =>
      runTool(async () => {
        const caller = requireAuthenticatedCaller(context);
        const cuso = await requireCmoMcpCuso(caller, args.projectId);
        await assertCmoMcpPaidForWork(cuso);
        const sent = await sendCmoMcpChatMessage({
          cuso,
          userId: caller.userId,
          content: args.message,
          clientMessageId: args.clientMessageId,
        });
        return jsonToolResult({
          projectId: cuso.projectId,
          ...sent,
          dispatched: true,
          nextAction:
            "Call cuso_wait(target='turn') to wait for Cuso's response, then read cuso_chat_history.",
        });
      }),
  );

  // ===========================================================================
  // 12. cuso_chat_history
  // ===========================================================================
  server.registerTool(
    "cuso_chat_history",
    {
      title: "Read Cuso chat history",
      description:
        "Reads recent messages from Cuso's shared room in chronological order.",
      inputSchema: z.object({
        projectId: z.string().uuid(),
        limit: z.number().int().min(1).max(50).default(20),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args) =>
      runTool(async () => {
        const caller = requireAuthenticatedCaller(context);
        const cuso = await requireCmoMcpCuso(caller, args.projectId);
        const history = await listCmoMcpChatHistory({
          cuso,
          limit: args.limit,
        });
        return jsonToolResult({
          projectId: cuso.projectId,
          ...history,
        });
      }),
  );

  // ===========================================================================
  // 13. cuso_draft_manage (optimistic revision + ADR 0077 safety boundaries)
  // ===========================================================================
  server.registerTool(
    "cuso_draft_manage",
    {
      title: "Edit, approve, decline, or pause a post draft",
      description:
        "Edits a waiting draft with optimistic revision checking, or approves, declines, or pauses a calendar entry. Approving, declining, or pausing requires explicit human confirmation (confirm: true).",
      inputSchema: z.object({
        projectId: z.string().uuid(),
        postId: z
          .string()
          .min(1)
          .describe(
            "Social post ID (or calendar entry ID when action='pause_calendar_entry').",
          ),
        action: z.enum(["edit", "approve", "decline", "pause_calendar_entry"]),
        expectedRevision: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe(
            "Current post revision from cuso_get_status(section='drafts'). Required for edit, approve, and decline.",
          ),
        text: z
          .string()
          .trim()
          .min(1)
          .max(10_000)
          .optional()
          .describe("Updated copy for action='edit'."),
        confirm: z
          .boolean()
          .optional()
          .describe(
            "Must be true only after explicit human confirmation for approve, decline, or pause_calendar_entry.",
          ),
        tikTokSettings: tikTokPostSettingsSchema
          .optional()
          .describe(
            "Required when approving a TikTok video post (creator consent and privacy choices).",
          ),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (args) =>
      runTool(async () => {
        const caller = requireAuthenticatedCaller(context);
        const cuso = await requireCmoMcpCuso(caller, args.projectId);

        if (args.action === "edit") {
          if (args.expectedRevision === undefined || !args.text) {
            return errorToolResult(
              "invalid_input",
              "expectedRevision and text are required when action is 'edit'.",
            );
          }
          await editCmoDraft({
            userId: caller.userId,
            projectId: cuso.projectId,
            postId: args.postId,
            revision: args.expectedRevision,
            text: args.text,
          });
          return jsonToolResult({
            projectId: cuso.projectId,
            postId: args.postId,
            action: "edit",
            updated: true,
          });
        }

        if (args.confirm !== true) {
          return errorToolResult(
            "confirmation_required",
            `Action '${args.action}' changes external publishing state. Show the exact post text and channel to the human owner first, then retry with confirm: true.`,
          );
        }

        if (args.action === "pause_calendar_entry") {
          await pauseCmoCalendarEntry({
            userId: caller.userId,
            projectId: cuso.projectId,
            entryId: args.postId,
          });
          return jsonToolResult({
            projectId: cuso.projectId,
            entryId: args.postId,
            action: "pause_calendar_entry",
            paused: true,
          });
        }

        if (args.expectedRevision === undefined) {
          return errorToolResult(
            "invalid_input",
            `expectedRevision is required when action is '${args.action}'.`,
          );
        }

        if (args.action === "approve") {
          await approveCmoDraft({
            userId: caller.userId,
            projectId: cuso.projectId,
            postId: args.postId,
            revision: args.expectedRevision,
            ...(args.tikTokSettings
              ? { tikTokSettings: args.tikTokSettings }
              : {}),
          });
          return jsonToolResult({
            projectId: cuso.projectId,
            postId: args.postId,
            action: "approve",
            approved: true,
          });
        }

        await declineCmoDraft({
          userId: caller.userId,
          projectId: cuso.projectId,
          postId: args.postId,
          revision: args.expectedRevision,
        });
        return jsonToolResult({
          projectId: cuso.projectId,
          postId: args.postId,
          action: "decline",
          declined: true,
        });
      }),
  );

  // ===========================================================================
  // 14. cuso_skills_read (universal fallback alongside SEP-2640 skills/list)
  // ===========================================================================
  server.registerTool(
    "cuso_skills_read",
    {
      title: "Read CMO.xyz agent skills",
      description:
        "Lists all bundled CMO.xyz workflow skills (with skill:// URIs and SHA-256 digests) or returns the full Markdown of one skill by slug.",
      inputSchema: z.object({
        slug: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe(
            "Optional skill slug (onboarding, strategy-and-calendar, chat-and-async, daily-operations, channels-and-billing).",
          ),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args) =>
      runTool(() => {
        const found = readCmoMcpSkills(args.slug);
        if (!found) {
          return errorToolResult(
            "not_found",
            `Unknown CMO.xyz skill '${args.slug}'. Call cuso_skills_read without a slug to list available skills.`,
          );
        }
        return jsonToolResult(found);
      }),
  );

  // ===========================================================================
  // Live read-only MCP Resources & Templates (`cuso://`)
  // ===========================================================================
  server.registerResource(
    "cmo-cusos",
    "cuso://cusos",
    {
      title: "CMO.xyz Cusos",
      description: "Live list of Cuso projects accessible to the caller.",
      mimeType: "application/json",
    },
    async (uri) => {
      const caller = requireAuthenticatedCaller(context);
      const all = await listCusosForUser(caller.userId);
      const items = caller.boundProjectId
        ? all.filter((item) => item.projectId === caller.boundProjectId)
        : all;
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(
              {
                cusos: items.map((item) => ({
                  projectId: item.projectId,
                  businessName: item.businessName,
                  websiteUrl: item.websiteUrl,
                  hiring: item.hiring,
                  createdAt: item.createdAt.toISOString(),
                })),
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  const registerProjectSectionResource = (
    name: string,
    template: string,
    title: string,
    description: string,
    section: (typeof CMO_MCP_STATUS_SECTIONS)[number],
  ) => {
    server.registerResource(
      name,
      new ResourceTemplate(template, { list: undefined }),
      {
        title,
        description,
        mimeType: "application/json",
      },
      async (uri, variables) => {
        const caller = requireAuthenticatedCaller(context);
        const projectId = resolveTemplateVariable(variables, "projectId");
        try {
          const overview = await requireCmoMcpOverview(caller, projectId);
          return {
            contents: [
              {
                uri: uri.href,
                mimeType: "application/json",
                text: JSON.stringify(
                  formatCmoMcpStatus(overview, section),
                  null,
                  2,
                ),
              },
            ],
          };
        } catch (error) {
          if (error instanceof CmoNotFoundError) {
            throw new ResourceNotFoundError(uri.href, error.message);
          }
          throw error;
        }
      },
    );
  };

  registerProjectSectionResource(
    "cmo-project-overview",
    "cuso://projects/{projectId}/overview",
    "Cuso project overview",
    "Live stage, billing summary, production summary, and active channels for a Cuso project.",
    "overview",
  );
  registerProjectSectionResource(
    "cmo-project-brand-brain",
    "cuso://projects/{projectId}/brand-brain",
    "Cuso Brand Brain",
    "Brand Brain sections, positioning, voice, and open questions for a Cuso project.",
    "brand_brain",
  );
  registerProjectSectionResource(
    "cmo-project-strategy-current",
    "cuso://projects/{projectId}/strategy/current",
    "Cuso current strategy",
    "Newest 4-week marketing strategy draft or approved strategy for a Cuso project.",
    "strategy",
  );
  registerProjectSectionResource(
    "cmo-project-calendar",
    "cuso://projects/{projectId}/calendar",
    "Cuso content calendar",
    "Scheduled and planned posts, revisions, and media links for a Cuso project.",
    "calendar",
  );
  registerProjectSectionResource(
    "cmo-project-production-status",
    "cuso://projects/{projectId}/production/status",
    "Cuso production status",
    "Live writing, visual generation, and post status counts for a Cuso project.",
    "production",
  );

  server.registerResource(
    "cmo-project-chat-recent",
    new ResourceTemplate("cuso://projects/{projectId}/chat/recent", {
      list: undefined,
    }),
    {
      title: "Cuso recent chat",
      description: "Recent messages from Cuso's shared room.",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const caller = requireAuthenticatedCaller(context);
      const projectId = resolveTemplateVariable(variables, "projectId");
      try {
        const cuso = await requireCmoMcpCuso(caller, projectId);
        const history = await listCmoMcpChatHistory({ cuso, limit: 25 });
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "application/json",
              text: JSON.stringify({ projectId, ...history }, null, 2),
            },
          ],
        };
      } catch (error) {
        if (error instanceof CmoNotFoundError) {
          throw new ResourceNotFoundError(uri.href, error.message);
        }
        throw error;
      }
    },
  );

  // ===========================================================================
  // MCP Prompts (3 core workflows)
  // ===========================================================================
  server.registerPrompt(
    "onboard-cuso",
    {
      title: "Onboard Cuso (Zero-Website)",
      description:
        "Guides an agent through registering a CMO.xyz Cuso Polar-first, confirming the Brand Brain, approving the strategy, and connecting channels.",
      argsSchema: z.object({
        websiteUrl: z
          .string()
          .optional()
          .describe("Business website URL to hire Cuso for."),
        ownerEmail: z
          .string()
          .optional()
          .describe("Owner email for Polar-first self-registration."),
      }),
    },
    (args) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: [
              "Follow the CMO.xyz onboarding skill (`skill://cuso/onboarding/SKILL.md` or `cuso_skills_read({ slug: 'onboarding' })`) to onboard Cuso without sending the owner to any web dashboard.",
              args.websiteUrl ? `Website: ${args.websiteUrl}` : "",
              args.ownerEmail ? `Owner email: ${args.ownerEmail}` : "",
              "Start by checking authentication (`cuso_list` if authenticated, or `cuso_register` if registering a brand-new owner). Always ask for explicit human confirmation before approving the strategy.",
            ]
              .filter(Boolean)
              .join("\n"),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "daily-cmo-briefing",
    {
      title: "Daily CMO Briefing",
      description:
        "Summarizes Cuso's billing health, production progress, connected channels, upcoming scheduled posts, waiting drafts, and recent Cuso messages.",
      argsSchema: z.object({
        projectId: z.string().uuid().describe("CMO.xyz project ID."),
      }),
    },
    (args) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: [
              `Prepare a concise daily CMO briefing for CMO.xyz project ${args.projectId}.`,
              "1. Read `cuso_get_status` with `section: 'overview'` and `section: 'drafts'`.",
              "2. Read `cuso_chat_history` with `limit: 15` to surface any open questions from Cuso.",
              "3. Summarize: current stage, billing/credits status, production progress, active channels, upcoming scheduled posts, waiting drafts needing approval, and recommended next actions.",
              "Do not approve, decline, or pause any post until the owner confirms.",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "review-waiting-drafts",
    {
      title: "Review Waiting Drafts",
      description:
        "Fetches posts waiting for owner approval and walks through edits or explicit per-post confirmation.",
      argsSchema: z.object({
        projectId: z.string().uuid().describe("CMO.xyz project ID."),
      }),
    },
    (args) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: [
              `Review all posts waiting for owner approval on CMO.xyz project ${args.projectId}.`,
              "1. Call `cuso_get_status` with `section: 'drafts'`.",
              "2. Present each waiting draft with its provider, scheduled time, copy, media count, and revision.",
              "3. Ask the owner which drafts to edit (`cuso_draft_manage` with `action: 'edit'` and `expectedRevision`), approve (`action: 'approve'`, `confirm: true`), or decline (`action: 'decline'`, `confirm: true`).",
              "Never approve or decline any post without explicit confirmation from the owner.",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  return server;
}
