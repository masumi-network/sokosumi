"use server";

import {
  type AvailableAdAccount,
  addCmoCompetitorForProject,
  addCmoCompetitorMoveToStrategyForProject,
  addCmoNewsletterSubscriberForProject,
  addCmoTrendSourceForProject,
  answerCmoBrandBrainQuestionForProject,
  answerCmoMarketingStrategyQuestionForProject,
  applyCmoPlanAnswersForProject,
  approveCmoDraftForProject,
  approveCmoMarketingStrategyForProject,
  type CmoAdCampaigns,
  type CmoAdsFinalized,
  type CmoBrandMedia,
  type CmoChannelModeRequest,
  type CmoComments,
  type CmoCompetitors,
  type CmoCusoList,
  type CmoKeywordSearch,
  type CmoMeasurement,
  type CmoNewsletterState,
  type CmoOverview,
  type CmoPictures,
  type CmoResults,
  type CmoSeo,
  type CmoSubscriptionPlan,
  type CmoTikTokCreator,
  type CreateCmoMetaCampaignForProjectData,
  type CreateCmoNewsletterIssueRequest,
  cancelCmoNewsletterIssueForProject,
  changeCmoPlanForProject,
  chooseCmoAdAccountForProject,
  clearCmoPresenterForProject,
  completeSokoBotIntegrationAuth,
  confirmCmoBrandBrainForProject,
  connectCmoAdsForProject,
  connectCmoMeasurementForProject,
  createCmoMetaCampaignForProject,
  createCmoNewsletterIssueForProject,
  createCmoStrategyShareForProject,
  type DecideCmoAdChangeData,
  decideCmoAdChange,
  declineCmoDraftForProject,
  disconnectCmoSocialConnectionForProject,
  discoverCmoTrendWatchlistForProject,
  editCmoDraftForProject,
  finalizeCmoAdsForProject,
  finalizeCmoMeasurementForProject,
  finalizeCmoSocialConnectionForProject,
  fixCmoBrandSectionForProject,
  generateCmoCalendarEntryForProject,
  getChatsRoomsByIdMessages,
  getChatsRoomsByIdThreadsByParentMessageIdMessages,
  getCmoBrandMediaForProject,
  getCmoCalendarEntryTextForProject,
  getCmoCalendarForProject,
  getCmoChatWorkForProject,
  getCmoChatWorkTableForProject,
  getCmoChatWorkTextForProject,
  getCmoCommentsForProject,
  getCmoCompetitorsForProject,
  getCmoNewsletterForProject,
  getCmoOverviewForProject,
  getCmoOverviewShellForProject,
  getCmoPicturesForProject,
  getCmoReferral,
  getCmoResultsForProject,
  getCmoSeoForProject,
  getCmoTrendPostForProject,
  getCmoTrendWatchlistForProject,
  getCmoUpdatesForProject,
  importCmoNewsletterSubscribersForProject,
  initiateCmoSocialConnectionForProject,
  launchCmoSearchAdForProject,
  listCmoAdCampaignsForProject,
  listCmoAdChoicesForProject,
  listCmoAdReviews,
  listCmoCusos,
  listCmoPlans,
  listCmoTrendBreakoutsForProject,
  manageCmoGoogleAds,
  markCmoLandingPageLiveForProject,
  markCmoUpgradeSeenForProject,
  openCmoCustomerPortalForProject,
  type ProjectCompetitorCreate,
  type ProjectTrendSourceCreate,
  type PutCmoNewsletterRequest,
  pauseCmoCalendarEntryForProject,
  postChatsRoomsByIdMembersMe,
  postChatsRoomsByIdMessages,
  postChatsRoomsByIdRead,
  postComposioCallbackComplete,
  previewCmoMetaAd,
  putCmoNewsletterForProject,
  putCmoNewsletterSendingDomainForProject,
  readCmoTikTokCreatorForDraft,
  refreshCmoTrendsForProject,
  regenerateCmoCalendarEntryVisualForProject,
  removeCmoCompetitorForProject,
  removeCmoTrendSourceForProject,
  requestCmoArticleDraftForProject,
  requestCmoArticleIdeasForProject,
  requestCmoStrategyForProject,
  restartCmoForProject,
  retryCmoFirstCommentForProject,
  retryCmoOnboardingForProject,
  revertCmoUpdateForProject,
  type SendCmoNewsletterIssueRequest,
  type SocialAccountChoice,
  scheduleCmoCommercialForProject,
  searchCmoKeywordsForProject,
  sendCmoNewsletterIssueForProject,
  sendCmoNewsletterIssueTestForProject,
  sendCmoSeoChangesToBuilderForProject,
  setCmoAdBudgetForProject,
  setCmoAdCampaignStatusForProject,
  setCmoChannelProductionModeForProject,
  setCmoEmailAsksForProject,
  setCmoGoogleAuditAccessForProject,
  setCmoMetaAdBudgetForProject,
  setCmoPostingModeForProject,
  setCmoPostPostedForProject,
  setCmoPresenterForProject,
  setCmoSeoSuggestionStatusForProject,
  setCmoSeoSuggestionTextForProject,
  setCmoSiteBuilderForProject,
  setCmoTimeZoneForProject,
  setCmoVideoSettingsForProject,
  skipCmoSubscriptionForProject,
  startCmoOnboarding,
  startCmoOverForProject,
  startCmoPlanCheckoutForProject,
  startCmoTopUpForProject,
  type TikTokPostSettings,
  type UpdateCmoNewsletterIssueRequest,
  updateCmoBrandBrainForProject,
  updateCmoCalendarEntryTextForProject,
  updateCmoCompetitorForProject,
  updateCmoNewsletterIssueForProject,
  uploadCmoChatPictureForProject,
  verifyCmoNewsletterSendingDomainForProject,
} from "@sokosumi/core-client";
import {
  CORE_API_ERROR_KINDS,
  type CoreApiErrorKind,
  normalizeWebsiteUrl,
} from "@sokosumi/utils";
import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import type { DraftResult } from "../components/app/draft-post";
import { AGENT_NAME } from "../lib/agent";
import {
  analyticsConsent,
  CONSENT_COOKIE,
  GA_SESSION_COOKIE,
  gaIds,
} from "../lib/analytics";
import type { BrandSectionKey } from "../lib/brand-sections";
import {
  type CusoMessage,
  type CusoRoom,
  emailThreadRoots,
  toCusoMessages,
} from "../lib/chat-messages";
import type { ChatPicture } from "../lib/chat-pictures";
import type { ChatTable, ChatWork } from "../lib/chat-work";
import {
  type CmoCommercial,
  parseCommercialCalendarId,
  type ScheduleCommercialInput,
} from "../lib/commercials";
import {
  CONNECT_SIGN_IN_COOKIE,
  type ConnectFailure,
} from "../lib/connect-return";
import { coreForCurrentUser } from "../lib/core";
import { auditCookie, rememberAuditChoice } from "../lib/google-audit-intent";
import {
  type AuditChoice,
  GOOGLE_SOURCES,
  type GoogleSource,
  googlePairCookie,
  missingGoogleSources,
} from "../lib/google-setup";
import { INVITE_ONLY_NOTE, INVITE_ONLY_TITLE } from "../lib/invite-only";
import { lastCusoCookie } from "../lib/last-cuso";
import type {
  ManagedGoogleAction,
  ManagedGoogleState,
} from "../lib/managed-google";
import { type PolledOverview, withoutHeldMonth } from "../lib/month";
import type { PageContext } from "../lib/page-context";
import {
  readSkippedSteps,
  SKIPPED_STEPS_MAX_AGE,
  type SkippedStep,
  skippedStepsCookie,
  withSkippedSteps,
} from "../lib/skipped-steps";
import {
  describeTrendApiError,
  type TrendAddSourceResult,
  type TrendBreakoutFilters,
  type TrendBreakoutsResult,
  type TrendDiscoverOptions,
  type TrendDiscoverResult,
  type TrendPostDetailResult,
  type TrendRefreshResult,
  type TrendRemoveSourceResult,
  type TrendWatchlistResult,
} from "../lib/trends";
import { VIEW_PATHS, type View } from "../lib/views";

async function requireCore() {
  const core = await coreForCurrentUser();
  if (!core) throw new Error("Not signed in to Sokosumi");
  return core;
}

/** What this person skipped in hiring, to route its steps. */
export async function skippedSteps(projectId: string): Promise<SkippedStep[]> {
  const cookie = (await cookies()).get(skippedStepsCookie(projectId));
  return readSkippedSteps(cookie?.value);
}

/**
 * Core's overview with the steps this person skipped. Every overview CMO
 * shows goes through here: the poll once showed Accounts again after the
 * person had moved on.
 */
async function withSkipped<
  T extends Pick<CmoOverview, "projectId" | "onboardingStep">,
>(overview: T): Promise<T> {
  return withSkippedSteps(overview, await skippedSteps(overview.projectId));
}

/**
 * The Cuso of this Project, or null when it has none or the person may no
 * longer use it. Every action after it names his Project.
 */
export async function loadOverview(
  projectId: string,
): Promise<CmoOverview | null> {
  return overviewOf(await requireCore(), projectId);
}

/**
 * The Cuso of the Project the page rendered, or null when that Project has
 * none (or the person may no longer see it).
 */
async function overviewOf(
  core: Awaited<ReturnType<typeof requireCore>>,
  projectId: string,
): Promise<CmoOverview | null> {
  const { data, response } = await getCmoOverviewForProject({
    ...core,
    path: { projectId },
  });
  if (response?.status === 404) return null;
  if (!data) throw new Error("Could not load CMO");
  return withSkipped(data.data);
}

/**
 * Every Cuso the person can work with, newest first, for the Cuso picker,
 * and whether Core's hire allowlist lets them hire another.
 */
export async function loadCusos(): Promise<CmoCusoList> {
  const { data } = await listCmoCusos(await requireCore());
  if (!data) throw new Error("Could not list the Cusos");
  return data.data;
}

/** Remembers a skipped hiring step in CMO's cookie for this Cuso. */
async function skipStep(
  projectId: string,
  step: SkippedStep,
): Promise<CmoOverview> {
  const overview = await requireOverview(projectId);
  const skipped = [
    ...new Set([...(await skippedSteps(overview.projectId)), step]),
  ];
  (await cookies()).set(
    skippedStepsCookie(overview.projectId),
    skipped.join(","),
    {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: SKIPPED_STEPS_MAX_AGE,
    },
  );
  return withSkippedSteps(overview, skipped);
}

async function requireOverview(projectId: string): Promise<CmoOverview> {
  const overview = await loadOverview(projectId);
  if (!overview) throw new Error(`${AGENT_NAME} is not hired yet`);
  return overview;
}

/** What the start form shows after a submit that did not finish. */
export interface OnboardFormState {
  /** Counts submits, so the form remounts with the values below. */
  attempt: number;
  websiteUrl: string;
  /** Where Cuso goes: an organization's id, or "" for a new organization. */
  organizationId?: string;
  errors: { websiteUrl?: string; form?: string };
  /** Refused for an unpaid Cuso: where to continue with him instead. */
  unpaidCuso?: { href: string; businessName: string };
}

