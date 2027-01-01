"use server";

import type {
  Connections,
  SokoBotIntegrationCatalogEntry,
} from "@sokosumi/core-client";
import {
  type InstallSokoBotSkillResponse,
  type SokoBot,
  type SokoBotConversation,
  type SokoBotDeletionResult,
  type SokoBotLabRun,
  type SokoBotLabTaskEvent,
  type SokoBotLabVerdict,
  type SokoBotMemory,
  type SokoBotPendingDecision,
  type SokoBotSchedule,
  SokoBotScope,
  type SokoBotSkillBrowse,
  type SokoBotSkillSearchResult,
  type SokoBotUncertainAction,
  SokoBotUncertainActionOutcome,
  type StartSokoBotTurnResponse,
} from "@sokosumi/core-client";
import { avatarCodeSchema } from "@sokosumi/soko-bot";
import { err, ok } from "neverthrow";
import { refresh, revalidatePath } from "next/cache";
import * as z from "zod";
import {
  type ActionResultDto,
  toActionResult,
} from "@/lib/actions/action-result";
import type { ActionError } from "@/lib/actions/errors/action-error";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import {
  CoreApiRequestError,
  toCoreApiActionError,
} from "@/lib/clients/core.client";
import { sokoBotService } from "@/lib/services/soko-bot.service";
import {
  SOKO_BOT_BUSY_ERROR_CODE,
  sokoBotConsoleRoute,
} from "@/lib/soko-bot/constants";
import {
  type AuthenticatedRequest,
  withSession,
} from "@/middleware/auth-middleware";

const createSokoBotSchema = z.object({
  name: z.string().trim().min(1).max(80),
  /** The look picked in the avatar studio; Core draws a random one if it is taken. */
  avatarCode: avatarCodeSchema.nullable().optional(),
  /** The creator's browser timezone; Core sets it on a new bot only. */
  timezone: z.string().min(1).max(64).optional(),
});

const startTurnSchema = z.object({
  clientTurnId: z.string().trim().min(1).max(128),
  message: z.string().trim().min(1).max(8000),
});

const scheduleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  timezone: z.string().trim().min(1).max(64),
  cronExpression: z.string().trim().min(1).max(64),
  prompt: z.string().trim().min(1).max(4000),
});

const updateScheduleSchema = z.object({
  scheduleId: z.string().trim().min(1),
  patch: scheduleSchema.partial().extend({ enabled: z.boolean().optional() }),
});

const idSchema = z.string().trim().min(1);

/** A shared bot's id; absent means the caller's own bot. */
const botIdSchema = z.string().uuid().optional();

const createScopedSokoBotSchema = createSokoBotSchema
  .extend({
    scope: z.enum(SokoBotScope),
    projectId: z.string().uuid().nullable().optional(),
    timezone: z.string().trim().min(1).max(64).optional(),
  })
  .refine(
    (input) =>
      (input.scope === SokoBotScope.PROJECT) === Boolean(input.projectId),
  );

/** Every action that can act on a shared bot takes its id as `botId`. */
interface BotScopedParams extends AuthenticatedRequest {
  botId?: unknown;
}

function invalidInput(): ActionError {
  return { code: CommonErrorCode.BAD_INPUT, message: "Invalid input" };
}

function mapTurnError(error: unknown): ActionError {
  if (error instanceof CoreApiRequestError && error.status === 409) {
    return { code: SOKO_BOT_BUSY_ERROR_CODE, message: error.message };
  }
  return toCoreApiActionError(error);
}

function revalidate(botId?: string) {
  revalidatePath(sokoBotConsoleRoute(botId));
  // Agents lists every bot, a Project's Bots tab its own.
  revalidatePath(AGENTS_ROUTE);
  if (botId) revalidatePath(PROJECT_BOTS_PAGE, "page");
}

const AGENTS_ROUTE = "/agents";
const PROJECT_BOTS_PAGE = "/projects/[projectId]/bots";

interface CreateSokoBotParams extends AuthenticatedRequest {
  input: unknown;
}

