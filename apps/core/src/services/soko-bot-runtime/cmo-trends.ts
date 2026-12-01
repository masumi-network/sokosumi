import {
  cmoUsesTrendRadar,
  readTrendBreakoutsInputSchema,
  readTrendPostInputSchema,
} from "@sokosumi/soko-bot";
import {
  RuntimeEventLog,
  runtimeEvent,
  WEB_TAINT_EVENT,
} from "@/lib/soko-bot/turn-loop";
import { findCusoForBot } from "@/services/cmo-cuso.service";
import { resolveSokoBotVersion } from "@/services/soko-bot-version.service";
import {
  getProjectTrendPostDetail,
  listProjectBreakouts,
  listProjectRisingFormats,
} from "@/services/trend-query.service";
import {
  type AuthorizedSokoBotRuntime,
  type ExecuteSokoBotToolInput,
  SokoBotRuntimeAuthorizationError,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";
import { turnSeesThePlan } from "./cmo-reads";

const MAX_CAPTION_CHARS = 2_000;
const MAX_TRANSCRIPT_CHARS = 8_000;
const MAX_RISING_FORMATS = 10;

function clipField(
  value: string | null,
  maxChars: number,
): { text: string | null; truncated: boolean } {
  if (value === null) return { text: null, truncated: false };
  const cleaned = value.replaceAll("\u0000", "").toWellFormed();
  if (cleaned.length <= maxChars) return { text: cleaned, truncated: false };
  return {
    text: `${cleaned.slice(0, maxChars).toWellFormed().trimEnd()}...`,
    truncated: true,
  };
}

type CmoTrendAuthorizedContext = {
  turn: Pick<
    AuthorizedSokoBotRuntime["turn"],
    "id" | "sokoBotId" | "versionId"
  >;
};

/**
 * Trend Radar reads stay strictly opt-in (`trendRadar: true` on a CMO version),
 * scoped to Cuso's own Project, and hidden on teammate questions that do not
 * carry the marketing plan (ADR 0061).
 */
async function cusoForTrends(authorized: CmoTrendAuthorizedContext) {
  const version = await resolveSokoBotVersion(authorized.turn.versionId);
  if (!cmoUsesTrendRadar(version)) {
    throw new SokoBotRuntimeAuthorizationError(
      "Trend Radar tools are not enabled on this version.",
    );
  }
  if (!(await turnSeesThePlan(authorized.turn.id))) {
    throw new SokoBotRuntimeAuthorizationError(
      "A teammate's question does not read Trend Radar signals.",
    );
  }
  const cuso = await findCusoForBot(authorized.turn.sokoBotId);
  if (!cuso) {
    throw new SokoBotRuntimeValidationError(
      "This bot has no marketing Project.",
    );
  }
  return cuso;
}

export async function executeCmoTrendTool(
  input: ExecuteSokoBotToolInput,
  authorized: CmoTrendAuthorizedContext,
  now: Date = new Date(),
): Promise<unknown> {
  const cuso = await cusoForTrends(authorized);

  if (input.capability === "read_trend_breakouts") {
    const query = readTrendBreakoutsInputSchema.parse(input.input);
    const [breakouts, risingFormats] = await Promise.all([
      listProjectBreakouts(cuso.projectId, {
        platform: query.platform,
        hookType: query.hookType,
        formatArchetype: query.formatArchetype,
        windowDays: query.windowDays,
        includeNichePeers: query.includeNichePeers,
        limit: query.limit,
        now,
      }),
      listProjectRisingFormats(cuso.projectId, {
        platform: query.platform,
        includeNichePeers: query.includeNichePeers,
        limit: MAX_RISING_FORMATS,
        now,
      }),
    ]);

    // Structured patterns and metrics only: never expose raw untrusted post
    // captions on the clean breakout listing path.
    const items = breakouts.map((item) => ({
      postId: item.id,
      platform: item.platform,
      postUrl: item.postUrl,
      publishedAt: item.publishedAt.toISOString(),
      format: item.format,
      durationSec: item.durationSec,
      views: item.views,
      likes: item.likes,
      comments: item.comments,
      shares: item.shares,
      saves: item.saves,
      adActiveDays: item.adActiveDays,
      adEuReach: item.adEuReach,
      primaryMultiple: item.primaryMultiple,
      breakoutScore: item.breakoutScore,
      sourceScope: item.sourceScope,
      account: {
        handle: item.account.canonicalHandle,
        displayName: item.account.displayName,
        followerCount: item.account.followerCount,
      },
      pattern: item.pattern
        ? {
            patternTitle: item.pattern.patternTitle,
            hookType: item.pattern.hookType,
            formatArchetype: item.pattern.formatArchetype,
            hookTemplate: item.pattern.hookTemplate,
            structureSteps: item.pattern.structureSteps,
            visualMechanics: item.pattern.visualMechanics,
            ctaMechanism: item.pattern.ctaMechanism,
            whyItWorked: item.pattern.whyItWorked,
            nicheTags: item.pattern.nicheTags,
          }
        : null,
    }));

    return {
      breakouts: items,
      risingFormats,
      ...(items.length === 0 && risingFormats.length === 0
        ? { note: "No breakout posts or rising formats found in this window." }
        : {}),
    };
  }

  if (input.capability === "read_trend_post") {
    const query = readTrendPostInputSchema.parse(input.input);
    const detail = await getProjectTrendPostDetail(
      cuso.projectId,
      query.postId,
    );
    if (!detail) {
      throw new SokoBotRuntimeValidationError("Trend post not found.");
    }

    // Raw captions and spoken transcripts come from public external posts:
    // taint the turn so untrusted text cannot trigger outward actions.
    await new RuntimeEventLog(authorized.turn.id, input.sessionId).append(
      runtimeEvent(WEB_TAINT_EVENT, { source: "read_trend_post" }),
    );

    const caption = clipField(detail.caption, MAX_CAPTION_CHARS);
    const transcript = query.includeTranscript
      ? clipField(detail.transcript, MAX_TRANSCRIPT_CHARS)
      : { text: null, truncated: false };

    return {
      postId: detail.id,
      platform: detail.platform,
      postUrl: detail.postUrl,
      publishedAt: detail.publishedAt.toISOString(),
      metricsRefreshedAt: detail.metricsRefreshedAt.toISOString(),
      format: detail.format,
      caption: caption.text,
      ...(caption.truncated ? { captionTruncated: true } : {}),
      transcript: transcript.text,
      ...(transcript.truncated ? { transcriptTruncated: true } : {}),
      durationSec: detail.durationSec,
      views: detail.views,
      likes: detail.likes,
      comments: detail.comments,
      shares: detail.shares,
      saves: detail.saves,
      adActiveDays: detail.adActiveDays,
      adEuReach: detail.adEuReach,
      primaryMultiple: detail.primaryMultiple,
      breakoutScore: detail.breakoutScore,
      sourceScope: detail.sourceScope,
      account: {
        handle: detail.account.canonicalHandle,
        displayName: detail.account.displayName,
        profileUrl: detail.account.profileUrl,
        followerCount: detail.account.followerCount,
      },
      pattern: detail.pattern
        ? {
            patternTitle: detail.pattern.patternTitle,
            hookType: detail.pattern.hookType,
            formatArchetype: detail.pattern.formatArchetype,
            hookTemplate: detail.pattern.hookTemplate,
            structureSteps: detail.pattern.structureSteps,
            visualMechanics: detail.pattern.visualMechanics,
            ctaMechanism: detail.pattern.ctaMechanism,
            whyItWorked: detail.pattern.whyItWorked,
            nicheTags: detail.pattern.nicheTags,
          }
        : null,
    };
  }

  throw new SokoBotRuntimeValidationError("Not a CMO Trend Radar tool.");
}