/** What the start form says for each refusal Core declares, by its kind. */
const HIRE_REFUSALS: Partial<Record<CoreApiErrorKind, string>> = {
  [CORE_API_ERROR_KINDS.CMO_HIRE_NOT_ALLOWED]: `${INVITE_ONLY_TITLE} ${INVITE_ONLY_NOTE}`,
  [CORE_API_ERROR_KINDS.ORGANIZATION_SEAT_REQUIRED]: `You need a Seat in that organization to hire ${AGENT_NAME}. Ask its owner for one, or choose another organization.`,
  [CORE_API_ERROR_KINDS.ORGANIZATION_LIMIT_REACHED]:
    "You've reached the organization limit. Choose one of your organizations instead.",
  [CORE_API_ERROR_KINDS.ORGANIZATION_MEMBERSHIP_REQUIRED]:
    "You're no longer a member of that organization. Choose another one.",
  [CORE_API_ERROR_KINDS.CMO_TEST_COPY_SOURCE_NOT_HIRED]: `There's no ${AGENT_NAME} to copy at this link: he isn't hired any more, or you're not in his organization.`,
  [CORE_API_ERROR_KINDS.CMO_TEST_COPY_OTHER_ORGANIZATION]: `A test copy goes into the same organization as the ${AGENT_NAME} it copies. Choose that one.`,
  [CORE_API_ERROR_KINDS.CMO_TEST_COPY_OF_TEST_COPY]: `This ${AGENT_NAME} is already a test copy. Copy the original instead.`,
  [CORE_API_ERROR_KINDS.CMO_TEST_COPY_NOT_ALLOWED]:
    "Only an owner or admin of that organization, or a tester, can make a test copy.",
};

/**
 * Hiring Cuso's start form: the website and where he goes, a new
 * organization named after it ("") or one the person belongs to. Opens the
 * hired Cuso and remembers him on this device.
 */
export async function onboard(
  previous: OnboardFormState,
  formData: FormData,
): Promise<OnboardFormState> {
  const typed = String(formData.get("websiteUrl") ?? "").trim();
  const organizationId = String(formData.get("organizationId") ?? "");
  const testCopyOf = String(formData.get("testCopyOf") ?? "");
  const result = {
    attempt: previous.attempt + 1,
    websiteUrl: typed,
    organizationId,
  };

  const timeZone = knownTimeZone(formData.get("timeZone"));
  const websiteUrl = normalizeWebsiteUrl(typed);
  if (!websiteUrl) {
    return {
      ...result,
      errors: { websiteUrl: "Enter a website, like acme.com." },
    };
  }

  const core = await requireCore();
  const { data, error } = await startCmoOnboarding({
    ...core,
    body: {
      websiteUrl,
      ...(organizationId ? { organizationId } : {}),
      ...(testCopyOf ? { testCopyOfProjectId: testCopyOf } : {}),
      ...(timeZone ? { timeZone } : {}),
    },
  });
  if (!data) {
    const kind =
      error && typeof error === "object" && "kind" in error
        ? String(error.kind)
        : undefined;
    const unpaid =
      kind === CORE_API_ERROR_KINDS.CMO_UNPAID_CUSO &&
      error &&
      "unpaidCuso" in error
        ? error.unpaidCuso
        : undefined;
    if (unpaid) {
      return {
        ...result,
        errors: {
          form: `Your ${AGENT_NAME} for ${unpaid.businessName} is not subscribed yet. Subscribe there, or start him over, before you hire another.`,
        },
        unpaidCuso: {
          href: `/?project=${encodeURIComponent(unpaid.projectId)}`,
          businessName: unpaid.businessName,
        },
      };
    }
    const refusal = kind ? HIRE_REFUSALS[kind as CoreApiErrorKind] : undefined;
    return {
      ...result,
      errors: { form: refusal ?? "That did not work. Try again." },
    };
  }
  const { projectId } = data.data;
  (await cookies()).set(...lastCusoCookie(projectId));
  revalidatePath("/");
  redirect(`/?project=${encodeURIComponent(projectId)}`);
}

/**
 * Approves the newest strategy version, or the one named (going back to it),
 * on the Project's Marketing strategy.
 */
export async function approveStrategy(
  projectId: string,
  versionId?: string,
): Promise<CmoOverview> {
  const strategyId =
    versionId ?? (await requireOverview(projectId)).strategyVersion?.id;
  if (!strategyId) throw new Error("There is no strategy to approve yet");
  const { error } = await approveCmoMarketingStrategyForProject({
    ...(await requireCore()),
    path: { projectId, strategyId },
  });
  if (error)
    throw new Error(errorText(error, "Could not approve the strategy"));
  return requireOverview(projectId);
}

/** A member confirmed the Project's Brand Brain; Cuso's questions come next. */
export async function approveBrandBrain(
  projectId: string,
): Promise<CmoOverview> {
  const { error } = await confirmCmoBrandBrainForProject({
    ...(await requireCore()),
    path: { projectId },
  });
  if (error) {
    throw new Error(errorText(error, "Could not approve the Brand Brain"));
  }
  return requireOverview(projectId);
}

/** One answer to one of Cuso's questions: yes, no (with what is true) or not sure. */
export async function answerBrandQuestion(
  projectId: string,
  answer: {
    questionId: string;
    answer: "yes" | "no" | "unsure";
    note?: string;
  },
): Promise<CmoOverview> {
  const { error } = await answerCmoBrandBrainQuestionForProject({
    ...(await requireCore()),
    path: { projectId },
    body: answer,
  });
  if (error) throw new Error(errorText(error, "Could not save the answer"));
  return requireOverview(projectId);
}

/**
 * The owner corrects one Brand Brain section. Core keeps the fix on it, and
 * Cuso rewrites the section (and fits the plan to it) now, or once the turn
 * he is in ends. Core's refusal, or null.
 */
export async function fixBrandSection(
  projectId: string,
  section: BrandSectionKey,
  note: string,
): Promise<string | null> {
  const { error } = await fixCmoBrandSectionForProject({
    ...(await requireCore()),
    path: { projectId },
    body: { section, note },
  });
  return error ? errorText(error, "Could not send that fix") : null;
}

/** One answer to one of the newest plan's yes/no questions. */
export async function answerPlanQuestion(
  projectId: string,
  answer: {
    questionId: string;
    answer: "yes" | "no" | "unsure";
    note?: string;
  },
): Promise<CmoOverview> {
  const strategyId = (await requireOverview(projectId)).strategyVersion?.id;
  if (!strategyId) throw new Error("There is no strategy yet");
  const { error } = await answerCmoMarketingStrategyQuestionForProject({
    ...(await requireCore()),
    path: { projectId, strategyId },
    body: answer,
  });
  if (error) throw new Error(errorText(error, "Could not save the answer"));
  return requireOverview(projectId);
}

/** Cuso fits the plan to the owner's answers. */
export async function applyPlanAnswers(projectId: string): Promise<{
  overview: CmoOverview | null;
  error: string | null;
}> {
  const core = await requireCore();
  const { error } = await applyCmoPlanAnswersForProject({
    ...core,
    path: { projectId },
  });
  return {
    overview: await loadOverview(projectId),
    error: error ? errorText(error, "Could not update the strategy") : null,
  };
}

/** The owner's own edit to the Brand Brain, saved as written. */
export async function saveBrandBrain(
  projectId: string,
  brandBrain: NonNullable<CmoOverview["brandBrain"]>,
): Promise<CmoOverview> {
  const { error } = await updateCmoBrandBrainForProject({
    ...(await requireCore()),
    path: { projectId },
    body: { brandBrain },
  });
  if (error)
    throw new Error(errorText(error, "Could not save the Brand Brain"));
  return requireOverview(projectId);
}

export async function retryFirstComment(
  projectId: string,
  id: string,
  revision: number,
): Promise<DraftResult> {
  const core = await requireCore();
  const { data, error } = await retryCmoFirstCommentForProject({
    ...core,
    path: { projectId, id },
    body: { revision },
  });
  if (!data)
    return {
      overview: null,
      error: errorText(error, "Check the live post before trying again."),
    };
  const overview = await withSkipped(data.data);
  const post = (overview.approvedStrategy ?? overview.strategy)?.calendar.find(
    (entry) => entry.id === id,
  );
  return {
    overview,
    error:
      post?.firstCommentStatus === "failed"
        ? "The network refused the comment again. Check the account or copy the comment from the post preview."
        : null,
  };
}

export async function pauseEntry(
  projectId: string,
  id: string,
): Promise<CmoOverview> {
  const core = await requireCore();
  const { data } = await pauseCmoCalendarEntryForProject({
    ...core,
    path: { projectId, id },
  });
  if (!data) throw new Error("Could not pause this entry");
  return withSkipped(data.data);
}

/**
 * Sets how an unconnected social channel produces posts: manual drafts without
 * OAuth, dismissed (hidden placeholders), or parked (default).
 */
export async function setChannelMode(
  projectId: string,
  channel: string,
  mode: CmoChannelModeRequest["mode"],
): Promise<{ overview: CmoOverview | null; error: string | null }> {
  const core = await requireCore();
  const { data, error } = await setCmoChannelProductionModeForProject({
    ...core,
    path: { projectId, channel },
    body: { mode },
  });
  return {
    overview: data ? await withSkipped(data.data) : null,
    error: error ? errorText(error, "Could not update this channel") : null,
  };
}

/** Who posts: Cuso on connected accounts, or the owner by hand. */
export async function setPostingMode(
  projectId: string,
  mode: "cuso" | "self",
): Promise<{ overview: CmoOverview | null; error: string | null }> {
  const core = await requireCore();
  const { data, error } = await setCmoPostingModeForProject({
    ...core,
    path: { projectId },
    body: { mode },
  });
  return {
    overview: data ? await withSkipped(data.data) : null,
    error: error ? errorText(error, "Could not save your choice") : null,
  };
}

/** The owner posted a post himself, with its link when he has it, or takes that back. */
export async function markPosted(
  projectId: string,
  postId: string,
  posted: boolean,
  url?: string | null,
): Promise<{ overview: CmoOverview | null; error: string | null }> {
  const core = await requireCore();
  const { data, error } = await setCmoPostPostedForProject({
    ...core,
    path: { projectId, postId },
    body: { posted, ...(url !== undefined ? { url } : {}) },
  });
  return {
    overview: data ? await withSkipped(data.data) : null,
    error: error ? errorText(error, "Could not save this post") : null,
  };
}

/** Starts learning again; a refusal (such as no credits) comes back as text. */
export async function retryLearning(projectId: string): Promise<{
  overview: CmoOverview;
  error: string | null;
}> {
  const core = await requireCore();
  const { error } = await retryCmoOnboardingForProject({
    ...core,
    path: { projectId },
  });
  const overview = await loadOverview(projectId);
  if (!overview) throw new Error("Could not load CMO");
  return {
    overview,
    error: error ? errorText(error, "Could not start") : null,
  };
}

async function draftResult(
  result: { data?: { data: CmoOverview }; error?: unknown },
  fallback: string,
): Promise<DraftResult> {
  return result.data
    ? { overview: await withSkipped(result.data.data), error: null }
    : { overview: null, error: errorText(result.error, fallback) };
}

/**
 * Approves a post that waits for the owner; it then goes out. A TikTok video
 * goes out at once, with the owner's choices and confirmation.
 */