/** Create the user's Soko Bot, or reactivate an archived one. */
export const createSokoBotAction = withSession<
  CreateSokoBotParams,
  ActionResultDto<SokoBot, ActionError>
>(async ({ input }) => {
  const parsed = createSokoBotSchema.safeParse(input);
  if (!parsed.success) return toActionResult(err(invalidInput()));
  try {
    const bot = await sokoBotService.createOrUpdate(parsed.data);
    revalidate();
    return toActionResult(ok(bot));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

/** Create a personal, project or workspace bot from the roster. */
export const createScopedSokoBotAction = withSession<
  CreateSokoBotParams,
  ActionResultDto<SokoBot, ActionError>
>(async ({ input }) => {
  const parsed = createScopedSokoBotSchema.safeParse(input);
  if (!parsed.success) return toActionResult(err(invalidInput()));
  try {
    const bot = await sokoBotService.createScoped(parsed.data);
    revalidatePath(AGENTS_ROUTE);
    return toActionResult(ok(bot));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

export const archiveSokoBotAction = withSession<
  BotScopedParams,
  ActionResultDto<void, ActionError>
>(async ({ botId }) => {
  const parsedBot = botIdSchema.safeParse(botId);
  if (!parsedBot.success) return toActionResult(err(invalidInput()));
  try {
    await sokoBotService.archive(parsedBot.data);
    revalidate(parsedBot.data);
    return toActionResult(ok());
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

export const reactivateSokoBotAction = withSession<
  AuthenticatedRequest & { botId: unknown },
  ActionResultDto<void, ActionError>
>(async ({ botId }) => {
  const parsedBot = z.string().uuid().safeParse(botId);
  if (!parsedBot.success) return toActionResult(err(invalidInput()));
  try {
    await sokoBotService.reactivate(parsedBot.data);
    revalidate(parsedBot.data);
    return toActionResult(ok());
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

export const deleteSokoBotAction = withSession<
  BotScopedParams,
  ActionResultDto<SokoBotDeletionResult, ActionError>
>(async ({ botId }) => {
  const parsedBot = botIdSchema.safeParse(botId);
  if (!parsedBot.success) return toActionResult(err(invalidInput()));
  try {
    const result = await sokoBotService.deletePermanently(parsedBot.data);
    revalidate(parsedBot.data);
    return toActionResult(ok(result));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

interface StartTurnParams extends BotScopedParams {
  input: unknown;
}

export const startSokoBotTurnAction = withSession<
  StartTurnParams,
  ActionResultDto<StartSokoBotTurnResponse, ActionError>
>(async ({ input, botId }) => {
  const parsed = startTurnSchema.safeParse(input);
  const parsedBot = botIdSchema.safeParse(botId);
  if (!parsed.success || !parsedBot.success)
    return toActionResult(err(invalidInput()));
  try {
    const result = await sokoBotService.startTurn(parsed.data, parsedBot.data);
    revalidate(parsedBot.data);
    return toActionResult(ok(result));
  } catch (error) {
    return toActionResult(err(mapTurnError(error)));
  }
});

export const resetSokoBotMemoryAction = withSession<
  BotScopedParams,
  ActionResultDto<SokoBotMemory, ActionError>
>(async ({ botId }) => {
  const parsedBot = botIdSchema.safeParse(botId);
  if (!parsedBot.success) return toActionResult(err(invalidInput()));
  try {
    const memory = await sokoBotService.resetMemory(parsedBot.data);
    revalidate(parsedBot.data);
    return toActionResult(ok(memory));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

interface CreateScheduleParams extends BotScopedParams {
  input: unknown;
}

export const createSokoBotScheduleAction = withSession<
  CreateScheduleParams,
  ActionResultDto<SokoBotSchedule, ActionError>
>(async ({ input, botId }) => {
  const parsed = scheduleSchema.safeParse(input);
  const parsedBot = botIdSchema.safeParse(botId);
  if (!parsed.success || !parsedBot.success)
    return toActionResult(err(invalidInput()));
  try {
    const schedule = await sokoBotService.createSchedule(
      parsed.data,
      parsedBot.data,
    );
    revalidate(parsedBot.data);
    return toActionResult(ok(schedule));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

interface UpdateScheduleParams extends BotScopedParams {
  input: unknown;
}

export const updateSokoBotScheduleAction = withSession<
  UpdateScheduleParams,
  ActionResultDto<SokoBotSchedule, ActionError>
>(async ({ input, botId }) => {
  const parsed = updateScheduleSchema.safeParse(input);
  const parsedBot = botIdSchema.safeParse(botId);
  if (!parsed.success || !parsedBot.success)
    return toActionResult(err(invalidInput()));
  try {
    const schedule = await sokoBotService.updateSchedule(
      parsed.data.scheduleId,
      parsed.data.patch,
      parsedBot.data,
    );
    revalidate(parsedBot.data);
    return toActionResult(ok(schedule));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

const scheduleRunChangeSchema = z.object({
  scheduleId: z.string().uuid(),
  /** The cron time the run belongs to. */
  originalAt: z.date(),
  /** Where the Calendar showed it; null when it showed it skipped. */
  expectedAt: z.date().nullable(),
  change: z.discriminatedUnion("action", [
    z.object({ action: z.literal("skip") }),
    z.object({ action: z.literal("restore") }),
    z.object({ action: z.literal("move"), scheduledAt: z.date() }),
  ]),
});

interface ScheduleRunChangeParams extends BotScopedParams {
  input: unknown;
}

/** Why Core refused a run change, in the Calendar's Run change terms. */
export interface SokoBotRunChangeError {
  kind: "stale" | "invalid_time" | "failed";
  message: string;
}

/** Skips, moves or restores one Soko Bot schedule run; the cron stays. */
export const changeSokoBotScheduleRunAction = withSession<
  ScheduleRunChangeParams,
  ActionResultDto<void, SokoBotRunChangeError>
>(async ({ input, botId }) => {
  const parsed = scheduleRunChangeSchema.safeParse(input);
  const parsedBot = botIdSchema.safeParse(botId);
  if (!parsed.success || !parsedBot.success)
    return toActionResult(err({ kind: "failed", message: "Invalid input" }));
  const { scheduleId, originalAt, expectedAt, change } = parsed.data;
  try {
    await sokoBotService.updateSchedule(
      scheduleId,
      { run: { originalAt, expectedAt, ...change } },
      parsedBot.data,
    );
    revalidate(parsedBot.data);
    revalidatePath("/calendar");
    return toActionResult(ok());
  } catch (error) {
    const status = error instanceof CoreApiRequestError ? error.status : null;
    return toActionResult(
      err({
        kind:
          status === 409 ? "stale" : status === 422 ? "invalid_time" : "failed",
        message: error instanceof Error ? error.message : "Request failed",
      }),
    );
  }
});

interface ScheduleIdParams extends BotScopedParams {
  scheduleId: unknown;
}

export const deleteSokoBotScheduleAction = withSession<
  ScheduleIdParams,
  ActionResultDto<void, ActionError>
>(async ({ scheduleId, botId }) => {
  const parsed = idSchema.safeParse(scheduleId);
  const parsedBot = botIdSchema.safeParse(botId);
  if (!parsed.success || !parsedBot.success)
    return toActionResult(err(invalidInput()));
  try {
    await sokoBotService.deleteSchedule(parsed.data, parsedBot.data);
    revalidate(parsedBot.data);
    return toActionResult(ok());
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

interface ResolveDecisionParams extends BotScopedParams {
  decisionId: unknown;
  resolution: unknown;
}

const resolutionSchema = z.enum(["ACCEPT", "REJECT"]);

export const resolveSokoBotDecisionAction = withSession<
  ResolveDecisionParams,
  ActionResultDto<SokoBotPendingDecision, ActionError>
>(async ({ decisionId, resolution, botId }) => {
  const parsedId = idSchema.safeParse(decisionId);
  const parsedResolution = resolutionSchema.safeParse(resolution);
  const parsedBot = botIdSchema.safeParse(botId);
  if (!parsedId.success || !parsedResolution.success || !parsedBot.success) {
    return toActionResult(err(invalidInput()));
  }
  try {
    const decision = await sokoBotService.resolveDecision(
      parsedId.data,
      { resolution: parsedResolution.data },
      parsedBot.data,
    );
    revalidate(parsedBot.data);
    return toActionResult(ok(decision));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

/** The MCP writes the caller's own bot sent that no server confirmed. */
export const listMySokoBotUncertainActionsAction = withSession<
  AuthenticatedRequest & { turnId?: unknown },
  ActionResultDto<SokoBotUncertainAction[], ActionError>
>(async ({ turnId }) => {
  const parsed = z.string().uuid().optional().safeParse(turnId);
  if (!parsed.success) return toActionResult(err(invalidInput()));
  try {
    return toActionResult(
      ok(await sokoBotService.listUncertainActions(parsed.data)),
    );
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

interface ResolveUncertainActionParams extends AuthenticatedRequest {
  actionId: unknown;
  outcome: unknown;
}

const uncertainOutcomeSchema = z.enum(SokoBotUncertainActionOutcome);

export const resolveMySokoBotUncertainActionAction = withSession<
  ResolveUncertainActionParams,
  ActionResultDto<SokoBotUncertainAction, ActionError>
>(async ({ actionId, outcome }) => {
  const parsedId = idSchema.safeParse(actionId);
  const parsedOutcome = uncertainOutcomeSchema.safeParse(outcome);
  if (!parsedId.success || !parsedOutcome.success)
    return toActionResult(err(invalidInput()));
  try {
    return toActionResult(
      ok(
        await sokoBotService.resolveUncertainAction(parsedId.data, {
          outcome: parsedOutcome.data,
        }),
      ),
    );
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

interface SetVersionParams extends AuthenticatedRequest {
  versionId: unknown;
}

const proactiveSchema = z
  .object({
    paused: z.boolean().optional(),
    dailyLimit: z.number().int().min(1).max(200).optional(),
    dailyCreditCap: z.number().int().min(10).max(100000).nullable().optional(),
    timezone: z.string().trim().min(1).max(64).optional(),
    mailAutoRead: z.boolean().optional(),
    meetingPrepInBrief: z.boolean().optional(),
    meetingGuestResearch: z.boolean().optional(),
    meetingResearchCredits: z
      .union([z.literal(20), z.literal(50), z.literal(100)])
      .optional(),
  })
  .strict();

export const updateSokoBotProactiveAction = withSession<
  BotScopedParams & { input: unknown },
  ActionResultDto<SokoBot, ActionError>
>(async ({ input, botId }) => {
  const parsed = proactiveSchema.safeParse(input);
  const parsedBot = botIdSchema.safeParse(botId);
  if (!parsed.success || !parsedBot.success)
    return toActionResult(err(invalidInput()));
  try {
    const bot = await sokoBotService.updateProactive(
      parsed.data,
      parsedBot.data,
    );
    revalidate(parsedBot.data);
    return toActionResult(ok(bot));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

export const sendSokoBotTurnFeedbackAction = withSession<
  AuthenticatedRequest & { turnId: unknown; useful: unknown },
  ActionResultDto<{ useful: boolean }, ActionError>
>(async ({ turnId, useful }) => {
  const parsedId = z.string().uuid().safeParse(turnId);
  const parsedUseful = z.boolean().safeParse(useful);
  if (!parsedId.success || !parsedUseful.success)
    return toActionResult(err(invalidInput()));
  try {
    await sokoBotService.sendTurnFeedback(parsedId.data, parsedUseful.data);
    return toActionResult(ok({ useful: parsedUseful.data }));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

export const getSokoBotTurnConversationAction = withSession<
  AuthenticatedRequest & { turnId: unknown },
  ActionResultDto<SokoBotConversation, ActionError>
>(async ({ turnId }) => {
  const parsed = z.string().uuid().safeParse(turnId);
  if (!parsed.success) return toActionResult(err(invalidInput()));
  try {
    return toActionResult(
      ok(await sokoBotService.getTurnConversation(parsed.data)),
    );
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

export const setSokoBotFollowBoardAction = withSession<
  BotScopedParams & { enabled: unknown },
  ActionResultDto<SokoBot, ActionError>
>(async ({ enabled, botId }) => {
  const parsed = z.boolean().safeParse(enabled);
  const parsedBot = botIdSchema.safeParse(botId);
  if (!parsed.success || !parsedBot.success)
    return toActionResult(err(invalidInput()));
  try {
    const bot = await sokoBotService.setFollowBoard(
      parsed.data,
      parsedBot.data,
    );
    revalidate(parsedBot.data);
    return toActionResult(ok(bot));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

const teamStandupInputSchema = z
  .object({
    enabled: z.boolean().optional(),
    shareWorkContext: z.boolean().optional(),
  })
  .refine(
    (value) =>
      value.enabled !== undefined || value.shareWorkContext !== undefined,
  );

export const setSokoBotTeamStandupAction = withSession<
  BotScopedParams & { enabled?: unknown; shareWorkContext?: unknown },
  ActionResultDto<SokoBot, ActionError>
>(async ({ enabled, shareWorkContext, botId }) => {
  const parsed = teamStandupInputSchema.safeParse({
    enabled,
    shareWorkContext,
  });
  const parsedBot = botIdSchema.safeParse(botId);
  if (!parsed.success || !parsedBot.success)
    return toActionResult(err(invalidInput()));
  try {
    const bot = await sokoBotService.setJoinsTeamStandup(
      parsed.data,
      parsedBot.data,
    );
    revalidate(parsedBot.data);
    return toActionResult(ok(bot));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

export const renameSokoBotAction = withSession<
  BotScopedParams & { name: unknown },
  ActionResultDto<SokoBot, ActionError>
>(async ({ name, botId }) => {
  const parsed = z.string().trim().min(1).max(80).safeParse(name);
  const parsedBot = botIdSchema.safeParse(botId);
  if (!parsed.success || !parsedBot.success)
    return toActionResult(err(invalidInput()));
  try {
    const bot = await sokoBotService.rename(parsed.data, parsedBot.data);
    revalidate(parsedBot.data);
    return toActionResult(ok(bot));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

export const setSokoBotVersionAction = withSession<
  SetVersionParams,
  ActionResultDto<SokoBot, ActionError>
>(async ({ versionId }) => {
  const parsed = z.string().min(1).max(64).safeParse(versionId);
  if (!parsed.success) return toActionResult(err(invalidInput()));
  try {
    const bot = await sokoBotService.setVersion(parsed.data);
    revalidate();
    return toActionResult(ok(bot));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

interface InstallSkillParams extends AuthenticatedRequest {
  input: unknown;
}

const installSkillSchema = z.object({
  source: z.string().trim().min(3).max(300),
  skillName: z.string().trim().min(1).max(120).nullable().optional(),
});

export const installSokoBotSkillAction = withSession<
  InstallSkillParams,
  ActionResultDto<InstallSokoBotSkillResponse, ActionError>
>(async ({ input }) => {
  const parsed = installSkillSchema.safeParse(input);
  if (!parsed.success) return toActionResult(err(invalidInput()));
  try {
    const result = await sokoBotService.installSkill(parsed.data);
    revalidate();
    return toActionResult(ok(result));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

interface RemoveSkillParams extends AuthenticatedRequest {
  skillId: unknown;
}

export const removeSokoBotSkillAction = withSession<
  RemoveSkillParams,
  ActionResultDto<void, ActionError>
>(async ({ skillId }) => {
  const parsed = z.string().uuid().safeParse(skillId);
  if (!parsed.success) return toActionResult(err(invalidInput()));
  try {
    await sokoBotService.removeSkill(parsed.data);
    revalidate();
    return toActionResult(ok());
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

interface BrowseSkillsParams extends AuthenticatedRequest {
  page: unknown;
}

export const browseSokoBotSkillsAction = withSession<
  BrowseSkillsParams,
  ActionResultDto<SokoBotSkillBrowse, ActionError>
>(async ({ page }) => {
  const parsed = z.number().int().min(0).max(50).safeParse(page);
  if (!parsed.success) return toActionResult(err(invalidInput()));
  try {
    return toActionResult(ok(await sokoBotService.browseSkills(parsed.data)));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

interface SearchSkillsParams extends AuthenticatedRequest {
  q: unknown;
}

export const searchSokoBotSkillsAction = withSession<
  SearchSkillsParams,
  ActionResultDto<SokoBotSkillSearchResult[], ActionError>
>(async ({ q }) => {
  const parsed = z.string().trim().min(1).max(100).safeParse(q);
  if (!parsed.success) return toActionResult(err(invalidInput()));
  try {
    return toActionResult(ok(await sokoBotService.searchSkills(parsed.data)));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

interface ListLabRunsParams extends AuthenticatedRequest {
  versionId?: unknown;
}

export const listSokoBotLabRunsAction = withSession<
  ListLabRunsParams,
  ActionResultDto<SokoBotLabRun[], ActionError>
>(async ({ versionId }) => {
  const parsed = z.string().min(1).max(64).optional().safeParse(versionId);
  if (!parsed.success) return toActionResult(err(invalidInput()));
  try {
    return toActionResult(ok(await sokoBotService.listLabRuns(parsed.data)));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

const judgeLabTurnSchema = z.object({
  turnId: z.string().uuid(),
  scenarioId: z.string().min(1).max(80),
  evaluation: z
    .object({
      passed: z.number().int().min(0),
      total: z.number().int().min(0),
      checks: z.array(
        z.object({ label: z.string(), pass: z.boolean(), actual: z.string() }),
      ),
    })
    .optional(),
});

interface JudgeLabTurnParams extends AuthenticatedRequest {
  input: unknown;
}

export const judgeSokoBotLabTurnAction = withSession<
  JudgeLabTurnParams,
  ActionResultDto<SokoBotLabVerdict, ActionError>
>(async ({ input }) => {
  const parsed = judgeLabTurnSchema.safeParse(input);
  if (!parsed.success) return toActionResult(err(invalidInput()));
  try {
    return toActionResult(ok(await sokoBotService.judgeLabTurn(parsed.data)));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

const simulateTaskEventSchema = z.object({
  taskId: z.string().uuid().optional(),
  status: z.enum(["INPUT_REQUIRED", "FAILED", "COMPLETED"]),
  comment: z.string().trim().min(1).max(4000),
});

interface SimulateTaskEventParams extends AuthenticatedRequest {
  input: unknown;
}

const labIngestSchema = z.object({
  beat: z.enum(["standup", "weekly-wrap", "delta"]),
});

/** Behaviour lab only: run one proactive rhythm now. */
export const runSokoBotLabIngestAction = withSession<
  SimulateTaskEventParams,
  ActionResultDto<{ turnId: string }, ActionError>
>(async ({ input }) => {
  const parsed = labIngestSchema.safeParse(input);
  if (!parsed.success) return toActionResult(err(invalidInput()));
  try {
    return toActionResult(
      ok({ turnId: await sokoBotService.runLabIngest(parsed.data.beat) }),
    );
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

/** Behaviour lab only: pretend a Coworker moved a delegated Task. */
export const simulateSokoBotTaskEventAction = withSession<
  SimulateTaskEventParams,
  ActionResultDto<SokoBotLabTaskEvent, ActionError>
>(async ({ input }) => {
  const parsed = simulateTaskEventSchema.safeParse(input);
  if (!parsed.success) return toActionResult(err(invalidInput()));
  try {
    return toActionResult(
      ok(await sokoBotService.simulateTaskEvent(parsed.data)),
    );
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

interface IntegrationParams extends BotScopedParams {
  provider: unknown;
}

const providerSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9_-]{1,40}$/);

export const listConnectionsAction = withSession<
  AuthenticatedRequest,
  ActionResultDto<Connections, ActionError>
>(async () => {
  try {
    return toActionResult(ok(await sokoBotService.listConnections()));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

export const searchSokoBotIntegrationCatalogAction = withSession<
  AuthenticatedRequest & { query: unknown },
  ActionResultDto<SokoBotIntegrationCatalogEntry[], ActionError>
>(async ({ query }) => {
  const parsed = z
    .string()
    .trim()
    .max(100)
    .safeParse(query ?? "");
  if (!parsed.success) return toActionResult(err(invalidInput()));
  try {
    return toActionResult(
      ok(await sokoBotService.searchIntegrationCatalog(parsed.data)),
    );
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

export const connectSokoBotIntegrationAction = withSession<
  IntegrationParams & { returnUrl: unknown; githubAccess?: unknown },
  ActionResultDto<{ redirectUrl: string }, ActionError>
>(async ({ provider, returnUrl, githubAccess, botId }) => {
  const parsed = providerSchema.safeParse(provider);
  const body = z
    .object({
      returnUrl: z.url(),
      githubAccess: z
        .enum(["read_only", "read_write", "managed_read_only"])
        .optional(),
    })
    .safeParse({ returnUrl, githubAccess });
  const parsedBot = botIdSchema.safeParse(botId);
  if (!parsed.success || !body.success || !parsedBot.success)
    return toActionResult(err(invalidInput()));
  try {
    return toActionResult(
      ok(
        await sokoBotService.connectIntegration(
          parsed.data,
          body.data,
          parsedBot.data,
        ),
      ),
    );
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

export const disconnectSokoBotIntegrationAction = withSession<
  IntegrationParams,
  ActionResultDto<{ disconnected: true }, ActionError>
>(async ({ provider, botId }) => {
  const parsed = providerSchema.safeParse(provider);
  const parsedBot = botIdSchema.safeParse(botId);
  if (!parsed.success || !parsedBot.success)
    return toActionResult(err(invalidInput()));
  try {
    await sokoBotService.disconnectIntegration(parsed.data, parsedBot.data);
    revalidate(parsedBot.data);
    return toActionResult(ok({ disconnected: true as const }));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

interface IntroduceParams extends AuthenticatedRequest {
  roomId: unknown;
}

export const introduceSokoBotAction = withSession<
  IntroduceParams,
  ActionResultDto<{ messageId: string }, ActionError>
>(async ({ roomId }) => {
  const parsed = idSchema.safeParse(roomId);
  if (!parsed.success) return toActionResult(err(invalidInput()));
  try {
    return toActionResult(ok(await sokoBotService.introduce(parsed.data)));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

interface SetAvatarCodeParams extends AuthenticatedRequest {
  code: unknown;
  botId?: unknown;
}

/**
 * Save a bot's avatar look. Core answers 409 `avatar_code_taken` when another bot has it and
 * 422 `avatar_code_invalid` for a code it cannot read; both reach the caller as `error.kind`.
 */
export const setSokoBotAvatarCodeAction = withSession<
  SetAvatarCodeParams,
  ActionResultDto<{ avatarCode: string; avatarImageUrl: string }, ActionError>
>(async ({ code, botId }) => {
  const parsed = avatarCodeSchema.safeParse(code);
  const bot = botIdSchema.safeParse(botId ?? undefined);
  if (!parsed.success || !bot.success)
    return toActionResult(err(invalidInput()));
  try {
    const saved = await sokoBotService.setAvatarCode(parsed.data, bot.data);
    revalidate(bot.data);
    // The sidebar's face is read in the app layout, outside the console path:
    // refresh the whole route in this action's own response (apps/web/AGENTS.md).
    refresh();
    return toActionResult(ok(saved));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});