export async function approveDraft(
  projectId: string,
  postId: string,
  revision: number,
  tikTokSettings?: TikTokPostSettings,
): Promise<DraftResult> {
  return draftResult(
    await approveCmoDraftForProject({
      ...(await requireCore()),
      path: { projectId, postId },
      body: { revision, ...(tikTokSettings ? { tikTokSettings } : {}) },
    }),
    "Could not approve this post",
  );
}

/** What TikTok allows on the account a waiting video goes to, read now. */
export async function readTikTokCreator(
  projectId: string,
  postId: string,
): Promise<{ creator: CmoTikTokCreator | null; error: string | null }> {
  const { data, error } = await readCmoTikTokCreatorForDraft({
    ...(await requireCore()),
    path: { projectId, postId },
  });
  return data
    ? { creator: data.data, error: null }
    : {
        creator: null,
        error: errorText(error, "TikTok could not be read. Try again."),
      };
}

/** Declines a post Cuso made, or stops an approved one before it goes out. */
export async function declineDraft(
  projectId: string,
  postId: string,
  revision: number,
): Promise<DraftResult> {
  return draftResult(
    await declineCmoDraftForProject({
      ...(await requireCore()),
      path: { projectId, postId },
      body: { revision },
    }),
    "Could not decline this post",
  );
}

/** Saves the owner's own words on a post Cuso made. */
export async function editDraft(
  projectId: string,
  postId: string,
  revision: number,
  text: string,
): Promise<DraftResult> {
  return draftResult(
    await editCmoDraftForProject({
      ...(await requireCore()),
      path: { projectId, postId },
      body: { revision, text },
    }),
    "Could not save this post",
  );
}

export async function revertUpdate(
  projectId: string,
  id: string,
): Promise<CmoOverview> {
  const core = await requireCore();
  const { data } = await revertCmoUpdateForProject({
    ...core,
    path: { projectId, id },
  });
  if (!data) throw new Error("Could not revert the changes");
  return withSkipped(data.data);
}

type Core = Awaited<ReturnType<typeof requireCore>>;

function chatHeaders(
  core: Core,
  overview: Pick<CmoOverview, "organizationSlug">,
) {
  return overview.organizationSlug
    ? { ...core.headers, "X-Organization-Slug": overview.organizationSlug }
    : core.headers;
}

async function messagesFor(
  core: Core,
  overview: Pick<CmoOverview, "organizationSlug" | "roomId">,
): Promise<CusoMessage[]> {
  const headers = chatHeaders(core, overview);
  const read = () =>
    getChatsRoomsByIdMessages({
      client: core.client,
      headers,
      path: { id: overview.roomId },
      query: { limit: 50 },
    });
  let { data, response } = await read();
  // Hiring adds only the hirer to Cuso's room. Another workspace member who
  // opens this CMO joins it here; until then Core answers 404, the thread
  // stays empty and the unread count can never be cleared.
  if (!data && response?.status === 404) {
    const joined = await postChatsRoomsByIdMembersMe({
      client: core.client,
      headers,
      path: { id: overview.roomId },
    });
    if (joined.data) ({ data, response } = await read());
  }
  if (!data) throw new Error("Could not load chat");
  const messages = data.data;
  // An email thread shows folded under its first email (ADR 0093).
  const threads = await Promise.all(
    emailThreadRoots(messages).map(async (parentMessageId) => {
      const { data: thread } =
        await getChatsRoomsByIdThreadsByParentMessageIdMessages({
          client: core.client,
          headers,
          path: { id: overview.roomId, parentMessageId },
          query: { limit: 50 },
        });
      return [parentMessageId, thread?.data ?? []] as const;
    }),
  );
  return toCusoMessages(messages, Object.fromEntries(threads));
}

/** Advance only the current member's room timeline. Threads keep their own read state. */
export async function markChatRead(
  room: CusoRoom,
  revision: string,
): Promise<boolean> {
  const core = await requireCore();
  const { data } = await postChatsRoomsByIdRead({
    query: { ifRoomRevision: revision },
    client: core.client,
    headers: chatHeaders(core, room),
    path: { id: room.roomId },
  });
  return !!data;
}

/** The latest messages with Cuso, oldest first. */
export async function loadMessages(projectId: string): Promise<CusoMessage[]> {
  const core = await requireCore();
  const overview = await overviewOf(core, projectId);
  if (!overview) return [];
  return messagesFor(core, overview);
}

/** The words of a piece Cuso wrote into the owner's Files. */
export async function loadPieceText(
  projectId: string,
  entryId: string,
): Promise<string | null> {
  const core = await requireCore();
  const { data } = await getCmoCalendarEntryTextForProject({
    ...core,
    path: { projectId, id: entryId },
  });
  return data?.data.text ?? null;
}

/** Saves the owner's edits to a non-social piece kept in Files. */
export async function updatePieceText(
  projectId: string,
  entryId: string,
  text: string,
): Promise<{ overview: CmoOverview | null; error: string | null }> {
  const core = await requireCore();
  const { data, error } = await updateCmoCalendarEntryTextForProject({
    ...core,
    path: { projectId, id: entryId },
    body: { text },
  });
  if (error || !data) {
    return {
      overview: null,
      error: errorText(error, "Could not save this piece"),
    };
  }
  return { overview: await overviewOf(core, projectId), error: null };
}

/** Queues a fresh picture or video for one unsent calendar piece. */
export async function regenerateVisual(
  projectId: string,
  entryId: string,
  feedback?: string,
): Promise<{ overview: CmoOverview | null; error: string | null }> {
  const core = await requireCore();
  const trimmed = feedback?.trim();
  const { data, error } = await regenerateCmoCalendarEntryVisualForProject({
    ...core,
    path: { projectId, id: entryId },
    ...(trimmed ? { body: { feedback: trimmed } } : {}),
  });
  if (error || !data) {
    return {
      overview: null,
      error: errorText(error, "Could not regenerate this visual"),
    };
  }
  return { overview: await overviewOf(core, projectId), error: null };
}

/** Pulls a planned Day 8+ calendar entry into immediate production. */
export async function generateEntry(
  projectId: string,
  entryId: string,
): Promise<{ overview: CmoOverview | null; error: string | null }> {
  const core = await requireCore();
  const { data, error } = await generateCmoCalendarEntryForProject({
    ...core,
    path: { projectId, id: entryId },
  });
  if (error || !data) {
    return {
      overview: null,
      error: errorText(error, "Could not start generating this post"),
    };
  }
  return { overview: await overviewOf(core, projectId), error: null };
}

export async function loadCommercial(
  projectId: string,
  commercialId: string,
): Promise<CmoCommercial | null> {
  const { data } = await getCmoCalendarForProject({
    ...(await requireCore()),
    path: { projectId },
    query: { commercialId },
  });
  return (
    data?.data.commercials?.find((item) => item.id === commercialId) ?? null
  );
}

export async function retryCommercial(
  projectId: string,
  jobId: string,
): Promise<{ replacementId: string | null; error: string | null }> {
  const { data, error } = await generateCmoCalendarEntryForProject({
    ...(await requireCore()),
    path: { projectId, id: jobId },
    query: { action: "retryCommercial" },
  });
  if (error || !data) {
    return {
      replacementId: null,
      error: errorText(error, "Could not retry this commercial."),
    };
  }
  return {
    replacementId: parseCommercialCalendarId(data.data.affectedEntryIds[0]),
    error: null,
  };
}

/**
 * Schedules a completed weekly commercial video onto connected social channels.
 * TikTok posts are created as NEEDS_APPROVAL drafts for owner confirmation.
 */
export async function scheduleCommercial(
  projectId: string,
  jobId: string,
  input: ScheduleCommercialInput,
): Promise<{ overview: CmoOverview | null; error: string | null }> {
  const core = await requireCore();
  const { data, error } = await scheduleCmoCommercialForProject({
    ...core,
    path: { projectId, jobId },
    body: {
      channels: input.channels,
      ...(input.scheduledAt
        ? { scheduledAt: new Date(input.scheduledAt) }
        : {}),
      ...(input.caption ? { caption: input.caption } : {}),
    },
  });
  if (error || !data) {
    return {
      overview: null,
      error: errorText(error, "Could not schedule this commercial"),
    };
  }
  return { overview: await withSkipped(data.data), error: null };
}

/**
 * The pictures, videos and voice-overs Cuso started in chat, each as it
 * stands now. Empty when Core cannot say, so the chat still shows.
 */
export async function loadChatWork(projectId: string): Promise<ChatWork[]> {
  const core = await requireCore();
  const { data } = await getCmoChatWorkForProject({
    ...core,
    path: { projectId },
    query: { projection: "slim" },
  });
  return data?.data.items ?? [];
}

/** The full words of a file Cuso wrote, or of work he handed on. */
export async function loadChatWorkText(
  projectId: string,
  id: string,
): Promise<string | null> {
  const core = await requireCore();
  const { data } = await getCmoChatWorkTextForProject({
    ...core,
    path: { projectId, id },
  });
  return data?.data.text ?? null;
}

/** All the rows of a table Cuso made or filled in chat. */
export async function loadChatWorkTable(
  projectId: string,
  id: string,
): Promise<ChatTable | null> {
  const core = await requireCore();
  const { data } = await getCmoChatWorkTableForProject({
    ...core,
    path: { projectId, id },
  });
  return data?.data.table ?? null;
}

/** Overview and messages in one go, for the app's polling. */
export async function loadState(projectId: string): Promise<{
  overview: CmoOverview | null;
  messages: CusoMessage[];
}> {
  const core = await requireCore();
  // Any failure but a 404 throws, so it is not "not hired": showing the hire
  // flow would offer a second business.
  const overview = await loadOverview(projectId);
  if (!overview) return { overview: null, messages: [] };
  return { overview, messages: await messagesFor(core, overview) };
}

/** On-demand onboarding brand research media. */
export async function loadBrandMedia(
  projectId: string,
): Promise<CmoBrandMedia | null> {
  const core = await requireCore();
  const { data } = await getCmoBrandMediaForProject({
    ...core,
    path: { projectId },
  });
  if (!data) throw new Error("Could not load brand media");
  return data.data.brandMedia ?? null;
}

export interface LoadCommentsOptions {
  limit?: number;
  cursor?: string;
  network?: string;
  status?: "replied" | "owner";
}

export interface LoadCommentsResult {
  data: CmoComments | null;
  error: string | null;
}

/** Paginated handled social comments across all connected channels. */
export async function loadComments(
  projectId: string,
  options: LoadCommentsOptions = {},
): Promise<LoadCommentsResult> {
  const core = await requireCore();
  const { data, error } = await getCmoCommentsForProject({
    ...core,
    path: { projectId },
    query: {
      ...(options.limit !== undefined ? { limit: options.limit } : {}),
      ...(options.cursor ? { cursor: options.cursor } : {}),
      ...(options.network ? { network: options.network } : {}),
      ...(options.status ? { status: options.status } : {}),
    },
  });
  if (error || !data) {
    return {
      data: null,
      error: errorText(error, "Could not load comments. Try again."),
    };
  }
  return { data: data.data, error: null };
}

export interface LoadAppOptions {
  /** Active view in the app; chat-work and messages are skipped off chat/brain. */
  view?: View;
  /** Last held calendarRevision; `/calendar` is skipped when unchanged. */
  calendarRevision?: string;
  /** Last held updatesRevision; `/updates` is skipped when unchanged. */
  updatesRevision?: string;
  /** Last held brandBrainUpdatedAt ISO timestamp; refetched only when changed. */
  brandBrainUpdatedAt?: string | null;
}

/**
 * Lightweight shell poll + conditional slice fetches. Polls `/shell` (~10 KB)
 * instead of the monolithic overview, skips `chat-work` and `messages` when
 * not on chat (unless Cuso is actively running), and only calls `/calendar` or
 * `/updates` when Core's server-computed revision token changes.
 */
export async function loadApp(
  projectId: string,
  opts: LoadAppOptions = {},
): Promise<{
  overview: PolledOverview | null;
  messages?: CusoMessage[];
  work?: ChatWork[];
}> {
  const view = opts.view ?? "chat";
  const wantChat = view === "chat";
  const wantMessages = view === "chat" || view === "brain";
  const core = await requireCore();
  const [shellRes, work] = await Promise.all([
    getCmoOverviewShellForProject({ ...core, path: { projectId } }),
    wantChat
      ? loadChatWork(projectId).catch(() => [])
      : Promise.resolve(undefined),
  ]);
  if (shellRes.response?.status === 404) {
    // Mixed-version deploy compatibility: old Core does not serve `/shell` yet,
    // so fall back to the legacy monolithic overview endpoint instead of
    // dropping the poll.
    const legacy = await overviewOf(core, projectId);
    if (!legacy) return { overview: null, messages: [], work: [] };
    const [polled, messages] = await Promise.all([
      withoutHeldMonth(legacy, opts.calendarRevision),
      wantMessages || legacy.botStatus === "RUNNING"
        ? messagesFor(core, legacy).catch(() => undefined)
        : Promise.resolve(undefined),
    ]);
    return {
      overview: polled,
      ...(messages !== undefined ? { messages } : {}),
      ...(work !== undefined ? { work } : {}),
    };
  }
  if (!shellRes.data) throw new Error("Could not load CMO");
  const shell = await withSkipped(shellRes.data.data);

  const calendarChanged =
    !opts.calendarRevision || shell.calendarRevision !== opts.calendarRevision;
  const updatesChanged =
    (view === "chat" || view === "results") &&
    (!opts.updatesRevision || shell.updatesRevision !== opts.updatesRevision);
  const shellBrainAt = shell.brandBrainUpdatedAt
    ? new Date(shell.brandBrainUpdatedAt).toISOString()
    : null;
  const brainChanged =
    opts.brandBrainUpdatedAt !== undefined &&
    shellBrainAt !== opts.brandBrainUpdatedAt;
  const fetchMessages = wantMessages || shell.botStatus === "RUNNING";

  const [calendarRes, updatesRes, messages, fullForBrain] = await Promise.all([
    calendarChanged
      ? getCmoCalendarForProject({ ...core, path: { projectId } }).catch(
          () => null,
        )
      : null,
    updatesChanged
      ? getCmoUpdatesForProject({
          ...core,
          path: { projectId },
          query: { limit: 60 },
        }).catch(() => null)
      : null,
    fetchMessages
      ? messagesFor(core, shell).catch(() => undefined)
      : Promise.resolve(undefined),
    brainChanged ? overviewOf(core, projectId).catch(() => null) : null,
  ]);

  const calendar = calendarRes?.data?.data;
  const updates = updatesRes?.data?.data;
  // Advance each revision ONLY when its slice was actually fetched and
  // delivered; never mark skipped off-tab slices or failed reads as current.
  const deliveredCalendarRevision = calendar
    ? calendar.calendarRevision
    : opts.calendarRevision;
  const deliveredUpdatesRevision = updates
    ? updates.updatesRevision
    : opts.updatesRevision;
  const {
    calendarRevision: _shellCalendarRevision,
    updatesRevision: _shellUpdatesRevision,
    ...shellRest
  } = shell;
  const polled: PolledOverview = {
    ...shellRest,
    ...(deliveredCalendarRevision !== undefined
      ? {
          calendarRevision: deliveredCalendarRevision,
          monthRevision: deliveredCalendarRevision,
        }
      : {}),
    ...(deliveredUpdatesRevision !== undefined
      ? { updatesRevision: deliveredUpdatesRevision }
      : {}),
    ...(calendar
      ? {
          strategy: calendar.strategy,
          approvedStrategy: calendar.approvedStrategy,
          strategyShort: calendar.strategyShort,
          ...(calendar.strategyCalendarIncomplete !== undefined
            ? {
                strategyCalendarIncomplete: calendar.strategyCalendarIncomplete,
              }
            : {}),
          strategyVersion: calendar.strategyVersion,
          strategyVersions: calendar.strategyVersions,
          media: calendar.media,
          ...(calendar.commercials !== undefined
            ? { commercials: calendar.commercials }
            : {}),
          postRevisions: calendar.postRevisions,
          ...(calendar.postMetrics !== undefined
            ? { postMetrics: calendar.postMetrics }
            : {}),
          ...(calendar.humanApprovals !== undefined
            ? { humanApprovals: calendar.humanApprovals }
            : {}),
          ...(calendar.humanReviewRequests !== undefined
            ? { humanReviewRequests: calendar.humanReviewRequests }
            : {}),
          production: calendar.production,
          upNext: calendar.upNext,
        }
      : {}),
    ...(updates ? { updates: updates.updates } : {}),
    ...(fullForBrain
      ? { brandBrain: fullForBrain.brandBrain }
      : brainChanged
        ? {
            brandBrainUpdatedAt: opts.brandBrainUpdatedAt
              ? new Date(opts.brandBrainUpdatedAt)
              : null,
          }
        : {}),
  };
  return {
    overview: polled,
    ...(messages !== undefined ? { messages } : {}),
    ...(work !== undefined ? { work } : {}),
  };
}

/**
 * Posts the owner's message to the room the page was rendered with, without
 * reading the Cuso again, and hands back the message as Core stored it. The
 * page they wrote from goes with it, for Cuso only.
 */
export async function sendMessage(
  // Bound like every action here; the room already names where it goes.
  _projectId: string,
  room: CusoRoom,
  content: string,
  page?: PageContext | null,
): Promise<CusoMessage | null> {
  const text = content.trim();
  if (!text) return null;
  if (typeof room?.roomId !== "string" || typeof room.sokoBotId !== "string") {
    throw new Error(`${AGENT_NAME}'s room is missing`);
  }
  const core = await requireCore();
  const { data, error } = await postChatsRoomsByIdMessages({
    client: core.client,
    headers: chatHeaders(core, room),
    path: { id: room.roomId },
    body: {
      content: text,
      mentionedSokoBotIds: [room.sokoBotId],
      ...(page
        ? {
            pageContext: {
              title: page.title,
              path: page.path,
              summary: page.summary,
            },
          }
        : {}),
    },
  });
  if (error) throw new Error("Could not send the message");
  return data ? (toCusoMessages([data.data])[0] ?? null) : null;
}

/**
 * Keeps a picture the owner is about to send Cuso, base64. The browser scales
 * a large one down first; a refusal comes back as text.
 */
export async function uploadChatPicture(
  projectId: string,
  filename: string,
  picture: string,
): Promise<{ picture: ChatPicture | null; error: string | null }> {
  const core = await requireCore();
  const { data, error } = await uploadCmoChatPictureForProject({
    ...core,
    path: { projectId },
    body: { filename: filename.slice(0, 255), picture },
  });
  return data
    ? {
        picture: { name: data.data.name, url: data.data.url },
        error: null,
      }
    : {
        picture: null,
        error: errorText(error, "The picture could not be sent. Try again."),
      };
}

function errorText(error: unknown, fallback: string): string {
  return error && typeof error === "object" && "message" in error
    ? String((error as { message: unknown }).message)
    : fallback;
}

/**
 * Asks Cuso for the strategy, or for a change to it. Returns the overview
 * with his new work running, or why it could not start.
 */
export async function requestStrategy(
  projectId: string,
  note?: string,
): Promise<{
  overview: CmoOverview | null;
  error: string | null;
}> {
  const core = await requireCore();
  const { error } = await requestCmoStrategyForProject({
    ...core,
    path: { projectId },
    body: note?.trim() ? { note: note.trim() } : {},
  });
  return {
    overview: await loadOverview(projectId),
    error: error ? errorText(error, "Could not start the strategy") : null,
  };
}

/**
 * The owner's own monthly budget for fully managed ads, in US dollars; Cuso
 * re-plans the ads around it.
 */
export async function setAdBudget(
  projectId: string,
  monthly: number,
): Promise<{ overview: CmoOverview | null; error: string | null }> {
  const core = await requireCore();
  const { error } = await setCmoAdBudgetForProject({
    ...core,
    path: { projectId },
    body: { monthly },
  });
  return {
    overview: await overviewOf(core, projectId),
    error: error ? errorText(error, "Could not set the budget") : null,
  };
}

/**
 * What the owner lets Cuso spend a month in their own Meta ad account, in
 * that account's currency. They pay Meta directly; zero clears it.
 */
export async function setMetaAdBudget(
  projectId: string,
  accountId: string,
  monthly: number,
): Promise<{ overview: CmoOverview | null; error: string | null }> {
  const core = await requireCore();
  const { error } = await setCmoMetaAdBudgetForProject({
    ...core,
    path: { projectId },
    body: { accountId, monthly },
  });
  return {
    overview: await overviewOf(core, projectId),
    error: error ? errorText(error, "Could not set the budget") : null,
  };
}

/**
 * The founder moved on from the Accounts step: the checkout comes next
 * (ADR 0068), or the chat for a Cuso with Tester credits. A
 * connection already counts; skipping is kept in CMO's cookie. It goes to
 * the app's home, not back to the address it came from: back from a
 * connection, that address keeps the Accounts step open.
 */
export async function finishAccounts(projectId: string): Promise<never> {
  await skipStep(projectId, "accounts");
  revalidatePath("/");
  redirect(`/?project=${encodeURIComponent(projectId)}`);
}

/**
 * The founder chose to leave Cuso's questions about the brand for later; they
 * stay reachable from the Brand step. Kept in CMO's cookie like the accounts.
 */
export async function skipBrandQuestions(
  projectId: string,
): Promise<CmoOverview> {
  return skipStep(projectId, "questions");
}

/**
 * Archives the Cuso on screen and opens the hire form, with a new
 * organization selected, even when other Cusos remain (ADR 0065). A refusal
 * (not an owner or admin) comes back as text.
 */
export async function startOver(projectId: string): Promise<string | null> {
  const core = await requireCore();
  const { error } = await startCmoOverForProject({
    ...core,
    path: { projectId },
  });
  if (error) {
    return error && typeof error === "object" && "message" in error
      ? String((error as { message: unknown }).message)
      : "Could not start over";
  }
  revalidatePath("/");
  // A person who may not hire goes to the Cusos left, or the invite-only page.
  const list = await loadCusos().catch(() => undefined);
  redirect(list?.mayHire === false ? "/?cusos=1" : "/?hire=1");
}

/**
 * Platform admin in-place restart: resets Brand Brain, strategy, and unsent
 * posts while preserving billing, credits, connected accounts, and published
 * posts, then opens onboarding from scratch on the same Project.
 */
export async function adminRestartCmo(
  projectId: string,
): Promise<string | null> {
  const core = await requireCore();
  const { error } = await restartCmoForProject({
    ...core,
    path: { projectId },
  });
  if (error) {
    return errorText(error, "Could not restart from scratch");
  }
  (await cookies()).delete(skippedStepsCookie(projectId));
  revalidatePath("/");
  redirect(`/?project=${encodeURIComponent(projectId)}`);
}

/** Moves this Cuso's routines to the owner's time zone; a refusal comes back as text. */
export async function setTimeZone(
  projectId: string,
  timeZone: string,
): Promise<string | null> {
  const { error } = await setCmoTimeZoneForProject({
    ...(await requireCore()),
    path: { projectId },
    body: { timeZone },
  });
  if (error) return errorText(error, "Could not change the time zone");
  revalidatePath("/");
  return null;
}

async function saveEmailChoice(
  projectId: string,
  body: { enabled: boolean } | { recoveryEmails: boolean },
): Promise<string | null> {
  const { error } = await setCmoEmailAsksForProject({
    ...(await requireCore()),
    path: { projectId },
    body,
  });
  if (error) return errorText(error, "Could not change your emails");
  revalidatePath("/");
  return null;
}

/** Turns this member's asks by email from Cuso on or off; a refusal comes back as text. */
export async function setEmailAsks(
  projectId: string,
  enabled: boolean,
): Promise<string | null> {
  return saveEmailChoice(projectId, { enabled });
}

/** Turns this person's reminders about unfinished steps on or off; a refusal comes back as text. */
export async function setRecoveryEmails(
  projectId: string,
  enabled: boolean,
): Promise<string | null> {
  return saveEmailChoice(projectId, { recoveryEmails: enabled });
}

/** The member closed the dialog about Cuso's newer version; it stays closed. */
export async function markUpgradeSeen(
  projectId: string,
  versionId: string,
): Promise<void> {
  await markCmoUpgradeSeenForProject({
    ...(await requireCore()),
    path: { projectId },
    body: { versionId },
  });
}

/** A browser's time zone when this server knows it, else nothing. */
function knownTimeZone(value: FormDataEntryValue | null): string | undefined {
  const timeZone = String(value ?? "").trim();
  if (!timeZone) return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    return undefined;
  }
}

/** The CMO plans, for the checkout step; none when Core cannot read them from Polar. */
export async function loadPlans(): Promise<CmoSubscriptionPlan[] | null> {
  const { data } = await listCmoPlans(await requireCore());
  return data?.data ?? null;
}

/**
 * Where the provider sends the founder back after connecting. The address
 * names the Project it started from, so the connection finishes on that Cuso.
 */
async function callbackUrl(
  path: string,
  params: Record<string, string> & { project: string },
): Promise<string> {
  const requestHeaders = await headers();
  const host =
    requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host");
  const proto =
    requestHeaders.get("x-forwarded-proto") ??
    (host?.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}${path}?${new URLSearchParams(params)}`;
}

/**
 * Request options in Cuso's workspace for the standard routes, which find an
 * organization's Project and contacts only with its slug header.
 */
async function inCusoWorkspace(
  overview: Pick<CmoOverview, "organizationSlug">,
) {
  const core = await requireCore();
  return {
    ...core,
    headers: {
      ...core.headers,
      ...(overview.organizationSlug
        ? { "x-organization-slug": overview.organizationSlug }
        : {}),
    },
  };
}

/** Starts connecting a network; the browser goes to the returned URL. */
type SocialProvider =
  | "x"
  | "linkedin"
  | "instagram"
  | "facebook"
  | "youtube"
  | "tiktok";

/** Connects a network from the app's Channels page. */
export async function connectChannel(
  projectId: string,
  provider: SocialProvider,
): Promise<{ url: string | null; error: string | null }> {
  return startChannel(projectId, provider, "app");
}

/** Connects a network on the Accounts step; the founder comes back to it. */
export async function connectSetupChannel(
  projectId: string,
  provider: SocialProvider,
): Promise<{ url: string | null; error: string | null }> {
  return startChannel(projectId, provider, "onboarding");
}

/**
 * Signs in again to put another account in a connection's place, such as a
 * company Page instead of a profile. Its waiting posts move to the new one.
 */
export async function changeChannel(
  projectId: string,
  socialConnectionId: string,
): Promise<{ url: string | null; error: string | null }> {
  return startChannel(projectId, { socialConnectionId }, "app");
}

/**
 * Disconnects a social account from this Cuso's Project so scheduled posts
 * stop publishing there until the owner connects an account again.
 */
export async function disconnectChannel(
  projectId: string,
  socialConnectionId: string,
): Promise<{ overview: CmoOverview | null; error: string | null }> {
  const core = await requireCore();
  const { data, error } = await disconnectCmoSocialConnectionForProject({
    ...core,
    path: { projectId, connectionId: socialConnectionId },
  });
  if (!data) {
    return {
      overview: null,
      error: errorText(error, "Could not disconnect the account"),
    };
  }
  revalidatePath("/");
  try {
    const overview = await overviewOf(core, projectId);
    if (!overview) {
      return {
        overview: null,
        error: "Could not refresh your accounts. Reload to check the status.",
      };
    }
    return { overview, error: null };
  } catch {
    return {
      overview: null,
      error: "Could not refresh your accounts. Reload to check the status.",
    };
  }
}

async function startChannel(
  projectId: string,
  target: SocialProvider | { socialConnectionId: string },
  from: "onboarding" | "app",
): Promise<{ url: string | null; error: string | null }> {
  const { data, error } = await initiateCmoSocialConnectionForProject({
    ...(await requireCore()),
    path: { projectId },
    body: {
      ...(typeof target === "string"
        ? { action: "connect" as const, provider: target }
        : { action: "replace" as const, ...target }),
      callbackUrl: await callbackUrl("/connect/callback", {
        from,
        project: projectId,
      }),
    },
  });
  if (!data) {
    return { url: null, error: errorText(error, "Could not start connecting") };
  }
  return { url: data.data.redirectUrl, error: null };
}

/**
 * Redeems the provider's one-use callback session, which Core needs before
 * it keeps a connection. Without a session there is nothing to redeem.
 */
async function redeemCallback(
  projectId: string,
  connectionId: string,
  sessionUri: string | null,
): Promise<void> {
  if (!sessionUri) return;
  const overview = await requireOverview(projectId);
  await postComposioCallbackComplete({
    ...(await inCusoWorkspace(overview)),
    body: { connectionId, sessionUri },
  });
}

/** What a provider's return address carries about one sign-in. */
export interface ChannelSignIn {
  connectionId: string;
  sessionUri?: string | null;
  /** TikTok and LinkedIn come back with a one-use proof instead of a session. */
  callbackProof?: string | null;
  /** LinkedIn only: Zernio's connection awaiting the pick among the sign-in's accounts. */
  zernioConnectionId?: string | null;
}

export type ChannelFinalized =
  | { state: "connected" }
  /** The sign-in reaches several accounts: the owner picks one. */
  | { state: "choose"; choices: SocialAccountChoice[] }
  | { state: "failed"; reason: ConnectFailure };

const CONNECT_FAILURES: Partial<Record<CoreApiErrorKind, ConnectFailure>> = {
  [CORE_API_ERROR_KINDS.SOCIAL_FACEBOOK_PAGE_REQUIRED]: "no_page",
  [CORE_API_ERROR_KINDS.SOCIAL_YOUTUBE_CHANNEL_REQUIRED]: "no_channel",
  [CORE_API_ERROR_KINDS.SOCIAL_YOUTUBE_QUOTA_EXCEEDED]: "youtube_busy",
};

/**
 * Finishes a connection after the provider sent the founder back, as the
 * account they picked when the sign-in reaches several.
 */
export async function finalizeChannel(
  projectId: string,
  signIn: ChannelSignIn,
  accountChoiceId?: string,
): Promise<ChannelFinalized> {
  await redeemCallback(
    projectId,
    signIn.connectionId,
    signIn.sessionUri ?? null,
  );
  const { data, error } = await finalizeCmoSocialConnectionForProject({
    ...(await requireCore()),
    path: { projectId },
    body: {
      connectionId: signIn.connectionId,
      ...(signIn.callbackProof ? { callbackProof: signIn.callbackProof } : {}),
      ...(signIn.zernioConnectionId
        ? { zernioConnectionId: signIn.zernioConnectionId }
        : {}),
      ...(accountChoiceId ? { accountChoiceId } : {}),
    },
  });
  if (!data) {
    const kind =
      error && typeof error === "object" && "kind" in error
        ? (String(error.kind) as CoreApiErrorKind)
        : null;
    return {
      state: "failed",
      reason: (kind && CONNECT_FAILURES[kind]) ?? "failed",
    };
  }
  return data.data.state === "choose"
    ? { state: "choose", choices: data.data.choices }
    : { state: "connected" };
}

/** A sign-in that waits for the owner's pick, and where it started. */
export interface WaitingChannelSignIn {
  project: string;
  from: string | null;
  signIn: ChannelSignIn;
}

/**
 * Keeps a sign-in for the account picker in a cookie this server alone reads,
 * so its tokens stay out of the picker's address. The provider's own limit on
 * the sign-in is fifteen minutes.
 */
export async function keepChannelSignIn(
  waiting: WaitingChannelSignIn,
): Promise<void> {
  (await cookies()).set(CONNECT_SIGN_IN_COOKIE, JSON.stringify(waiting), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/connect",
    maxAge: 15 * 60,
  });
}

/** The sign-in waiting for a pick, or null once it was used or ran out. */
export async function waitingChannelSignIn(): Promise<WaitingChannelSignIn | null> {
  const raw = (await cookies()).get(CONNECT_SIGN_IN_COOKIE)?.value;
  if (!raw) return null;
  try {
    const waiting = JSON.parse(raw) as Partial<WaitingChannelSignIn>;
    return typeof waiting.project === "string" &&
      typeof waiting.signIn?.connectionId === "string"
      ? {
          project: waiting.project,
          from: typeof waiting.from === "string" ? waiting.from : null,
          signIn: waiting.signIn,
        }
      : null;
  } catch {
    return null;
  }
}

/** Connects the account the owner picked and ends the waiting sign-in. */
export async function chooseChannelAccount(
  accountChoiceId: string,
): Promise<ChannelFinalized> {
  const waiting = await waitingChannelSignIn();
  if (!waiting) return { state: "failed", reason: "failed" };
  const result = await finalizeChannel(
    waiting.project,
    waiting.signIn,
    accountChoiceId,
  ).catch((): ChannelFinalized => ({ state: "failed", reason: "failed" }));
  (await cookies()).delete({ name: CONNECT_SIGN_IN_COOKIE, path: "/connect" });
  return result;
}

/** Starts connecting Google Ads or Meta Ads; the browser goes to the returned URL. */
export async function managedGoogleAds(
  projectId: string,
  action: ManagedGoogleAction,
): Promise<{ state: ManagedGoogleState | null; error: string | null }> {
  const core = await requireCore();
  const body =
    action.action === "checkout"
      ? {
          ...action,
          returnUrl: await callbackUrl(VIEW_PATHS.budget, {
            project: projectId,
          }),
        }
      : action;
  const { data, error } = await manageCmoGoogleAds({
    ...core,
    path: { projectId },
    body,
  });
  return data
    ? { state: data.data, error: null }
    : {
        state: null,
        error: errorText(error, "Could not confirm your Google Ads setup."),
      };
}

export async function connectAds(
  projectId: string,
  provider: "google_ads" | "meta_ads",
  from: "onboarding" | "app",
): Promise<{ url: string | null; error: string | null }> {
  const core = await requireCore();
  if (provider !== "meta_ads")
    return { url: null, error: "Set up Google ads in Channels." };
  const { data, error } = await connectCmoAdsForProject({
    ...core,
    path: { projectId, provider },
    body: {
      returnUrl: await callbackUrl("/ads/callback", {
        from,
        project: projectId,
      }),
    },
  });
  if (!data) {
    return { url: null, error: errorText(error, "Could not start connecting") };
  }
  return { url: data.data.redirectUrl, error: null };
}

/** Finishes an ad connection after the founder signed in. */
export async function finalizeAds(
  projectId: string,
  connectionId: string,
  sessionUri: string | null,
): Promise<CmoAdsFinalized | null> {
  const core = await requireCore();
  const { data } = await finalizeCmoAdsForProject({
    ...core,
    path: { projectId },
    body: { connectionId, sessionUri },
  });
  return data?.data ?? null;
}

/** The ad accounts a connection reaches, for the founder to pick one. */
export async function loadAdChoices(
  projectId: string,
  adConnectionId: string,
): Promise<AvailableAdAccount[]> {
  const core = await requireCore();
  const { data } = await listCmoAdChoicesForProject({
    ...core,
    path: { projectId, adConnectionId },
  });
  if (!data) throw new Error("Could not load ad accounts");
  return data.data.accounts;
}

/** Attaches the ad account the founder picked. */
export async function chooseAdAccount(
  projectId: string,
  adConnectionId: string,
  externalAccountId: string,
): Promise<boolean> {
  const core = await requireCore();
  const { error } = await chooseCmoAdAccountForProject({
    ...core,
    path: { projectId },
    body: { adConnectionId, externalAccountId },
  });
  return !error;
}

/** Every ad account with its campaigns and numbers. */
export async function loadAdCampaigns(
  projectId: string,
  range: "LAST_7_DAYS" | "LAST_30_DAYS",
): Promise<CmoAdCampaigns["accounts"]> {
  const core = await requireCore();
  const { data } = await listCmoAdCampaignsForProject({
    ...core,
    path: { projectId },
    query: { range },
  });
  return data?.data.accounts ?? [];
}

/** Launches a search ad Cuso wrote; a refusal comes back as text. */
export async function launchAd(
  projectId: string,
  entryId: string,
): Promise<{ overview: CmoOverview | null; error: string | null }> {
  const core = await requireCore();
  const { data, error } = await launchCmoSearchAdForProject({
    ...core,
    path: { projectId },
    body: { entryId },
  });
  if (!data) {
    return { overview: null, error: errorText(error, "Could not launch it") };
  }
  revalidatePath("/");
  return { overview: await withSkipped(data.data), error: null };
}

export async function loadAdReviews(projectId: string) {
  const { data } = await listCmoAdReviews({
    ...(await requireCore()),
    path: { projectId },
  });
  return data?.data.reviews ?? null;
}
export async function decideAdChange(
  projectId: string,
  body: DecideCmoAdChangeData["body"],
) {
  const { data, error } = await decideCmoAdChange({
    ...(await requireCore()),
    path: { projectId },
    body,
  });
  return {
    reviews: data?.data.reviews ?? null,
    error: data ? null : errorText(error, "Could not save that decision."),
  };
}
export async function loadMetaPreview(projectId: string, entryId: string) {
  const { data, error } = await previewCmoMetaAd({
    ...(await requireCore()),
    path: { projectId },
    query: { entryId },
  });
  return {
    data: data?.data ?? null,
    error: data
      ? null
      : errorText(error, "Could not load the ad. Check your Page and media."),
  };
}

/** Creates a paused Meta campaign with its ad set, creative and ad. Core returns refusals as text. */
export async function createMetaCampaign(
  projectId: string,
  input: CreateCmoMetaCampaignForProjectData["body"],
): Promise<{ overview: CmoOverview | null; error: string | null }> {
  const core = await requireCore();
  const { data, error } = await createCmoMetaCampaignForProject({
    ...core,
    path: { projectId },
    body: input,
  });
  if (!data) {
    return {
      overview: null,
      error: errorText(error, "Could not create the Meta campaign"),
    };
  }
  revalidatePath("/");
  return { overview: await withSkipped(data.data), error: null };
}

/** Pauses or starts a campaign; a refusal comes back as text. */
export async function setAdCampaignStatus(
  projectId: string,
  input: {
    accountId: string;
    campaignId: string;
    status: "ACTIVE" | "PAUSED";
  },
): Promise<{ overview: CmoOverview | null; error: string | null }> {
  const core = await requireCore();
  const { data, error } = await setCmoAdCampaignStatusForProject({
    ...core,
    path: { projectId },
    body: input,
  });
  if (!data) {
    return { overview: null, error: errorText(error, "Could not change it") };
  }
  revalidatePath("/");
  return { overview: await withSkipped(data.data), error: null };
}

export async function setAuditAccess(
  projectId: string,
  access: AuditChoice | "public",
): Promise<string | null> {
  const { data, error } = await setCmoGoogleAuditAccessForProject({
    ...(await requireCore()),
    path: { projectId },
    body: { access },
  });
  if (!data)
    return errorText(
      error,
      "Could not update SEO Bot access. Try again on SEO.",
    );
  if (access === "public") (await cookies()).delete(auditCookie(projectId));
  if (data.data.access !== access)
    return "Search Console is shared. Analytics needs a single property matching this site.";
  return null;
}

/** Starts connecting a measurement source to Cuso; the browser goes to the returned URL. */
export async function connectMeasurement(
  projectId: string,
  provider: CmoMeasurement["provider"],
  from: "research" | "launch" | "app" | "seo" | "channels",
  alsoSearchConsole = false,
  audit?: AuditChoice,
): Promise<{ url: string | null; error: string | null }> {
  const core = await requireCore();
  if (from !== "research" && from !== "seo")
    return startMeasurement(core, projectId, provider, from);
  const overview = await overviewOf(core, projectId);
  if (!overview)
    return { url: null, error: "Could not check your connections. Try again." };
  const requested = GOOGLE_SOURCES.filter(
    (id) =>
      id === provider || (provider === "google_analytics" && alsoSearchConsole),
  );
  return startGoogleSetup(core, overview, requested, from, audit);
}

async function startGoogleSetup(
  core: Awaited<ReturnType<typeof requireCore>>,
  overview: CmoOverview,
  requested: GoogleSource[],
  from: "research" | "seo",
  audit?: AuditChoice,
) {
  const missing = missingGoogleSources(overview.measurement);
  // Only a verified property mismatch warrants replacing an active account.
  if (
    from === "seo" &&
    requested.includes("google_search_console") &&
    overview.measurement.some(
      (s) =>
        s.provider === "google_search_console" &&
        s.status === "connected" &&
        !s.readOnly,
    ) &&
    (await loadSeo(overview.projectId))?.searchConsole.status === "no_property"
  )
    missing.push("google_search_console");
  const [first, second] = requested.filter((id) => missing.includes(id));
  if (!first) {
    const error = audit
      ? await setAuditAccess(overview.projectId, audit)
      : null;
    return { url: null, error };
  }
  return startMeasurement(
    core,
    overview.projectId,
    first,
    from,
    second ? crypto.randomUUID() : undefined,
    audit,
  );
}

async function startMeasurement(
  core: Awaited<ReturnType<typeof requireCore>>,
  projectId: string,
  provider: CmoMeasurement["provider"],
  from: string,
  pair?: string,
  audit?: AuditChoice,
) {
  const nonce = audit ? crypto.randomUUID() : undefined;
  const { data, error } = await connectCmoMeasurementForProject({
    ...core,
    path: { projectId, provider },
    body: {
      returnUrl: await callbackUrl("/measure/callback", {
        provider,
        from,
        project: projectId,
        ...(pair ? { pair } : {}),
        ...(nonce ? { audit: nonce } : {}),
      }),
    },
  });
  if (!data) {
    return { url: null, error: errorText(error, "Could not start connecting") };
  }
  if (audit && nonce && provider !== "shopify")
    await rememberAuditChoice(projectId, provider, from, nonce, audit);
  if (pair) {
    (await cookies()).set(googlePairCookie(projectId), pair, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 15 * 60,
    });
  }
  return { url: data.data.redirectUrl, error: null };
}

/**
 * Starts Polar's hosted checkout for this Cuso's CMO plan; the browser goes
 * to the returned URL. After paying, Polar sends the person back to the home
 * page, which shows the confirming state (`step=subscribed`) until the
 * payment is in; its back link leads to the plans without that marker.
 */
/**
 * The GA4 ids a checkout carries so Core reports the paid order: only with
 * analytics consent (the same rule the tag follows) and no GPC signal.
 */
async function checkoutAnalytics() {
  const [store, requestHeaders] = await Promise.all([cookies(), headers()]);
  const consent = analyticsConsent(
    store.get(CONSENT_COOKIE)?.value,
    requestHeaders.get("x-vercel-ip-country"),
  );
  if (consent !== "granted" || requestHeaders.get("sec-gpc") === "1") {
    return undefined;
  }
  return (
    gaIds(store.get("_ga")?.value, store.get(GA_SESSION_COOKIE)?.value) ??
    undefined
  );
}

export async function startPlanCheckout(
  projectId: string,
  interval: CmoSubscriptionPlan["interval"],
  /** The plan Polar opens on; without one, the cheapest. */
  tier?: string,
): Promise<{ url: string | null; error: string | null }> {
  const core = await requireCore();
  const { data, error } = await startCmoPlanCheckoutForProject({
    ...core,
    path: { projectId },
    body: {
      interval,
      tier,
      returnUrl: await callbackUrl("/", {
        project: projectId,
        step: "subscribed",
      }),
      // Back without paying: the plans again, not the confirming state.
      backUrl: await callbackUrl("/", { project: projectId }),
      analytics: await checkoutAnalytics(),
    },
  });
  if (!data) {
    return {
      url: null,
      error: errorText(error, "Could not open the checkout"),
    };
  }
  return { url: data.data.url, error: null };
}

/**
 * Starts Polar's checkout for a Project top-up of this Cuso; the browser goes
 * to the returned URL and comes back to this Cuso.
 */
export async function startTopUp(
  projectId: string,
): Promise<{ url: string | null; error: string | null }> {
  const core = await requireCore();
  const { data, error } = await startCmoTopUpForProject({
    ...core,
    path: { projectId },
    body: {
      returnUrl: await callbackUrl("/", { project: projectId }),
      analytics: await checkoutAnalytics(),
    },
  });
  if (!data) {
    return {
      url: null,
      error: errorText(error, "Could not open the checkout"),
    };
  }
  return { url: data.data.url, error: null };
}

/**
 * A tester continues this Cuso without a subscription: Core gives his Project
 * Tester credits. A refusal comes back as text.
 */
export async function skipSubscription(projectId: string): Promise<{
  error: string | null;
}> {
  const core = await requireCore();
  const { data, error } = await skipCmoSubscriptionForProject({
    ...core,
    path: { projectId },
  });
  if (!data) {
    return {
      error: errorText(error, "Could not continue without a subscription"),
    };
  }
  return { error: null };
}

/**
 * Moves this Cuso to another tier of his interval (owners and admins). An
 * upgrade applies at once; a downgrade at the next renewal. His current tier
 * while a downgrade is pending keeps the plan.
 */
export async function changePlan(
  projectId: string,
  tier: string,
): Promise<{
  change: "upgrade" | "downgrade" | "kept" | null;
  error: string | null;
}> {
  const core = await requireCore();
  const { data, error } = await changeCmoPlanForProject({
    ...core,
    path: { projectId },
    body: { tier },
  });
  if (!data) {
    return {
      change: null,
      error: errorText(error, "Could not change the plan"),
    };
  }
  return { change: data.data.change, error: null };
}

/**
 * Opens Polar's customer portal for this Cuso's organization (owners and
 * admins); it links back to Settings.
 */
export async function openPortal(
  projectId: string,
): Promise<{ url: string | null; error: string | null }> {
  const core = await requireCore();
  const { data, error } = await openCmoCustomerPortalForProject({
    ...core,
    path: { projectId },
    body: {
      returnUrl: await callbackUrl(VIEW_PATHS.settings, { project: projectId }),
    },
  });
  if (!data) {
    return { url: null, error: errorText(error, "Could not open billing") };
  }
  return { url: data.data.url, error: null };
}

/** Finishes a measurement connection after the founder signed in. */
export async function finalizeMeasurement(
  projectId: string,
  provider: CmoMeasurement["provider"],
  sessionUri: string | null,
): Promise<boolean> {
  // Back from Composio's verifier: redeeming the session for Cuso's bot also
  // keeps the connection.
  if (sessionUri) {
    const overview = await requireOverview(projectId);
    const { data, error } = await completeSokoBotIntegrationAuth({
      ...(await inCusoWorkspace(overview)),
      path: { sokoBotId: overview.sokoBotId },
      body: { sessionUri },
    });
    return (
      !error &&
      data?.data.provider === provider &&
      data.data.status === "ACTIVE"
    );
  }
  const core = await requireCore();
  const { error } = await finalizeCmoMeasurementForProject({
    ...core,
    path: { projectId, provider },
  });
  return !error;
}

/**
 * The owner's photo for Cuso's talking videos, sent with their consent. The
 * browser scales it down first; a refusal comes back as text.
 */
export async function setPresenter(
  projectId: string,
  photo: string,
): Promise<{ error: string | null }> {
  const core = await requireCore();
  const { data, error } = await setCmoPresenterForProject({
    ...core,
    path: { projectId },
    body: { photo, consent: true },
  });
  return { error: data ? null : errorText(error, "Could not save the photo") };
}

/** Stop using the owner's photo in talking videos. */
export async function clearPresenter(
  projectId: string,
): Promise<{ error: string | null }> {
  const core = await requireCore();
  const { data, error } = await clearCmoPresenterForProject({
    ...core,
    path: { projectId },
  });
  return {
    error: data ? null : errorText(error, "Could not remove the photo"),
  };
}

/** Updates Project talking/short video settings (music, B-roll, defaults). */
export async function updateVideoSettings(
  projectId: string,
  settings: Partial<NonNullable<CmoOverview["videoSettings"]>>,
): Promise<{ overview: CmoOverview | null; error: string | null }> {
  const core = await requireCore();
  const { data, error } = await setCmoVideoSettingsForProject({
    ...core,
    path: { projectId },
    body: settings,
  });
  if (error || !data) {
    return {
      overview: null,
      error: errorText(error, "Could not save your video settings"),
    };
  }
  return { overview: await overviewOf(core, projectId), error: null };
}

/** The Results ROI rollup and daily before/after trend series (30d or 90d, default 90d). */
export async function loadResults(
  projectId: string,
  days?: 30 | 90,
): Promise<CmoResults | null> {
  const core = await requireCore();
  const { data } = await getCmoResultsForProject({
    ...core,
    path: { projectId },
    ...(days ? { query: { days: String(days) as "30" | "90" } } : {}),
  });
  return data?.data ?? null;
}

/** The SEO tab: the weekly audit, Search Console, suggestions and keyword searches. */
export async function loadSeo(projectId: string): Promise<CmoSeo | null> {
  const core = await requireCore();
  const { data } = await getCmoSeoForProject({ ...core, path: { projectId } });
  return data?.data ?? null;
}

/** Keyword ideas for a topic; a refusal (none left today, research down) comes back as text. */
export async function searchKeywords(
  projectId: string,
  topic: string,
): Promise<{ search: CmoKeywordSearch | null; error: string | null }> {
  const core = await requireCore();
  const { data, error } = await searchCmoKeywordsForProject({
    ...core,
    path: { projectId },
    body: { topic },
  });
  return data
    ? { search: data.data, error: null }
    : { search: null, error: errorText(error, "Could not search keywords") };
}

/** Marks a page change or article done, dismisses it, or opens it again. */
export async function setSeoSuggestionStatus(
  projectId: string,
  id: string,
  status: "open" | "approved" | "done" | "dismissed",
  /** With approved: the new text the owner read. */
  newText?: string | null,
): Promise<string | null> {
  const core = await requireCore();
  const { error } = await setCmoSeoSuggestionStatusForProject({
    ...core,
    path: { projectId, id },
    body: status === "approved" ? { status, newText } : { status },
  });
  return error ? errorText(error, "Could not save that") : null;
}

/** The owner's own wording for a page change that still waits on their OK. */
export async function setSeoSuggestionText(
  projectId: string,
  id: string,
  newText: string,
  /** The wording the owner read before they changed it. */
  seenNewText: string,
): Promise<string | null> {
  const core = await requireCore();
  const { error } = await setCmoSeoSuggestionTextForProject({
    ...core,
    path: { projectId, id },
    body: { newText, seenNewText },
  });
  return error ? errorText(error, "Could not save that") : null;
}

/** Saves who puts the approved SEO changes on the site; a null email removes them. */
export async function setSiteBuilder(
  projectId: string,
  name: string | null,
  email: string | null,
  /** True makes a new link: the one sent before stops opening. */
  newLink?: boolean,
): Promise<string | null> {
  const core = await requireCore();
  const { error } = await setCmoSiteBuilderForProject({
    ...core,
    path: { projectId },
    body: { name, email, ...(newLink && { newLink }) },
  });
  return error ? errorText(error, "Could not save that") : null;
}

/** Emails the site builder a link to the approved SEO changes. */
export async function sendSeoChangesToBuilder(
  projectId: string,
): Promise<string | null> {
  const core = await requireCore();
  const { error } = await sendCmoSeoChangesToBuilderForProject({
    ...core,
    path: { projectId },
  });
  return error ? errorText(error, "Could not send that") : null;
}

/**
 * Records where the owner published a landing page. The note says what
 * happened to the search ads on its search.
 */
export async function markLandingPageLive(
  projectId: string,
  id: string,
  url: string,
): Promise<{ note: string | null; error: string | null }> {
  const core = await requireCore();
  const { data, error } = await markCmoLandingPageLiveForProject({
    ...core,
    path: { projectId, id },
    body: { url },
  });
  if (!data)
    return { note: null, error: errorText(error, "Could not save that") };
  if (data.data.page.kind === "article")
    return {
      error: null,
      note: "Article verified. See Results for search activity as data comes in.",
    };
  const { adsUpdated, adsLaunched } = data.data;
  const ads = (count: number) =>
    count === 1 ? "1 search ad" : `${count} search ads`;
  return {
    error: null,
    note: [
      adsUpdated > 0
        ? `${ads(adsUpdated)} for this search now ${adsUpdated === 1 ? "sends" : "send"} people to the page.`
        : null,
      adsLaunched > 0
        ? `${ads(adsLaunched)} already launched ${adsLaunched === 1 ? "keeps its" : "keep their"} address: pause it and ask ${AGENT_NAME} to write it again for the page.`
        : null,
      adsUpdated + adsLaunched === 0
        ? `Saved. There is no search ad for this search yet; ask ${AGENT_NAME} for one and it will send people here.`
        : null,
    ]
      .filter(Boolean)
      .join(" "),
  };
}

/** "More article ideas" (no id) or "Write the article" (its id): Cuso starts, his answer lands in the chat. */
export async function askCusoForArticles(
  projectId: string,
  articleId?: string,
  write = false,
): Promise<string | null> {
  const core = await requireCore();
  const { error } = articleId
    ? await requestCmoArticleDraftForProject({
        ...core,
        path: { projectId, id: articleId },
      })
    : await requestCmoArticleIdeasForProject({
        ...core,
        path: { projectId },
        body: { write },
      });
  return error ? errorText(error, `${AGENT_NAME} could not start`) : null;
}

/** The Competitors page of this Cuso; null when it cannot be read. */
/** Every picture Cuso made for the month's posts (Settings, Pictures). */
export async function loadPictures(
  projectId: string,
  filters: { network?: string; month?: string; chosen?: boolean },
): Promise<CmoPictures | null> {
  const core = await requireCore();
  const { data } = await getCmoPicturesForProject({
    ...core,
    path: { projectId },
    query: {
      network: filters.network,
      month: filters.month,
      chosen: filters.chosen ? "true" : undefined,
    },
  });
  return data?.data ?? null;
}

export async function loadCompetitors(
  projectId: string,
): Promise<CmoCompetitors | null> {
  const core = await requireCore();
  const { data } = await getCmoCompetitorsForProject({
    ...core,
    path: { projectId },
  });
  return data?.data ?? null;
}

export interface CompetitorResult {
  competitors: CmoCompetitors | null;
  error: string | null;
}

function competitorResult(
  response: { data?: { data: CmoCompetitors }; error?: unknown },
  fallback: string,
): CompetitorResult {
  return response.data
    ? { competitors: response.data.data, error: null }
    : { competitors: null, error: errorText(response.error, fallback) };
}

/** Adds a competitor to watch; a refusal (the limit, a name taken) comes back as text. */
export async function addCompetitor(
  projectId: string,
  body: ProjectCompetitorCreate,
): Promise<CompetitorResult> {
  const core = await requireCore();
  return competitorResult(
    await addCmoCompetitorForProject({ ...core, path: { projectId }, body }),
    "Could not add this competitor",
  );
}

export async function updateCompetitor(
  projectId: string,
  competitorId: string,
  body: ProjectCompetitorCreate,
): Promise<CompetitorResult> {
  const core = await requireCore();
  return competitorResult(
    await updateCmoCompetitorForProject({
      ...core,
      path: { projectId, competitorId },
      body,
    }),
    "Could not save this competitor",
  );
}

export async function removeCompetitor(
  projectId: string,
  competitorId: string,
): Promise<CompetitorResult> {
  const core = await requireCore();
  return competitorResult(
    await removeCmoCompetitorForProject({
      ...core,
      path: { projectId, competitorId },
    }),
    "Could not remove this competitor",
  );
}

/** Sends one move from This week to the strategy: Cuso patches it. */
export async function addCompetitorMoveToStrategy(
  projectId: string,
  itemId: string,
): Promise<CompetitorResult> {
  const core = await requireCore();
  return competitorResult(
    await addCmoCompetitorMoveToStrategyForProject({
      ...core,
      path: { projectId, itemId },
    }),
    "Could not add this to the strategy",
  );
}

/** Lists watched accounts and remaining slots for Trend Radar. */
export async function loadTrendWatchlist(
  projectId: string,
): Promise<TrendWatchlistResult> {
  try {
    const core = await requireCore();
    const { data, error, response } = await getCmoTrendWatchlistForProject({
      ...core,
      path: { projectId },
    });
    if (data) return { watchlist: data.data, error: null };
    return {
      watchlist: null,
      error: describeTrendApiError("watchlist", response?.status, error),
    };
  } catch {
    return {
      watchlist: null,
      error: describeTrendApiError("watchlist", undefined, null),
    };
  }
}

/** Auto-discovers relevant market and competitor accounts for Trend Radar. */
export async function discoverTrendWatchlist(
  projectId: string,
  options: TrendDiscoverOptions = {},
): Promise<TrendDiscoverResult> {
  try {
    const core = await requireCore();
    const { data, error, response } = await discoverCmoTrendWatchlistForProject(
      {
        ...core,
        path: { projectId },
        body: options.onlyIfNeverSeeded ? { onlyIfNeverSeeded: true } : {},
      },
    );
    if (data) return { result: data.data, error: null };
    return {
      result: null,
      error: describeTrendApiError("discover", response?.status, error),
    };
  } catch {
    return {
      result: null,
      error: describeTrendApiError("discover", undefined, null),
    };
  }
}

/** Adds an account to this Project's Trend Radar watchlist. */
export async function addTrendSource(
  projectId: string,
  body: ProjectTrendSourceCreate,
): Promise<TrendAddSourceResult> {
  try {
    const core = await requireCore();
    const { data, error, response } = await addCmoTrendSourceForProject({
      ...core,
      path: { projectId },
      body,
    });
    if (data) {
      return {
        source: data.data,
        error: null,
      };
    }
    return {
      source: null,
      error: describeTrendApiError("add", response?.status, error),
    };
  } catch {
    return {
      source: null,
      error: describeTrendApiError("add", undefined, null),
    };
  }
}

/** Removes an account from this Project's Trend Radar watchlist. */
export async function removeTrendSource(
  projectId: string,
  sourceId: string,
): Promise<TrendRemoveSourceResult> {
  try {
    const core = await requireCore();
    const { data, error, response } = await removeCmoTrendSourceForProject({
      ...core,
      path: { projectId, sourceId },
    });
    if (data) return { removedId: data.data.id, error: null };
    return {
      removedId: null,
      error: describeTrendApiError("remove", response?.status, error),
    };
  } catch {
    return {
      removedId: null,
      error: describeTrendApiError("remove", undefined, null),
    };
  }
}

/** Lists breakout patterns and rising format clusters for the active filters. */
export async function loadTrendBreakouts(
  projectId: string,
  filters: TrendBreakoutFilters = {},
): Promise<TrendBreakoutsResult> {
  try {
    const core = await requireCore();
    const { data, error, response } = await listCmoTrendBreakoutsForProject({
      ...core,
      path: { projectId },
      query: {
        ...(filters.platform ? { platform: filters.platform } : {}),
        ...(filters.windowDays ? { windowDays: filters.windowDays } : {}),
        ...(filters.scope && filters.scope !== "all"
          ? { scope: filters.scope }
          : {}),
        limit: 30,
        includeNichePeers: "true",
      },
    });
    if (data) return { data: data.data, error: null };
    return {
      data: null,
      error: describeTrendApiError("breakouts", response?.status, error),
    };
  } catch {
    return {
      data: null,
      error: describeTrendApiError("breakouts", undefined, null),
    };
  }
}

/** Reads full details and transcript for one breakout post. */
export async function loadTrendPost(
  projectId: string,
  postId: string,
): Promise<TrendPostDetailResult> {
  try {
    const core = await requireCore();
    const { data, error, response } = await getCmoTrendPostForProject({
      ...core,
      path: { projectId, postId },
    });
    if (data) return { post: data.data, error: null };
    return {
      post: null,
      error: describeTrendApiError("post", response?.status, error),
    };
  } catch {
    return {
      post: null,
      error: describeTrendApiError("post", undefined, null),
    };
  }
}

/** Triggers a bounded refresh across watched accounts. */
export async function refreshTrends(
  projectId: string,
): Promise<TrendRefreshResult> {
  try {
    const core = await requireCore();
    const { data, error, response } = await refreshCmoTrendsForProject({
      ...core,
      path: { projectId },
    });
    if (data) return { summary: data.data, error: null };
    return {
      summary: null,
      error: describeTrendApiError("refresh", response?.status, error),
    };
  } catch {
    return {
      summary: null,
      error: describeTrendApiError("refresh", undefined, null),
    };
  }
}

/** Creates or returns a public read-only link for this Cuso's strategy. */
export async function shareStrategy(
  projectId: string,
): Promise<{ shareUrl: string | null; error: string | null }> {
  try {
    const core = await requireCore();
    const { data, response } = await createCmoStrategyShareForProject({
      ...core,
      path: { projectId },
    });
    if (data) return { shareUrl: data.data.shareUrl, error: null };
    if (response?.status === 404) {
      return { shareUrl: null, error: "There is no strategy to share yet." };
    }
    return {
      shareUrl: null,
      error: "Could not create a share link right now. Try again.",
    };
  } catch {
    return {
      shareUrl: null,
      error: "Could not create a share link right now. Try again.",
    };
  }
}

/** Loads (or creates) the signed-in user's personal CMO share link and referral counts. */
export async function loadReferral() {
  try {
    const core = await requireCore();
    const { data } = await getCmoReferral(core);
    if (data) return { referral: data.data, error: null };
    return {
      referral: null,
      error: "Could not load your share link right now. Try again.",
    };
  } catch {
    return {
      referral: null,
      error: "Could not load your share link right now. Try again.",
    };
  }
}

/** Loads this CMO Project's newsletter settings, list, sending domain, issues, and analytics. */
export async function loadNewsletter(
  projectId: string,
): Promise<CmoNewsletterState | null> {
  try {
    const core = await requireCore();
    const { data } = await getCmoNewsletterForProject({
      ...core,
      path: { projectId },
    });
    return data?.data ?? null;
  } catch {
    return null;
  }
}

/** Saves newsletter name, sender name, and reply-to settings. */
export async function saveNewsletterSettings(
  projectId: string,
  input: PutCmoNewsletterRequest,
) {
  const core = await requireCore();
  const { data, error } = await putCmoNewsletterForProject({
    ...core,
    path: { projectId },
    body: input,
  });
  if (error || !data) {
    return {
      state: null,
      error: errorText(error, "Could not save newsletter settings."),
    };
  }
  return { state: data.data, error: null };
}

/** Adds one subscriber with an explicit consent choice. */
export async function addNewsletterSubscriber(
  projectId: string,
  input: {
    email: string;
    name?: string | null;
    consent: "ASK" | "CONFIRMED";
  },
) {
  const core = await requireCore();
  const { data, error } = await addCmoNewsletterSubscriberForProject({
    ...core,
    path: { projectId },
    body: input,
  });
  if (error || !data) {
    return {
      state: null,
      error: errorText(error, "Could not add that subscriber."),
    };
  }
  return { state: data.data, error: null };
}

/** Imports subscribers from CSV with an explicit consent choice. */
export async function importNewsletterSubscribers(
  projectId: string,
  input: { csv: string; consent: "ASK" | "CONFIRMED" },
) {
  const core = await requireCore();
  const { data, error } = await importCmoNewsletterSubscribersForProject({
    ...core,
    path: { projectId },
    body: input,
  });
  if (error || !data) {
    return {
      result: null,
      state: null,
      error: errorText(error, "Could not import subscribers."),
    };
  }
  return { result: data.data.result, state: data.data.state, error: null };
}

/** Creates a draft newsletter issue from text or a drafted calendar piece. */
export async function createNewsletterIssue(
  projectId: string,
  input: CreateCmoNewsletterIssueRequest,
) {
  const core = await requireCore();
  const { data, error } = await createCmoNewsletterIssueForProject({
    ...core,
    path: { projectId },
    body: input,
  });
  if (error || !data) {
    return {
      state: null,
      error: errorText(error, "Could not create that newsletter issue."),
    };
  }
  return { state: data.data, error: null };
}

/** Updates a draft or needs-approval newsletter issue. */
export async function updateNewsletterIssue(
  projectId: string,
  issueId: string,
  input: UpdateCmoNewsletterIssueRequest,
) {
  const core = await requireCore();
  const { data, error } = await updateCmoNewsletterIssueForProject({
    ...core,
    path: { projectId, issueId },
    body: input,
  });
  if (error || !data) {
    return {
      state: null,
      error: errorText(error, "Could not save edits to that issue."),
    };
  }
  return { state: data.data, error: null };
}

/** Approves and sends (or schedules) a newsletter issue directly from CMO. */
export async function sendNewsletterIssue(
  projectId: string,
  issueId: string,
  input: SendCmoNewsletterIssueRequest,
) {
  const core = await requireCore();
  const { data, error } = await sendCmoNewsletterIssueForProject({
    ...core,
    path: { projectId, issueId },
    body: input,
  });
  if (error || !data) {
    return {
      state: null,
      error: errorText(error, "Could not send that newsletter issue."),
    };
  }
  return { state: data.data, error: null };
}

/** Sends a test preview of one newsletter issue to the signed-in owner's email. */
export async function sendNewsletterTestEmail(
  projectId: string,
  issueId: string,
) {
  const core = await requireCore();
  const { data, error } = await sendCmoNewsletterIssueTestForProject({
    ...core,
    path: { projectId, issueId },
  });
  if (error || !data) {
    return {
      sentTo: null,
      error: errorText(error, "Could not send a test email."),
    };
  }
  return { sentTo: data.data.sentTo, error: null };
}

/** Cancels a scheduled newsletter issue back to draft. */
export async function cancelNewsletterIssue(
  projectId: string,
  issueId: string,
  revision: number,
) {
  const core = await requireCore();
  const { data, error } = await cancelCmoNewsletterIssueForProject({
    ...core,
    path: { projectId, issueId },
    body: { revision },
  });
  if (error || !data) {
    return {
      state: null,
      error: errorText(error, "Could not cancel that scheduled send."),
    };
  }
  return { state: data.data, error: null };
}

/** Sets a custom newsletter sending address on the project's domain. */
export async function setNewsletterSendingDomain(
  projectId: string,
  fromAddress: string,
) {
  const core = await requireCore();
  const { data, error } = await putCmoNewsletterSendingDomainForProject({
    ...core,
    path: { projectId },
    body: { fromAddress },
  });
  if (error || !data) {
    return {
      state: null,
      error: errorText(error, "Could not save that sending address."),
    };
  }
  return { state: data.data, error: null };
}

/** Verifies DNS records for the project's custom newsletter sending domain. */
export async function verifyNewsletterDomain(projectId: string) {
  const core = await requireCore();
  const { data, error } = await verifyCmoNewsletterSendingDomainForProject({
    ...core,
    path: { projectId },
  });
  if (error || !data) {
    return {
      state: null,
      error: errorText(error, "Could not check DNS records right now."),
    };
  }
  return { state: data.data, error: null };
}
