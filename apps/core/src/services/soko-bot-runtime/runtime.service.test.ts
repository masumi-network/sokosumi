import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { TaskStatus } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { marketingStrategyPlanSchema } from "@sokosumi/soko-bot";
import { socialProviderUnavailableMessage } from "@sokosumi/utils";
import JSZip from "jszip";
import sharp from "sharp";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { badRequest } from "@/helpers/error";
import { DisallowedMovedQuoteStatusError } from "@/helpers/social-post-quote";
import { createNetworkScope } from "@/lib/db/network-scope";
import * as exaAgent from "@/lib/exa-agent";
import { buildPdfFixture } from "@/lib/files/pdf-fixture";
import {
  decodeSearchCursor,
  encodeSearchCursor,
} from "@/lib/files/search-session";
import {
  actionInputHash,
  actionOperationKey,
} from "@/lib/soko-bot/action-receipts";
import { TOOL_RESULT_MAX_BYTES } from "@/lib/soko-bot/persisted-value";
import { fitToolResult } from "@/lib/soko-bot/tool-result-fit";
import * as composioTools from "@/services/composio-integration-tools.service";
import { websiteOnlyBrain } from "@/services/evals/eval-cmo-cases";
import cmoBrandBrains from "@/services/evals/fixtures/cmo-brand-brains.json";
import * as portfolio from "@/services/fundraising-paths.service";
import * as integrations from "@/services/soko-bot-integrations.service";
import { dispatchFilesTools } from "./dispatch-files";
import { TIKTOK_OWNER_POSTS } from "./tiktok-owner-post";

const {
  botFindFirstMock,
  botFindUniqueMock,
  brandBrainFindUniqueMock,
  marketingStrategyFindFirstMock,
  projectFindManyMock,
  chatRoomFindFirstMock,
  chatRoomDeleteManyMock,
  chatRoomUserMemberFindFirstMock,
  chatRoomUserMemberFindManyMock,
  workspaceFindUniqueMock,
  runtimeEventFindFirstMock,
  uploadGrantMock,
  speakMock,
  chatRoomFindManyMock,
  chatMessageFindManyMock,
  botUpdateManyMock,
  contextSnapshotFindFirstMock,
  createAgentClientMock,
  createAgentJobForUserMock,
  decisionFindFirstMock,
  decisionUpdateManyMock,
  decisionUpdateMock,
  delegationCreateMock,
  delegationFindUniqueMock,
  delegationUpdateMock,
  delegationUpdateManyMock,
  getEnvMock,
  jobEventFindFirstMock,
  jobInputCreateMock,
  jobInputFindManyMock,
  jobInputFindUniqueMock,
  hireAttachExecuteRawMock,
  provideJobInputMock,
  requireTaskAssignableCoworkerMock,
  agentFindFirstMock,
  taskFindFirstMock,
  taskFindManyMock,
  taskCountMock,
  taskGroupByMock,
  files,
  images,
  marketplace,
  jobFindFirstMock,
  toolCallCreateMock,
  toolCallFindUniqueMock,
  toolCallUpdateManyMock,
  toolCallFindManyMock,
  toolCallUpdateMock,
  transactionTaskFindFirstMock,
  transactionTaskCountMock,
  transactionJobCountMock,
  coworkerFindManyMock,
  userFindManyMock,
  evalLaneFindUniqueMock,
  sokoBotFindManyMock,
  integrationListMock,
  mcpServerListMock,
  transactionBotFindUniqueOrThrowMock,
  transactionBotFindUniqueMock,
  transactionBotUpdateMock,
  transactionMemoryRevisionCreateMock,
  transactionMemoryRevisionFindUniqueMock,
  transactionSnapshotFindUniqueMock,
  transactionToolCallFindManyMock,
  memoryRevisionFindFirstMock,
  transactionProjectFindFirstMock,
  transactionDecisionCreateMock,
  transactionDecisionFindFirstMock,
  transactionTaskCreateMock,
  transactionToolCallUpdateMock,
  transactionToolCallCountMock,
  transactionToolCallCreateMock,
  transactionToolCallFindUniqueMock,
  transactionTurnLockMock,
  transactionBotFindFirstMock,
  transactionBotUpdateManyMock,
  transactionDelegationUpdateManyMock,
  transactionTurnFindFirstMock,
  transactionTurnUpdateManyMock,
  transactionTaskUpdateMock,
  transactionTaskEventFindManyMock,
  transactionTaskEventCreateMock,
  transactionTaskWatchUpsertMock,
  transactionWorkspaceFindFirstMock,
  transactionMock,
  chatRoomById,
  turnFindUniqueMock,
  scheduleFindFirstMock,
  scheduleRunOriginMock,
  transactionChatMessageCreateMock,
  transactionChatMessageFindFirstMock,
  transactionChatMentionCreateManyMock,
  transactionChatRoomUpdateMock,
  chatCoworkerMemberFindManyMock,
  chatSokoBotMemberFindManyMock,
  chatMessageCountMock,
  chatMessageFindFirstMock,
  memberFindManyMock,
  memberFindFirstMock,
  toolCallCountMock,
  createOrGetDirectRoomMock,
  mentionFindManyMock,
  dispatchChatRoomMentionMock,
  serializableTransactionMock,
  turnUpdateManyMock,
  turnUpdateMock,
  jevToolMock,
  workspaceFindFirstMock,
  availabilityMock,
  applyGuardedTaskStatusUpdateMock,
  emitChatDirectMessageNotificationsMock,
  notifyTaskStatusEventMock,
  publishTaskEventDataMock,
  publishChatRoomMessageRealtimeByIdMock,
  seoReadMock,
  socialPostFindManyMock,
  runtimeEventCreateMock,
} = vi.hoisted(() => ({
  botFindFirstMock: vi.fn(),
  botFindUniqueMock: vi.fn(),
  brandBrainFindUniqueMock: vi.fn(),
  marketingStrategyFindFirstMock: vi.fn(),
  chatRoomFindFirstMock: vi.fn(),
  chatRoomDeleteManyMock: vi.fn(),
  chatRoomUserMemberFindFirstMock: vi.fn(),
  chatRoomUserMemberFindManyMock: vi.fn(),
  workspaceFindUniqueMock: vi.fn(),
  projectFindManyMock: vi.fn(),
  runtimeEventFindFirstMock: vi.fn(),
  socialPostFindManyMock: vi.fn(),
  uploadGrantMock: vi.fn(),
  speakMock: vi.fn(),
  chatRoomFindManyMock: vi.fn(),
  chatMessageFindManyMock: vi.fn(),
  botUpdateManyMock: vi.fn(),
  contextSnapshotFindFirstMock: vi.fn(),
  createAgentClientMock: vi.fn(),
  createAgentJobForUserMock: vi.fn(),
  decisionFindFirstMock: vi.fn(),
  decisionUpdateManyMock: vi.fn(),
  decisionUpdateMock: vi.fn(),
  delegationCreateMock: vi.fn(),
  delegationFindUniqueMock: vi.fn(),
  delegationUpdateMock: vi.fn(),
  delegationUpdateManyMock: vi.fn(),
  getEnvMock: vi.fn(),
  jobEventFindFirstMock: vi.fn(),
  jobInputCreateMock: vi.fn(),
  jobInputFindManyMock: vi.fn(),
  jobInputFindUniqueMock: vi.fn(),
  hireAttachExecuteRawMock: vi.fn(),
  provideJobInputMock: vi.fn(),
  requireTaskAssignableCoworkerMock: vi.fn(),
  agentFindFirstMock: vi.fn(),
  taskFindFirstMock: vi.fn(),
  taskFindManyMock: vi.fn(),
  taskCountMock: vi.fn(),
  taskGroupByMock: vi.fn(),
  marketplace: { list: vi.fn(), rate: vi.fn() },
  images: {
    access: vi.fn(),
    create: vi.fn(),
    createVideo: vi.fn(),
    createCommercialVideo: vi.fn(),
    createShortVideo: vi.fn(),
    createTalkingVideo: vi.fn(),
    getJob: vi.fn(),
    reconcile: vi.fn(),
    credits: vi.fn(),
    readBytes: vi.fn(),
    assetFindFirst: vi.fn(),
    assetFindMany: vi.fn().mockResolvedValue([]),
    jobFindUnique: vi.fn(),
    referenceFindUnique: vi.fn(),
    toolCallFindFirst: vi.fn(),
    libraryAvailable: vi.fn(() => false),
    findCuso: vi.fn(),
    startCmoProduction: vi.fn(),
    finishChatPicture: vi.fn(),
  },
  files: {
    taskFileUpsert: vi.fn(),
    taskFileFindFirst: vi.fn(),
    blobFindFirst: vi.fn(),
    resourceFindUnique: vi.fn(),
    resourceFindFirst: vi.fn(),
    del: vi.fn(),
    tombstone: vi.fn(),
    list: vi.fn(),
    put: vi.fn(),
    head: vi.fn(),
    copy: vi.fn(),
    search: vi.fn(),
    loadLive: vi.fn(),
    adopt: vi.fn(),
    reserve: vi.fn(),
    activate: vi.fn(),
    nudge: vi.fn(),
    chunks: vi.fn(),
    download: vi.fn(),
    BlobNotFoundError: class BlobNotFoundError extends Error {},
    rooms: vi.fn(async () => []),
  },
  jobFindFirstMock: vi.fn(),
  toolCallCreateMock: vi.fn(),
  toolCallFindUniqueMock: vi.fn(),
  toolCallUpdateManyMock: vi.fn(),
  toolCallFindManyMock: vi.fn(),
  toolCallUpdateMock: vi.fn(),
  transactionTaskFindFirstMock: vi.fn(),
  transactionTaskCountMock: vi.fn(),
  transactionJobCountMock: vi.fn(),
  coworkerFindManyMock: vi.fn(),
  userFindManyMock: vi.fn(),
  evalLaneFindUniqueMock: vi.fn(),
  sokoBotFindManyMock: vi.fn(),
  integrationListMock: vi.fn(),
  mcpServerListMock: vi.fn(async () => [] as unknown[]),
  transactionBotFindUniqueOrThrowMock: vi.fn(),
  transactionBotFindUniqueMock: vi.fn(),
  transactionBotUpdateMock: vi.fn(),
  transactionMemoryRevisionCreateMock: vi.fn(),
  transactionMemoryRevisionFindUniqueMock: vi.fn(),
  transactionSnapshotFindUniqueMock: vi.fn(),
  transactionToolCallFindManyMock: vi.fn(),
  memoryRevisionFindFirstMock: vi.fn(),
  transactionProjectFindFirstMock: vi.fn(),
  transactionDecisionCreateMock: vi.fn(),
  transactionDecisionFindFirstMock: vi.fn(),
  transactionTaskCreateMock: vi.fn(),
  transactionToolCallUpdateMock: vi.fn(),
  transactionToolCallCountMock: vi.fn(),
  transactionToolCallCreateMock: vi.fn(),
  transactionToolCallFindUniqueMock: vi.fn(),
  transactionTurnLockMock: vi.fn(),
  transactionBotFindFirstMock: vi.fn(),
  transactionBotUpdateManyMock: vi.fn(),
  transactionDelegationUpdateManyMock: vi.fn(),
  transactionTurnFindFirstMock: vi.fn(),
  transactionTurnUpdateManyMock: vi.fn(),
  transactionTaskUpdateMock: vi.fn(),
  transactionTaskEventFindManyMock: vi.fn(),
  transactionTaskEventCreateMock: vi.fn(),
  transactionTaskWatchUpsertMock: vi.fn(),
  transactionWorkspaceFindFirstMock: vi.fn(),
  transactionMock: vi.fn(),
  chatRoomById: vi.fn(),
  turnFindUniqueMock: vi.fn(),
  scheduleFindFirstMock: vi.fn(),
  scheduleRunOriginMock: vi.fn(),
  transactionChatMessageCreateMock: vi.fn(),
  transactionChatMessageFindFirstMock: vi.fn(),
  transactionChatMentionCreateManyMock: vi.fn(),
  transactionChatRoomUpdateMock: vi.fn(),
  chatCoworkerMemberFindManyMock: vi.fn(),
  chatSokoBotMemberFindManyMock: vi.fn(),
  chatMessageCountMock: vi.fn(),
  chatMessageFindFirstMock: vi.fn(),
  memberFindManyMock: vi.fn(),
  memberFindFirstMock: vi.fn(),
  toolCallCountMock: vi.fn(),
  createOrGetDirectRoomMock: vi.fn(),
  mentionFindManyMock: vi.fn(),
  dispatchChatRoomMentionMock: vi.fn(),
  serializableTransactionMock: vi.fn(),
  turnUpdateManyMock: vi.fn(),
  turnUpdateMock: vi.fn(),
  jevToolMock: vi.fn(),
  workspaceFindFirstMock: vi.fn(),
  availabilityMock: vi.fn(),
  applyGuardedTaskStatusUpdateMock: vi.fn(),
  emitChatDirectMessageNotificationsMock: vi.fn(),
  notifyTaskStatusEventMock: vi.fn(),
  publishTaskEventDataMock: vi.fn(),
  publishChatRoomMessageRealtimeByIdMock: vi.fn(),
  seoReadMock: vi.fn(),
  runtimeEventCreateMock: vi.fn(),
}));

// These Task charge fixtures model the shared layout's Prisma result.
vi.mock("@/lib/db/network-scope", async (load) => ({
  ...(await load<typeof import("@/lib/db/network-scope")>()),
  networkUsesSharedSchema: () => true,
}));

vi.mock("@/config/env", () => ({ getEnv: getEnvMock }));
// The repeats check embeds titles through the AI Gateway: a vector per text
// keeps it offline, the same text the same vector.
vi.mock("@/lib/embeddings", () => ({
  EMBEDDING_MODEL: "test-embedding",
  embedTexts: async (values: readonly string[]) => ({
    embeddings: values.map((value) => {
      const vector = Array.from({ length: 256 }, () => 0);
      let hash = 0;
      for (const char of value) hash = (hash * 31 + char.charCodeAt(0)) % 256;
      vector[hash] = 1;
      return vector;
    }),
    costUsd: 0,
  }),
}));
vi.mock("@/lib/soko-bot/seo-tools", () => ({ runSeoTool: seoReadMock }));
vi.mock("@/lib/soko-bot/voiceover", () => ({
  speakVoiceover: speakMock,
  VoiceoverRefusedError: class VoiceoverRefusedError extends Error {},
}));
vi.mock("@/lib/blob-upload-grant", () => ({
  createBlobUploadGrant: uploadGrantMock,
}));
vi.mock("@/services/soko-bot-availability.service", () => ({
  getSokoBotAvailability: availabilityMock,
}));
vi.mock("@/helpers/data-table", () => ({
  resolveTableActor: vi.fn(),
  createDataTable: vi.fn(),
  listDataTables: vi.fn(),
  requireDataTable: vi.fn(),
  queryTableRows: vi.fn(),
  batchTableRows: vi.fn(),
  mutateDataTable: vi.fn(),
}));

const social = vi.hoisted(() => ({
  updateProblems: vi.fn(
    async (_input?: {
      onWarning?: (warning: string) => void;
    }): Promise<string[]> => [],
  ),
  ownMessage: vi.fn(
    async (_post: {
      postId: string;
      workspaceId: string;
      text: string;
    }): Promise<{
      problem: string | null;
      costUsd: number;
      waitsForBatch?: true;
    }> => ({
      problem: null,
      costUsd: 0,
    }),
  ),
  linkedInOpening: vi.fn(
    async (_post: {
      postId: string;
      workspaceId: string;
      text: string;
      skipHookRule?: boolean;
    }): Promise<{
      problem: string | null;
      costUsd: number;
      waitsForBatch?: true;
    }> => ({
      problem: null,
      costUsd: 0,
    }),
  ),
  variedMonth: vi.fn(() => false),
  stamp: vi.fn(
    async (_post: {
      postId: string;
      workspaceId: string;
    }): Promise<string | null> => null,
  ),
  listAccounts: vi.fn(),
  project: vi.fn(),
  listStatistics: vi.fn(),
  listAccountStatistics: vi.fn(),
  refreshAccountStatistics: vi.fn(),
  refreshStatistics: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  schedule: vi.fn(),
  cancel: vi.fn(),
  publish: vi.fn(),
  xTiers: vi.fn(),
  seat: vi.fn(),
  owner: vi.fn(),
  postingInstructions: vi.fn(),
}));
/** What moveTask reads and writes beyond the shared transaction mock. */
const subtaskMove = vi.hoisted(() => ({
  executeRaw: vi.fn(),
  taskFindUnique: vi.fn(),
  taskFindMany: vi.fn(),
  deliverCalendarInvalidations: vi.fn(),
}));
/** An event wake's inbox and the action claims its turn takes. */
const eventClaims = vi.hoisted(() => ({
  inbox: vi.fn(),
  findUnique: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
}));
vi.mock("@/helpers/calendar-invalidation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  deliverCalendarInvalidationsNow: subtaskMove.deliverCalendarInvalidations,
}));
const ads = vi.hoisted(() => ({
  accounts: vi.fn(),
  campaigns: vi.fn(),
  locations: vi.fn(),
  languages: vi.fn(),
  create: vi.fn(),
  details: vi.fn(),
  update: vi.fn(),
  edit: vi.fn(),
  delete: vi.fn(),
  marketProfile: vi.fn(),
  marketKeywords: vi.fn(),
}));
vi.mock("@/services/project-ad-market.service", () => ({
  getProjectAdMarketProfile: ads.marketProfile,
  listProjectAdMarketKeywords: ads.marketKeywords,
}));
vi.mock("@/services/project-ad-accounts.service", () => ({
  createProjectAdCampaign: ads.create,
  getProjectAdCampaignDetails: ads.details,
  updateProjectAdCampaign: ads.update,
  editProjectAdCampaign: ads.edit,
  deleteProjectAdCampaign: ads.delete,
  listProjectAdAccounts: ads.accounts,
  listProjectAdCampaigns: ads.campaigns,
  searchProjectAdLocations: ads.locations,
  listProjectAdLanguages: ads.languages,
}));
vi.mock("@/services/project-social-connections.service", () => ({
  listProjectSocialConnections: social.listAccounts,
  requireScopedProject: social.project,
}));
vi.mock("@/services/social-post-statistics.service", () => ({
  listSocialPostStatistics: social.listStatistics,
  refreshSocialPostStatistics: social.refreshStatistics,
}));
vi.mock("@/services/social-account-statistics.service", () => ({
  listSocialAccountStatistics: social.listAccountStatistics,
  refreshSocialAccountStatistics: social.refreshAccountStatistics,
}));
vi.mock("@/services/social-posts.service", () => ({
  prepareSocialPostMutationMedia: vi.fn(async (input) => input),
  listSocialPosts: social.list,
  getSocialPost: social.get,
  createSocialPost: social.create,
  updateSocialPost: social.update,
  scheduleSocialPost: social.schedule,
  cancelSocialPost: social.cancel,
  botSocialPostUpdateProblems: social.updateProblems,
  ownMessageProblem: social.ownMessage,
  linkedInOpeningProblem: social.linkedInOpening,
  monthSiblingsStamp: social.stamp,
  MonthPostsChangedError: class extends Error {
    constructor() {
      super("Another post of this month changed while this edit was checked.");
    }
  },
  OverdueScheduledPostResetError: class extends Error {
    constructor() {
      super("Scheduled post is already due or awaiting retry.");
    }
  },
  withSocialPostBatch: (_unsaved: ReadonlySet<string>, run: () => unknown) =>
    run(),
}));
vi.mock("@/services/social-post-publisher.service", () => ({
  publishSocialPostNow: social.publish,
}));
vi.mock("@/services/x-subscription-tier.service", () => ({
  resolveProjectXSubscriptionTypes: social.xTiers,
}));
vi.mock("@/helpers/organization-assigned-seat", () => ({
  requireAssignedOrganizationSeat: social.seat,
}));

vi.mock("@vercel/blob", () => ({
  copy: files.copy,
  del: files.del,
  head: files.head,
  list: files.list,
  put: files.put,
  BlobNotFoundError: files.BlobNotFoundError,
}));
vi.mock("@/lib/agent-catalog/bot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agent-catalog/bot")>()),
  searchForBot: marketplace.list,
}));
vi.mock("@/lib/agent-catalog/bot-x402", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agent-catalog/bot-x402")>()),
  searchX402ForBot: async () => [],
  x402EnabledFor: async () => false,
}));
vi.mock("@/lib/soko-bot/agent-search", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/soko-bot/agent-search")>()),
  rateAgentFit: marketplace.rate,
}));
vi.mock("@/lib/image-studio/catalog", () => ({
  imageModel: () => ({ id: "gemini-flash", outputFormats: ["png", "jpeg"] }),
  resolveImageSettings: (_id: string, settings: unknown) => settings,
}));
vi.mock("@/lib/image-studio/fal-catalog-refresh", () => ({
  ensureImageCatalogFresh: vi.fn(),
}));
vi.mock("@/lib/image-studio/image-model", () => ({
  creditsPerImage: images.credits,
  IMAGE_ASPECT_RATIOS: ["1:1", "16:9"],
}));
vi.mock("@/lib/image-studio/access", () => ({
  requireProjectAccess: images.access,
  requireWorkspaceAccess: vi.fn(async () => ({})),
}));
vi.mock("@/services/image-studio-assets.service", () => ({
  getJob: images.getJob,
  readAssetBytes: images.readBytes,
}));
vi.mock("@/services/reference-library.service", () => ({
  referenceLibraryAvailable: images.libraryAvailable,
  readStyleTraits: async () => null,
}));
vi.mock("@/services/cmo-picture-style.service", () => ({
  cmoPictureStyle: async () => ({ text: "Flat brand look.", costUsd: 0 }),
  referenceComposition: async () => ({
    text: "Headline band on top.",
    costUsd: 0,
  }),
}));
vi.mock("@/services/cmo-presenter.service", () => ({
  talkingVideoPresenter: async ({ presenter }: { presenter: string }) => ({
    kind: "stock",
    id: presenter,
  }),
}));
vi.mock("@/services/soko-bot-billing.service", () => ({
  recordSokoBotCheckUsage: vi.fn(),
}));
vi.mock("@/services/cmo-media-maker.service", () => ({
  cmoMakesVariedMonth: () => social.variedMonth(),
  cmoWritesSceneVisuals: () => false,
  MAX_STYLE_BRAND_PICTURES: 2,
  REFERENCE_STYLE_MODELS: [
    "gpt-image-2-6",
    "nano-banana-2-1",
    "seedream-5-pro",
  ],
  cmoLayoutPrompt: (input: {
    piece: { visual: string; headline?: string };
    brandPictures?: number;
  }) =>
    `layout: ${input.piece.visual} / ${input.piece.headline ?? "no words"}${input.brandPictures ? ` / ${input.brandPictures} brand` : ""}`,
  withStyleRetryFeedback: (prompt: string, problems?: string | null) =>
    problems
      ? `${prompt.split(" Previous attempt failed QA for: ")[0]} Previous attempt failed QA for: ${problems}. Fix those issues while keeping every rule above.`
      : prompt,
  cmoRetryFeedback: (reasons: readonly (string | null | undefined)[]) => {
    const parts = [
      ...new Set(
        reasons
          .flatMap((reason) => (reason ?? "").split(/\s*;\s*/))
          .map((part) => part.replace(/\s+/g, " ").trim())
          .filter(
            (part) => part.length > 0 && part.toLowerCase() !== "did not pass",
          ),
      ),
    ];
    return parts.length > 0 ? parts.join("; ").slice(0, 240) : null;
  },
  loadStyleBrand: async () => ({
    colours: [],
    logo: null,
    darkLogo: null,
    logoFileId: null,
    darkSurface: false,
  }),
  finishCmoChatPicture: images.finishChatPicture,
}));
vi.mock("@/services/cmo-cuso.service", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/services/cmo-cuso.service")>();
  return {
    ...original,
    // The real lookup unless a test names the Cuso it wants.
    findCusoForBot: (sokoBotId: string) =>
      images.findCuso.getMockImplementation()
        ? images.findCuso(sokoBotId)
        : original.findCusoForBot(sokoBotId),
    startCmoProduction: (
      sokoBotId: string,
      options?: {
        onlyIfPending?: boolean;
        onlyForEntryIds?: readonly string[];
      },
    ) =>
      images.startCmoProduction.getMockImplementation()
        ? images.startCmoProduction(sokoBotId, options)
        : original.startCmoProduction(sokoBotId, options),
  };
});
vi.mock("@/services/image-studio-jobs.service", () => ({
  CMO_MONTH_JOB_KEY_PREFIX: "cmo-media",
  CREATIVE_HARNESS_MODEL: "studio-creative-harness",
  CREATIVE_HARNESS_LAMBDA_BUDGET_MS: 240_000,
  CREATIVE_HARNESS_SYNC_LAMBDA_BUDGET_MS: 680_000,
  creativeHarnessQuoteCredits: () => 25,
  createCreativeHarnessJob: images.create,
  createImageJob: images.create,
  createVideoJob: images.createVideo,
  createCommercialVideoJob: images.createCommercialVideo,
  createShortVideoJob: images.createShortVideo,
  createTalkingVideoJob: images.createTalkingVideo,
  reconcileProjectJobs: images.reconcile,
  talkingVideoShowsSite: async () => false,
  DEFAULT_SETTINGS: {
    aspectRatio: "1:1",
    resolution: "1K",
    outputFormat: "png",
    seed: null,
  },
}));
const research = vi.hoisted(() => ({
  findPeople: vi.fn(),
  enrich: vi.fn(),
  contactName: vi.fn(),
}));
vi.mock("@/services/contact-suggestions.service", () => ({
  findPeopleForList: research.findPeople,
  enrichContactFromWeb: research.enrich,
}));
vi.mock("@/services/file-search.service", () => ({
  searchFiles: files.search,
  loadLiveResources: files.loadLive,
}));
vi.mock("@/services/file-backfill.service", () => ({
  adoptDriveStoreIfPending: files.adopt,
}));
vi.mock("@/services/file-catalog.service", () => ({
  reserveDriveUploadResource: files.reserve,
  activateDriveUploadResource: files.activate,
  tombstoneDriveUploadResource: files.tombstone,
}));
vi.mock("@/lib/files/in-process-indexer", () => ({
  nudgeFileIndexing: files.nudge,
}));
vi.mock("@/services/file-index.service", () => ({
  downloadBlob: files.download,
}));
const { taskChargeEventsMock } = vi.hoisted(() => ({
  taskChargeEventsMock: vi.fn(),
}));

// PostgreSQL's clock is the test clock here.
vi.mock("@/lib/db/database-now", () => ({
  databaseNow: async () => new Date(),
}));
vi.mock("@/lib/db/prisma", () => ({
  networkPrisma: () => ({
    agent: { findFirst: agentFindFirstMock },
    blob: { findFirst: files.blobFindFirst },
    job: { findFirst: jobFindFirstMock },
  }),
  default: {
    // The search for text only a full audit's hidden line holds finds none.
    $queryRaw: () => Promise.resolve([]),
    // No account to choose between: the destination rule has nothing to ask
    // (its own cases are in social-destination.test.ts).
    projectSocialConnection: {
      findFirst: async () => null,
      findMany: async () => [],
    },
    sokoBotMemoryRevision: { findFirst: memoryRevisionFindFirstMock },
    taskEvent: { findMany: taskChargeEventsMock },
    fileChunk: { findMany: files.chunks },
    evalLane: { findUnique: evalLaneFindUniqueMock },
    fileResource: {
      findUnique: files.resourceFindUnique,
      findFirst: files.resourceFindFirst,
    },
    taskFile: {
      upsert: files.taskFileUpsert,
      findFirst: files.taskFileFindFirst,
    },
    dataRoom: { findMany: files.rooms },
    contact: { findUniqueOrThrow: research.contactName },
    projectImageAsset: {
      findFirst: images.assetFindFirst,
      findMany: images.assetFindMany,
    },
    project: {
      findFirst: social.postingInstructions,
      findMany: projectFindManyMock,
      findUnique: async () => null,
    },
    $transaction: transactionMock,
    $executeRaw: hireAttachExecuteRawMock,
    user: { findUnique: social.owner, findMany: userFindManyMock },
    marketingStrategy: { findFirst: marketingStrategyFindFirstMock },
    brandBrain: { findUnique: brandBrainFindUniqueMock },
    sokoBot: {
      findFirst: botFindFirstMock,
      findUnique: botFindUniqueMock,
      findMany: sokoBotFindManyMock,
      updateMany: botUpdateManyMock,
    },
    chatRoom: {
      findUnique: chatRoomById,
      findFirst: chatRoomFindFirstMock,
      findMany: chatRoomFindManyMock,
      deleteMany: chatRoomDeleteManyMock,
    },
    chatRoomUserMember: {
      findFirst: chatRoomUserMemberFindFirstMock,
      findMany: chatRoomUserMemberFindManyMock,
    },
    chatRoomMessage: {
      findMany: chatMessageFindManyMock,
      count: chatMessageCountMock,
      findFirst: chatMessageFindFirstMock,
    },
    chatRoomCoworkerMember: { findMany: chatCoworkerMemberFindManyMock },
    chatRoomSokoBotMember: {
      findMany: chatSokoBotMemberFindManyMock,
    },
    sokoBotContextSnapshot: { findFirst: contextSnapshotFindFirstMock },
    sokoBotEventInbox: { findMany: eventClaims.inbox },
    sokoBotDelegation: {
      create: delegationCreateMock,
      findUnique: delegationFindUniqueMock,
      // No follow-up waits on the work these tests read.
      findFirst: async () => null,
      update: delegationUpdateMock,
      updateMany: delegationUpdateManyMock,
    },
    sokoBotPendingDecision: {
      findFirst: async (...args: unknown[]) => {
        const row = await decisionFindFirstMock(...args);
        return (
          row && {
            ...row,
            turn: { network: "mainnet", preprodGeneration: null, ...row.turn },
          }
        );
      },
      update: decisionUpdateMock,
      updateMany: decisionUpdateManyMock,
      findUniqueOrThrow: vi.fn(async () => ({ status: "REJECTED" })),
    },
    sokoBotSchedule: {
      findFirst: scheduleFindFirstMock,
      findMany: async () => [],
    },
    sokoBotScheduleRun: { findFirst: scheduleRunOriginMock },
    sokoBotTurn: {
      findUnique: async (...args: unknown[]) => {
        const row = await turnFindUniqueMock(...args);
        return row && { network: "mainnet", preprodGeneration: null, ...row };
      },
      update: turnUpdateMock,
      updateMany: turnUpdateManyMock,
    },
    sokoBotRuntimeEvent: { findFirst: runtimeEventFindFirstMock },
    projectImageJob: { findUnique: images.jobFindUnique },
    referenceImage: { findUnique: images.referenceFindUnique },
    sokoBotToolCall: {
      count: toolCallCountMock,
      create: toolCallCreateMock,
      upsert: toolCallCreateMock,
      findFirst: images.toolCallFindFirst,
      findUnique: toolCallFindUniqueMock,
      update: toolCallUpdateMock,
      updateMany: toolCallUpdateManyMock,
      findMany: toolCallFindManyMock,
    },
    coworker: { findMany: coworkerFindManyMock },
    task: {
      findFirst: taskFindFirstMock,
      findMany: taskFindManyMock,
      count: taskCountMock,
      groupBy: taskGroupByMock,
    },
    job: { findFirst: jobFindFirstMock },
    jobEvent: { findFirst: jobEventFindFirstMock },
    jobInput: {
      create: jobInputCreateMock,
      findMany: jobInputFindManyMock,
      findUnique: jobInputFindUniqueMock,
    },
    workspace: {
      findFirst: workspaceFindFirstMock,
      findUnique: workspaceFindUniqueMock,
      findUniqueOrThrow: workspaceFindUniqueMock,
    },
    member: { findFirst: memberFindFirstMock, findMany: memberFindManyMock },
    socialPost: { findMany: socialPostFindManyMock },
    socialPostThreadPart: { findMany: async () => [] },
    marketingStrategyFile: { findMany: async () => [] },
  },
}));
vi.mock("@/lib/soko-bot/jev-tool", () => ({
  evaluateWithJevForBot: jevToolMock,
}));
vi.mock("@/services/soko-bot-integration-list.service", () => ({
  listSokoBotIntegrationsForBot: integrationListMock,
}));
vi.mock("@/services/soko-bot-mcp.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/soko-bot-mcp.service")>()),
  listMcpServersForBot: mcpServerListMock,
}));
vi.mock("@/lib/db/transaction", () => ({
  serializableTransaction: serializableTransactionMock,
}));

beforeEach(() => {
  serializableTransactionMock.mockImplementation(async (operation) =>
    operation({
      projectSeoAnalysis: { findUnique: async () => null },
      $queryRaw: transactionTurnLockMock,
      $executeRaw: subtaskMove.executeRaw,
      sokoBotEventInbox: { findMany: eventClaims.inbox },
      sokoBotTaskActionClaim: {
        findUnique: eventClaims.findUnique,
        create: eventClaims.create,
        update: eventClaims.update,
      },
      sokoBot: {
        findFirst: transactionBotFindFirstMock,
        findUnique: transactionBotFindUniqueMock,
        findUniqueOrThrow: transactionBotFindUniqueOrThrowMock,
        update: transactionBotUpdateMock,
        updateMany: transactionBotUpdateManyMock,
      },
      sokoBotMemoryRevision: {
        create: transactionMemoryRevisionCreateMock,
        findUnique: transactionMemoryRevisionFindUniqueMock,
      },
      sokoBotContextSnapshot: {
        findUnique: transactionSnapshotFindUniqueMock,
      },
      sokoBotRuntimeEvent: {
        findFirst: runtimeEventFindFirstMock,
        findMany: vi.fn().mockResolvedValue([]),
      },
      sokoBotDelegation: {
        findUnique: delegationFindUniqueMock,
        create: delegationCreateMock,
        update: delegationUpdateMock,
        updateMany: transactionDelegationUpdateManyMock,
      },
      sokoBotPendingDecision: {
        create: transactionDecisionCreateMock,
        findFirst: transactionDecisionFindFirstMock,
      },
      sokoBotEffectOutbox: { upsert: vi.fn().mockResolvedValue({}) },
      sokoBotToolCall: {
        count: transactionToolCallCountMock,
        create: transactionToolCallCreateMock,
        findUnique: transactionToolCallFindUniqueMock,
        findMany: transactionToolCallFindManyMock,
        update: transactionToolCallUpdateMock,
        updateMany: toolCallUpdateManyMock,
        upsert: vi.fn().mockResolvedValue({}),
      },
      project: { findFirst: transactionProjectFindFirstMock },
      coworker: { findFirst: vi.fn().mockResolvedValue(null) },
      workspace: { findFirst: transactionWorkspaceFindFirstMock },
      sokoBotTurn: {
        findUnique: turnFindUniqueMock,
        findFirst: transactionTurnFindFirstMock,
        updateMany: transactionTurnUpdateManyMock,
      },
      task: {
        count: transactionTaskCountMock,
        create: transactionTaskCreateMock,
        findFirst: transactionTaskFindFirstMock,
        findUnique: subtaskMove.taskFindUnique,
        findMany: subtaskMove.taskFindMany,
        update: transactionTaskUpdateMock,
      },
      job: { count: transactionJobCountMock },
      taskEvent: {
        findMany: transactionTaskEventFindManyMock,
        create: transactionTaskEventCreateMock,
      },
      sokoBotTaskWatch: { upsert: transactionTaskWatchUpsertMock },
      chatRoomMessage: { create: transactionChatMessageCreateMock },
      chatRoomMention: {
        createMany: transactionChatMentionCreateManyMock,
        findMany: mentionFindManyMock,
      },
      chatRoom: { update: transactionChatRoomUpdateMock },
    }),
  );
});
vi.mock("@vercel/functions", () => ({
  waitUntil: vi.fn((promise: Promise<unknown>) => {
    void promise;
  }),
}));
vi.mock("@/services/chat-room-coworker-dispatch.service", () => ({
  dispatchChatRoomMention: dispatchChatRoomMentionMock,
}));
vi.mock("@/routes/v1/chats/rooms/helpers", async (importOriginal) => ({
  // Only room creation is stubbed; post_chat still needs the real mention
  // resolver, and stubbing that would have hidden what it actually matches.
  ...(await importOriginal<object>()),
  createOrGetDirectRoom: createOrGetDirectRoomMock,
  validateChatCoworkerIds: validateChatCoworkerIdsMock,
}));
const { createOrGetCoworkerQuestionRoomMock, validateChatCoworkerIdsMock } =
  vi.hoisted(() => ({
    createOrGetCoworkerQuestionRoomMock: vi.fn(),
    validateChatCoworkerIdsMock: vi.fn(),
  }));
vi.mock("@/lib/soko-bot/coworker-question-room", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createOrGetCoworkerQuestionRoom: createOrGetCoworkerQuestionRoomMock,
}));
const { unreadCountsMock } = vi.hoisted(() => ({
  unreadCountsMock: vi.fn(),
}));
const {
  scheduleCmoBrandMediaMock,
  syncTrackedCompetitorsFromBrandBrainMock,
  trySeedProjectTrendWatchlistMock,
} = vi.hoisted(() => ({
  scheduleCmoBrandMediaMock: vi.fn(),
  syncTrackedCompetitorsFromBrandBrainMock: vi.fn(),
  trySeedProjectTrendWatchlistMock: vi.fn(),
}));
vi.mock("@/services/cmo-brand-media.service", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleCmoBrandMedia: scheduleCmoBrandMediaMock,
}));
vi.mock("@/services/cmo-competitors.service", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  syncTrackedCompetitorsFromBrandBrain:
    syncTrackedCompetitorsFromBrandBrainMock,
}));
vi.mock("@/services/trend-watchlist.service", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  trySeedProjectTrendWatchlist: trySeedProjectTrendWatchlistMock,
}));
vi.mock("@/routes/v1/chats/rooms/room-unread", () => ({
  getChatRoomUnreadCounts: unreadCountsMock,
}));
vi.mock("@/helpers/access-control", () => ({
  requireJobRead: async () => undefined,
  requireTaskReadForWorkspace: taskFindFirstMock,
  requireTaskAssignableCoworker: requireTaskAssignableCoworkerMock,
  buildTaskWriteAccessWhere: (userId: string) => ({
    OR: [{ ownerId: userId }, { visibility: "PUBLIC" }],
  }),
  requireTaskWriteAccess: async (
    _userContext: unknown,
    id: string,
    tx: {
      task: { findFirst: (args: unknown) => Promise<{ id: string } | null> };
    },
  ) => {
    const task = await tx.task.findFirst({ where: { id, archivedAt: null } });
    if (!task) throw new Error("Task not found");
    return task;
  },
}));
vi.mock("@/helpers/vendor-grants", () => ({
  isGrantDeniedOrRevoked: vi.fn(() => false),
  parseGrantResumeStatus: vi.fn((status) => status),
  requestWorkspaceGrant: vi.fn(),
  requireTaskNotParked: vi.fn(),
  throwGrantAccessError: vi.fn(),
}));
vi.mock("@/helpers/job", () => ({
  createAgentJobForUser: createAgentJobForUserMock,
}));
vi.mock("@/helpers/agent", () => ({
  toMasumiAgent: vi.fn(),
  getAgentApiBaseUrl: (agent: {
    apiBaseUrl: string | null;
    metadataOverride?: { apiBaseUrl?: string | null } | null;
  }) => agent.metadataOverride?.apiBaseUrl ?? agent.apiBaseUrl,
}));
vi.mock("@/helpers/task-event-charge", () => ({
  applyGuardedTaskStatusUpdate: applyGuardedTaskStatusUpdateMock,
}));
vi.mock("@/helpers/task-notifications", () => ({
  notifyTaskStatusEvent: notifyTaskStatusEventMock,
}));
vi.mock("@/lib/ably/publish", () => ({
  publishChatRoomsChanged: vi.fn(),
  publishTaskEventData: publishTaskEventDataMock,
}));
vi.mock("@/helpers/chat-direct-message-notifications", () => ({
  emitChatDirectMessageNotifications: emitChatDirectMessageNotificationsMock,
  shouldEmitChatDirectMessageNotifications: vi.fn(
    ({ kind, memberUserIds }) => kind === "direct" && memberUserIds.length <= 2,
  ),
}));
vi.mock("@/helpers/chat-room-message-realtime", () => ({
  publishChatRoomMessageRealtimeById: publishChatRoomMessageRealtimeByIdMock,
}));
const { persistChatHumanMentionsMock, emitChatMessageNotificationsMock } =
  vi.hoisted(() => ({
    persistChatHumanMentionsMock: vi.fn(),
    emitChatMessageNotificationsMock: vi.fn(),
  }));
vi.mock("@/helpers/chat-human-mentions", () => ({
  persistChatHumanMentions: persistChatHumanMentionsMock,
  emitChatMessageNotifications: emitChatMessageNotificationsMock,
}));
vi.mock("@/helpers/task-link", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/task-link")>()),
  mapTaskLinkRelationToWriteData: vi.fn(),
}));
vi.mock("@sokosumi/masumi", () => ({
  createAgentClient: createAgentClientMock,
}));

import { buildSokoBotAudienceTaskVisibilityWhere } from "@/helpers/task-visibility";
import {
  MAX_CHAT_CHAIN_DEPTH,
  ROOM_BOT_MESSAGES_PER_HOUR,
} from "@/lib/soko-bot/chat-chain";
import {
  RuntimeEventLog,
  runTurnTool,
  SokoBotTaintedActionError,
  WEB_TAINT_EVENT,
} from "@/lib/soko-bot/turn-loop";
import { VoiceoverRefusedError } from "@/lib/soko-bot/voiceover";
import { claimTaskEventAction } from "@/services/soko-bot-event-action.service";
import {
  type AuthorizedSokoBotRuntime,
  isSokoBotDecisionTargetAllowed,
  personAssignee,
  pinToBotProject,
  SokoBotRefusedUnsentError,
  SokoBotRuntimeAuthorizationError,
  SokoBotRuntimeConflictError,
  SokoBotRuntimeService,
  SokoBotRuntimeValidationError,
  sokoBotToolCallLimit,
} from "@/services/soko-bot-runtime.service";
import * as scheduleService from "@/services/soko-bot-schedule.service";
import { expectCoreLog } from "@/test/core-log";
import { publicWorkMadeBy, WORK_MAKERS } from "@/test-fixtures/work-made-by";
import * as fundraising from "./fundraising";

const SCOPE = {
  userId: "user_1",
  sokoBotId: "01960001-0001-7001-8001-000000000001",
  workspaceId: "01960001-0001-7001-8001-000000000002",
  sessionId: "session_1",
  turnId: "01960001-0001-7001-8001-000000000003",
};
const DECISION_ID = "01960001-0001-7001-8001-000000000005";

/** How every runtime site asks for the turn's bot: by id, as the turn's member. */
const TURN_BOT_WHERE = {
  id: SCOPE.sokoBotId,
  workspaceId: SCOPE.workspaceId,
  deletedAt: null,
  workspace: {
    id: SCOPE.workspaceId,
    OR: [
      { userId: SCOPE.userId },
      { organization: { members: { some: { userId: SCOPE.userId } } } },
    ],
  },
};

/** The turn's bot as the resolver reads it: the turn member's personal bot. */
function botRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SCOPE.sokoBotId,
    userId: SCOPE.userId,
    workspaceId: SCOPE.workspaceId,
    projectId: null,
    archivedAt: null,
    adminPausedAt: null,
    status: "RUNNING",
    workspace: { organizationId: "org_1" },
    ...overrides,
  };
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  return `{${Object.entries(value)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
    .join(",")}}`;
}

function hireDecision(status: "PENDING" | "PROCESSING" = "PENDING") {
  return {
    id: DECISION_ID,
    sokoBotId: SCOPE.sokoBotId,
    turnId: SCOPE.turnId,
    requestedByUserId: SCOPE.userId,
    workspaceId: SCOPE.workspaceId,
    toolName: "hire_agent",
    proposal: {
      agentId: "agent_1",
      inputSchema: {
        input_data: [{ id: "prompt", type: "string", name: "Prompt" }],
      },
      inputData: { prompt: "Prepare a launch plan" },
      maxCredits: 10,
    },
    status,
    expiresAt: new Date(Date.now() + 60_000),
    sokoBot: { userId: SCOPE.userId, workspaceId: SCOPE.workspaceId },
    turn: {
      capabilityNames: ["hire_agent"],
      eveSessionId: SCOPE.sessionId,
    },
  };
}

function provideInputDecision(status: "PENDING" | "PROCESSING" = "PENDING") {
  return {
    ...hireDecision(status),
    toolName: "provide_job_input",
    proposal: {
      jobId: "job_1",
      eventId: "event_1",
      inputData: { answer: "Approved" },
    },
    turn: {
      capabilityNames: ["provide_job_input"],
      eveSessionId: SCOPE.sessionId,
    },
  };
}

function memoryMarkdown(activeGoal: string): string {
  return [
    "# Soko Bot memory",
    "",
    "## Active goals",
    `- ${activeGoal}`,
    "",
    "## Decisions",
    "- None",
    "",
    "## Preferences",
    "- None",
    "",
    "## Follow-ups",
    "- None",
    "",
    "## Blockers",
    "- None",
    "",
  ].join("\n");
}

beforeEach(() => {
  projectFindManyMock.mockResolvedValue([]);
  socialPostFindManyMock.mockResolvedValue([]);
  taskGroupByMock.mockResolvedValue([]);
  taskChargeEventsMock.mockResolvedValue([]);
  unreadCountsMock.mockResolvedValue(new Map());
  syncTrackedCompetitorsFromBrandBrainMock.mockResolvedValue(undefined);
  trySeedProjectTrendWatchlistMock.mockResolvedValue(null);
  persistChatHumanMentionsMock.mockResolvedValue([]);
  emitChatMessageNotificationsMock.mockResolvedValue(undefined);
  availabilityMock.mockResolvedValue({
    disabled: false,
    disabledAt: null,
    disabledReason: null,
  });
  getEnvMock.mockReturnValue({
    SOKO_BOT_ENABLED: true,
    SOKO_BOT_EVE_PROJECT_ID: "prj_soko_bot",
    SOKO_BOT_EVE_ENVIRONMENT: "production",
  });
  toolCallCreateMock.mockResolvedValue({});
  toolCallUpdateMock.mockResolvedValue({});
  transactionToolCallUpdateMock.mockResolvedValue({});
  delegationCreateMock.mockResolvedValue({});
  requireTaskAssignableCoworkerMock.mockResolvedValue(undefined);
  transactionProjectFindFirstMock.mockResolvedValue({ id: "project_1" });
  transactionTaskCreateMock.mockImplementation(
    async (args: { data: Record<string, unknown> }) => ({
      id: "task_created",
      name: args.data.name,
      status: args.data.status,
      assigneeId: args.data.assigneeId,
    }),
  );
  transactionTaskUpdateMock.mockImplementation(
    async (args: { data: Record<string, unknown> }) => ({
      id: "task_1",
      name: args.data.name ?? "Launch",
      status: args.data.status ?? TaskStatus.DRAFT,
      assigneeId: args.data.assigneeId ?? null,
    }),
  );
  transactionWorkspaceFindFirstMock.mockResolvedValue({
    id: SCOPE.workspaceId,
    organizationId: null,
  });
  workspaceFindFirstMock.mockResolvedValue({
    id: SCOPE.workspaceId,
    organizationId: null,
  });
  turnUpdateManyMock.mockResolvedValue({ count: 1 });
  botUpdateManyMock.mockResolvedValue({ count: 1 });
  transactionTurnUpdateManyMock.mockResolvedValue({ count: 1 });
  transactionBotUpdateManyMock.mockResolvedValue({ count: 1 });
  transactionBotFindFirstMock.mockResolvedValue(botRow());
  transactionTurnFindFirstMock.mockResolvedValue({
    id: SCOPE.turnId,
    eveSessionId: null,
  });
  transactionToolCallFindUniqueMock.mockResolvedValue(null);
  transactionToolCallCountMock.mockResolvedValue(0);
  transactionToolCallCreateMock.mockResolvedValue({});
  transactionTaskEventFindManyMock.mockResolvedValue([]);
  transactionTaskEventCreateMock.mockResolvedValue({ id: "event_1" });
  transactionTaskWatchUpsertMock.mockResolvedValue({});
  applyGuardedTaskStatusUpdateMock.mockResolvedValue(undefined);
  emitChatDirectMessageNotificationsMock.mockResolvedValue(undefined);
  notifyTaskStatusEventMock.mockResolvedValue(undefined);
  publishTaskEventDataMock.mockResolvedValue(undefined);
  publishChatRoomMessageRealtimeByIdMock.mockResolvedValue(undefined);
  transactionDecisionCreateMock.mockResolvedValue({
    id: DECISION_ID,
    status: "PENDING",
    expiresAt: new Date(Date.now() + 60_000),
  });
});

describe("SokoBotRuntimeService authorization", () => {
  describe("Core tool dispatch", () => {
    function serviceForDispatch() {
      toolCallFindUniqueMock.mockResolvedValue(null);
      toolCallUpdateManyMock.mockResolvedValue({ count: 1 });
      const service = new SokoBotRuntimeService();
      service["requireMutationAuthority"] = vi
        .fn()
        .mockResolvedValue(undefined);
      service.authorize = vi.fn().mockResolvedValue({
        askedByKind: "OWNER",
        turn: { ...SCOPE, id: SCOPE.turnId, actingUserId: SCOPE.userId },
        reader: { userId: SCOPE.userId, audience: "OWNER", sharedScope: null },
        toolCallLimit: 10,
      });
      return service;
    }

    it("continues a replayed Gmail search with the provider's original page token", async () => {
      const service = serviceForDispatch();
      const token = "pm_abcdefghijkl";
      const gmail = {
        id: "integration",
        sokoBotId: SCOPE.sokoBotId,
        composioAccountId: "mailbox",
        connectorUserId: null,
        cursor: null,
        provider: integrations.resolveProvider("gmail"),
      };
      const accounts = vi
        .spyOn(integrations, "activeIntegrationsForBot")
        .mockResolvedValue([gmail]);
      const provider = vi
        .spyOn(composioTools, "executeIntegrationTool")
        .mockResolvedValueOnce({
          messages: [{ messageId: "first", subject: token }],
          nextPageToken: token,
        })
        .mockResolvedValueOnce({ messages: [{ messageId: "second" }] });
      onTestFinished(() => {
        accounts.mockRestore();
        provider.mockRestore();
      });
      const call = {
        ...SCOPE,
        capability: "search_inbox",
        toolCallId: "search-first",
        input: { provider: "gmail", query: "in:inbox", nextPageToken: token },
      } as const;
      await service.executeTool(call);
      const inputRow = transactionToolCallCreateMock.mock.lastCall?.[0].data;
      expect(inputRow.input.nextPageToken).toBe("[Sensitive value removed]");
      toolCallFindUniqueMock.mockResolvedValueOnce({
        ...inputRow,
        status: "COMPLETED",
        result: toolCallUpdateManyMock.mock.lastCall?.[0].data.result,
      });
      const replay = (await service.executeTool(call)) as {
        nextPageToken: string;
      };
      expect(replay).toMatchObject({
        messages: [{ id: "first", subject: "[Sensitive value removed]" }],
        nextPageToken: token,
      });
      expect(provider).toHaveBeenCalledTimes(1);
      await expect(
        service.executeTool({
          ...call,
          toolCallId: "search-second",
          input: {
            provider: "gmail",
            query: call.input.query,
            pageToken: replay.nextPageToken,
          },
        }),
      ).resolves.toMatchObject({
        messages: [{ id: "second" }],
        nextPageToken: null,
      });
      expect(provider).toHaveBeenLastCalledWith(
        gmail,
        gmail.provider.tools.listMessages,
        expect.objectContaining({
          query: call.input.query,
          page_token: token,
        }),
      );
      expect(
        toolCallUpdateManyMock.mock.lastCall?.[0].data.result.nextPageToken,
      ).toBeNull();
    });

    it("replays both large Drive pages and continues from the stored signed cursor", async () => {
      const service = serviceForDispatch();
      const secret = "test-search-secret";
      const windowId = "01960001-0001-7001-8001-0000000000fe";
      const query = "launch";
      const items = Array.from({ length: 39 }, (_, i) => ({
        id: `file-${i}`,
        displayName:
          i === 0
            ? "password: private-filename"
            : `launch-${i}-${"界".repeat(120)}`,
        tags: [{ displayName: "資料".repeat(200) }],
        snippet: { text: '章"'.repeat(150) },
      }));
      workspaceFindUniqueMock.mockResolvedValue({
        id: SCOPE.workspaceId,
        organizationId: null,
      });
      files.adopt.mockResolvedValue({ ran: false });
      files.search.mockImplementation(async (request) => {
        expect(request).toMatchObject({
          workspaceId: SCOPE.workspaceId,
          actor: { userId: SCOPE.userId, kind: "soko_bot", sokoBotScope: null },
          query,
          sortBy: "relevance",
          filters: {},
        });
        const cursor =
          request.cursor && decodeSearchCursor(request.cursor, secret);
        if (cursor) expect(cursor.w).toBe(windowId);
        const start = cursor?.p ?? 0;
        const end = start + request.limit;
        const hasMore = end < items.length;
        return {
          items: items.slice(start, end),
          search: {
            hasMore,
            nextCursor: hasMore
              ? encodeSearchCursor({ v: 1, w: windowId, p: end }, secret)
              : null,
          },
        };
      });
      const seen: string[] = [];
      let cursor: string | null = null;
      for (const page of [1, 2]) {
        const input: { query: string; cursor?: string } = {
          query,
          ...(cursor ? { cursor } : {}),
        };
        const call = {
          ...SCOPE,
          capability: "list_files" as const,
          input,
          toolCallId: `drive-${page}`,
        };
        toolCallFindUniqueMock.mockResolvedValue(null);
        const live = await service.executeTool(call);
        const data = toolCallUpdateManyMock.mock.lastCall?.[0].data;
        expect(data.status).toBe("COMPLETED");
        const stored = JSON.stringify(data.result);
        expect(stored).not.toContain("private-filename");
        expect(Buffer.byteLength(stored)).toBeLessThanOrEqual(
          TOOL_RESULT_MAX_BYTES,
        );
        toolCallFindUniqueMock.mockResolvedValue({
          ...data,
          capability: call.capability,
          inputHash: actionInputHash(input),
          result: JSON.parse(stored),
        });
        const replay = (await service.executeTool(call)) as {
          files: { id: string; name: string }[];
          hasMore: boolean;
          nextCursor: string | null;
        };
        expect(replay.files.map((file) => file.id)).toEqual(
          items.slice(seen.length, seen.length + 20).map((file) => file.id),
        );
        expect(fitToolResult(call.capability, live)).toBe(live);
        expect(fitToolResult(call.capability, replay)).toBe(replay);
        if (page === 1)
          expect(replay.files[0].name).toBe("[Sensitive value removed]");
        expect(replay.hasMore).toBe(page === 1);
        cursor = replay.nextCursor;
        seen.push(...replay.files.map((file) => file.id));
      }
      expect(cursor).toBeNull();
      expect(seen).toEqual(items.map((file) => file.id));
      expect(files.search).toHaveBeenCalledTimes(2);
    });

    it.each(fundraising.FUNDRAISING_CAPABILITIES)(
      "returns and records the %s handler result",
      async (capability) => {
        const service = serviceForDispatch();
        const result = { found: 10 };
        const handler = vi.fn().mockResolvedValue(result);
        service["executeFundraisingTool"] = handler;
        const call = {
          ...SCOPE,
          capability,
          toolCallId: "research",
          input: {},
        };

        await expect(service.executeTool(call)).resolves.toEqual(result);
        expect(handler).toHaveBeenCalledWith(call, expect.anything());
        expect(toolCallUpdateManyMock).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ status: "COMPLETED", result }),
          }),
        );
      },
    );

    it.each([
      { capability: "find_investors", input: {}, paid: true },
      {
        capability: "investor_warm_paths",
        input: { contactId: SCOPE.sokoBotId, research: true },
        paid: true,
      },
      {
        capability: "investor_warm_paths",
        input: { contactId: SCOPE.sokoBotId },
        paid: false,
      },
    ] as const)(
      "handles an interrupted $capability call according to its cost (paid=$paid)",
      async ({ capability, input, paid }) => {
        const service = serviceForDispatch();
        const call = { ...SCOPE, capability, toolCallId: "interrupted", input };
        toolCallFindUniqueMock.mockResolvedValue({
          id: "receipt",
          ...call,
          inputHash: actionInputHash(input),
          status: "PENDING",
        });
        const handler = vi.fn().mockResolvedValue({ paths: [] });
        service["executeFundraisingTool"] = handler;
        if (paid) {
          await expect(service.executeTool(call)).rejects.toThrow(
            SokoBotRuntimeConflictError,
          );
          expect(handler).not.toHaveBeenCalled();
        } else {
          await expect(service.executeTool(call)).resolves.toEqual({
            paths: [],
          });
          expect(handler).toHaveBeenCalledOnce();
        }
      },
    );

    it.each([false, true])(
      "retains the paid operation if a refusal follows dispatch (dispatched=%s)",
      async (dispatched) => {
        const service = serviceForDispatch();
        workspaceFindUniqueMock.mockResolvedValueOnce({
          organizationId: "org_1",
        });
        getEnvMock.mockReturnValue({
          ...getEnvMock(),
          FUNDRAISING_ORGANIZATION_IDS: ["org_1"],
        });
        const provider = vi.spyOn(exaAgent, "runExaAgent").mockResolvedValue({
          runId: "research",
          costUsd: 0.01,
          structured: {},
          text: null,
          citations: [],
        });
        const research = vi
          .spyOn(portfolio, "researchPortfolio")
          .mockImplementation(async (_actor, _contact, deps) => {
            if (dispatched)
              await deps?.run({
                query: "portfolio",
                effort: "medium",
                outputSchema: {},
              });
            throw badRequest("Contact left the investor list");
          });
        try {
          await expect(
            service.executeTool({
              ...SCOPE,
              capability: "investor_warm_paths",
              input: { contactId: SCOPE.sokoBotId, research: true },
              toolCallId: "warm",
            }),
          ).rejects.toThrow("Contact left the investor list");
          expect(provider).toHaveBeenCalledTimes(dispatched ? 1 : 0);
          const data = toolCallUpdateManyMock.mock.lastCall?.[0].data;
          expect(data.disposition).toBe(dispatched ? "UNKNOWN" : "REJECTED");
          if (dispatched) expect(data).not.toHaveProperty("operationKey");
          else expect(data.operationKey).toBeNull();
        } finally {
          research.mockRestore();
          provider.mockRestore();
        }
      },
    );

    it("checks current fundraising access before returning a completed search receipt", async () => {
      const service = serviceForDispatch();
      const call = {
        ...SCOPE,
        capability: "find_investors",
        toolCallId: "search",
        input: {},
      } as const;
      const result = { found: 10 };
      const handler = vi.fn().mockResolvedValue(result);
      service["executeFundraisingTool"] = handler;
      await expect(service.executeTool(call)).resolves.toEqual(result);
      toolCallFindUniqueMock.mockResolvedValue({
        ...call,
        id: "receipt",
        status: "COMPLETED",
        disposition: "APPLIED",
        inputHash: actionInputHash(call.input),
        result,
      });
      const policy = vi
        .spyOn(fundraising, "fundraisingActor")
        .mockResolvedValueOnce({
          workspaceId: SCOPE.workspaceId,
          userId: SCOPE.userId,
          sokoBotId: SCOPE.sokoBotId,
          organizationId: "org",
        })
        .mockRejectedValueOnce(new Error("Fundraising disabled"));
      try {
        await expect(service.executeTool(call)).resolves.toEqual(result);
        await expect(service.executeTool(call)).rejects.toThrow(
          "Fundraising disabled",
        );
        expect(policy).toHaveBeenCalledTimes(2);
        expect(handler).toHaveBeenCalledOnce();
      } finally {
        policy.mockRestore();
      }
    });

    it("fails a tool without a Core handler instead of recording an empty success", async () => {
      const service = serviceForDispatch();
      await expect(
        service.executeTool({
          ...SCOPE,
          capability: "workspace_read",
          toolCallId: "misrouted",
          input: { path: "brief.md" },
        }),
      ).rejects.toThrow(SokoBotRuntimeValidationError);
      expect(toolCallUpdateManyMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: "FAILED" }),
        }),
      );
    });
  });

  it("marks SEO workspace reads and replays as untrusted before another unapproved paid request", async () => {
    const projectId = "01960001-0001-7001-8001-000000000099";
    const input = { projectId };
    turnFindUniqueMock.mockResolvedValue({
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      source: "RHYTHM",
      chainDepth: 0,
      askedByUserId: null,
      parentTurnId: null,
      capabilityNames: ["get_seo_workspace", "request_seo_analysis"],
      contextSnapshot: {
        id: DECISION_ID,
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: { archivedAt: null, status: "RUNNING" },
    });
    workspaceFindUniqueMock
      .mockResolvedValueOnce({ organizationId: null })
      .mockResolvedValueOnce({ organizationId: null });
    toolCallFindUniqueMock.mockResolvedValue(null);
    seoReadMock.mockResolvedValue({
      observations: [{ source: "seo_coworker" }],
      findings: [{ evidence: ["External page text"] }],
    });
    runtimeEventFindFirstMock.mockImplementation(() => {
      const latest = runtimeEventCreateMock.mock.calls.at(-1)?.[0]?.data;
      return latest
        ? { id: "runtime-event", startIndex: latest.startIndex }
        : null;
    });
    const eventTransaction = async (
      operation: (tx: unknown) => Promise<unknown>,
    ) =>
      operation({
        $executeRaw: vi.fn(),
        sokoBotRuntimeEvent: {
          findFirst: runtimeEventFindFirstMock,
          create: runtimeEventCreateMock,
        },
      });
    transactionMock
      .mockImplementationOnce(eventTransaction)
      .mockImplementationOnce(eventTransaction);
    const service = new SokoBotRuntimeService();
    await service.executeTool({
      ...SCOPE,
      capability: "get_seo_workspace",
      toolCallId: "seo-read",
      input,
    });
    expect(runtimeEventCreateMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: WEB_TAINT_EVENT,
          data: { source: "seo_workspace" },
        }),
      }),
    );
    toolCallFindUniqueMock.mockResolvedValue({
      status: "COMPLETED",
      capability: "get_seo_workspace",
      inputHash: createHash("sha256")
        .update(canonicalJson(input))
        .digest("hex"),
    });
    await service.executeTool({
      ...SCOPE,
      capability: "get_seo_workspace",
      toolCallId: "seo-read",
      input,
    });
    expect(runtimeEventCreateMock).toHaveBeenCalledTimes(2);
    await expect(
      runTurnTool({
        log: new RuntimeEventLog(SCOPE.turnId, SCOPE.sessionId),
        capability: "request_seo_analysis",
        toolCallId: "unapproved-paid-request",
        toolInput: { projectId },
      }),
    ).rejects.toThrow(SokoBotTaintedActionError);
    expect(seoReadMock).toHaveBeenCalledTimes(2);
  });

  it.each(["OWNER", "TEAMMATE", "ASSISTANT"] as const)(
    "prepares a result only for an owner request (%s)",
    async (askedByKind) => {
      turnFindUniqueMock.mockResolvedValue({
        userMessage: "Show the task",
        id: SCOPE.turnId,
        sokoBotId: SCOPE.sokoBotId,
        requestedByUserId: SCOPE.userId,
        workspaceId: SCOPE.workspaceId,
        capabilityNames: ["preview_result"],
        contextSnapshot: {
          id: "01960001-0001-7001-8001-000000000004",
          packet: {
            trigger: { askedBy: { kind: askedByKind } },
            memory: { version: 1 },
          },
        },
        eveSessionId: SCOPE.sessionId,
        status: "RUNNING",
        createdAt: new Date(),
        deadlineAt: new Date(Date.now() + 60_000),
        leaseExpiresAt: new Date(Date.now() + 60_000),
        sokoBot: { archivedAt: null, status: "RUNNING" },
      });
      toolCallFindUniqueMock.mockResolvedValue(null);
      taskFindFirstMock.mockResolvedValue({
        id: "task_1",
        name: "Launch",
        status: "READY",
        description: null,
        schedule: null,
        events: [],
      });
      const result = new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "preview_result",
        toolCallId: "call_preview_not_a_uuid",
        input: { reference: { kind: "task", id: "task_1" } },
      });
      if (askedByKind === "OWNER") {
        await expect(result).resolves.toMatchObject({
          reference: { kind: "task", id: "task_1" },
          data: {
            id: expect.stringMatching(/^[0-9a-f-]{36}$/),
            title: "Launch",
            status: "READY",
          },
        });
        expect(transactionChatMessageCreateMock).not.toHaveBeenCalled();
      } else {
        await expect(result).rejects.toThrow(
          /owner's requests|not granted for this turn/,
        );
        expect(taskFindFirstMock).not.toHaveBeenCalled();
      }
    },
  );

  it("rejects non-UUID preview_result references before Prisma queries while keeping text task ids", async () => {
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Show the project chooser",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["preview_result"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          trigger: { askedBy: { kind: "OWNER" } },
          memory: { version: 1 },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: { archivedAt: null, status: "RUNNING" },
    });
    toolCallFindUniqueMock.mockResolvedValue(null);

    const runtime = new SokoBotRuntimeService();
    await expect(
      runtime.executeTool({
        ...SCOPE,
        capability: "preview_result",
        toolCallId: "call_preview_bad_project_selection",
        input: {
          reference: {
            kind: "project_selection",
            projectIds: ["Acme Marketing"],
          },
        },
      }),
    ).rejects.toThrow("not a valid Project UUID");

    await expect(
      runtime.executeTool({
        ...SCOPE,
        capability: "preview_result",
        toolCallId: "call_preview_bad_social_post",
        input: {
          reference: {
            kind: "social_post",
            id: "01960001-0001-7001-8001-000000000009",
            projectId: "acme-slug",
          },
        },
      }),
    ).rejects.toThrow("not a valid Project UUID");

    await expect(
      runtime.executeTool({
        ...SCOPE,
        capability: "preview_result",
        toolCallId: "call_preview_bad_file",
        input: {
          reference: { kind: "file", id: "notes.md" },
        },
      }),
    ).rejects.toThrow("not a valid file UUID");
  });

  it.each([
    "cjd9pxjb80001fz3fp1l6oade",
    "01960001-0001-7001-8001-000000000009",
  ])("opens an authorized job preview for stored ID %s", async (id) => {
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Show the finished job",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["preview_result"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          trigger: { askedBy: { kind: "OWNER" } },
          memory: { version: 1 },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: { archivedAt: null, status: "RUNNING" },
    });
    toolCallFindUniqueMock.mockResolvedValue(null);
    jobFindFirstMock.mockResolvedValue({
      id,
      name: "Completed work",
      jobType: "FREE",
      agentId: "agent",
      agent: { name: "Researcher", icon: null },
      input: null,
      inputSchema: null,
      result: "Finished.",
      events: [],
    });
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "preview_result",
        toolCallId: "call_preview_saved_job",
        input: { reference: { kind: "job", id } },
      }),
    ).resolves.toMatchObject({
      reference: { kind: "job", id },
      data: { title: "Completed work" },
    });
  });
  it("stops a turn already running when the administrator switch is thrown", async () => {
    // The switch has to reach work that started before it was thrown, not only
    // new turns; authorize runs before every tool call, so it stops there.
    availabilityMock.mockResolvedValue({
      disabled: true,
      disabledAt: new Date(),
      disabledReason: "Paused by an administrator",
    });

    const service = new SokoBotRuntimeService();
    await expect(
      service.authorize({ ...SCOPE, capability: "create_task" }),
    ).rejects.toThrow(SokoBotRuntimeAuthorizationError);
  });

  it.each(["create_task", "archive_task"] as const)(
    "independently rejects %s on a persisted memory-only grant",
    async (capability) => {
      turnFindUniqueMock.mockResolvedValue({
        userMessage: "Remember that I prefer short updates",
        id: SCOPE.turnId,
        sokoBotId: SCOPE.sokoBotId,
        requestedByUserId: SCOPE.userId,
        workspaceId: SCOPE.workspaceId,
        capabilityNames: ["update_memory", "get_task_status"],
        contextSnapshot: {
          id: "01960001-0001-7001-8001-000000000004",
          packet: {
            memory: { version: 1 },
            trigger: { askedBy: { kind: "OWNER" } },
          },
        },
        eveSessionId: SCOPE.sessionId,
        status: "RUNNING",
        createdAt: new Date(),
        deadlineAt: new Date(Date.now() + 60_000),
        leaseExpiresAt: new Date(Date.now() + 60_000),
        sokoBot: { archivedAt: null, status: "RUNNING" },
      });
      await expect(
        new SokoBotRuntimeService().authorize({ ...SCOPE, capability }),
      ).rejects.toThrow("Capability is not granted for this turn");
      expect(transactionTaskCreateMock).not.toHaveBeenCalled();
      expect(transactionTaskUpdateMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["SCHEDULE", false],
    ["ADMIN_RETRY", false],
    ["SCHEDULE", true],
    ["ADMIN_RETRY", true],
  ] as const)(
    "guards context and reads for %s meeting packets (rebuilt: %s)",
    async (source, rebuilt) => {
      scheduleRunOriginMock.mockResolvedValue({
        scheduledFor: new Date("2026-11-19T13:30:00.000Z"),
        schedule: { systemKey: "meeting-prep" },
      });
      turnFindUniqueMock.mockResolvedValue({
        id: SCOPE.turnId,
        sokoBotId: SCOPE.sokoBotId,
        requestedByUserId: SCOPE.userId,
        workspaceId: SCOPE.workspaceId,
        eveSessionId: SCOPE.sessionId,
        status: "RUNNING",
        source,
        clientTurnId:
          "admin-schedule-retry:01960001-0001-7001-8001-000000000045:operation",
        classifierVersion: "soko-bot-system-route-v1",
        classification: rebuilt
          ? {
              systemKey: "meeting-prep",
              ...(source === "ADMIN_RETRY"
                ? { meetingPrepSlot: "2026-11-19T13:30:00.000Z" }
                : {}),
            }
          : {
              rationaleSummary:
                source === "SCHEDULE"
                  ? "Meeting prep: brief the owner, change nothing."
                  : "Operator retry on the failed turn's route.",
            },
        capabilityNames: ["search_inbox"],
        contextSnapshot: { id: "snapshot", packet: {} },
        createdAt: new Date(),
        deadlineAt: new Date(Date.now() + 60_000),
        leaseExpiresAt: new Date(Date.now() + 60_000),
        sokoBot: { userId: SCOPE.userId, archivedAt: null, status: "RUNNING" },
      });
      const service = new SokoBotRuntimeService();
      if (rebuilt) {
        await expect(service.authorize(SCOPE)).resolves.toMatchObject({
          meetingPrep: true,
          grant: { capabilities: [] },
        });
        await expect(
          service.authorize({ ...SCOPE, capability: "search_inbox" }),
        ).rejects.toThrow("Capability is not granted for this turn");
        return;
      }
      await expect(
        service.authorize({ ...SCOPE, capability: "search_inbox" }),
      ).rejects.toThrow("rebuild meeting evidence");
      await expect(service.authorize(SCOPE)).rejects.toThrow(
        "rebuild meeting evidence",
      );
    },
  );

  it("denies capability execution after cancellation is requested", async () => {
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["create_task"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "CANCEL_REQUESTED",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        archivedAt: null,
        status: "RUNNING",
      },
    });

    const service = new SokoBotRuntimeService();
    await expect(
      service.authorize({
        ...SCOPE,
        capability: "create_task",
      }),
    ).rejects.toThrow(SokoBotRuntimeAuthorizationError);
  });

  describe("audience of a bot with no owner", () => {
    function ownerPacketTurn(botUserId: string | null) {
      return {
        userMessage: "Check the tasks",
        id: SCOPE.turnId,
        sokoBotId: SCOPE.sokoBotId,
        userId: SCOPE.userId,
        workspaceId: SCOPE.workspaceId,
        capabilityNames: ["get_task_status", "create_task"],
        contextSnapshot: {
          id: "01960001-0001-7001-8001-000000000004",
          packet: {
            trigger: { askedBy: { kind: "OWNER" } },
            memory: { version: 1 },
          },
        },
        eveSessionId: SCOPE.sessionId,
        status: "RUNNING",
        createdAt: new Date(),
        deadlineAt: new Date(Date.now() + 60_000),
        leaseExpiresAt: new Date(Date.now() + 60_000),
        sokoBot: {
          archivedAt: null,
          status: "RUNNING",
          userId: botUserId,
          workspaceId: SCOPE.workspaceId,
          projectId: null,
        },
      };
    }

    it.each([
      ["low", "low"],
      ["medium", "medium"],
      ["high", "high"],
      ["max", undefined],
      [null, undefined],
    ])(
      "validates the persisted effort %s",
      async (reasoningEffort, expected) => {
        turnFindUniqueMock.mockResolvedValue({
          ...ownerPacketTurn(SCOPE.userId),
          classification: { reasoningEffort, confidence: 0.9 },
        });
        const authorized = await new SokoBotRuntimeService().authorize(SCOPE);
        expect(authorized.reasoningEffort).toBe(expected);
        expect(authorized.classificationConfidence).toBe(0.9);
      },
    );

    it("keeps the OWNER audience for a personal bot", async () => {
      turnFindUniqueMock.mockResolvedValue(ownerPacketTurn(SCOPE.userId));
      const authorized = await new SokoBotRuntimeService().authorize({
        ...SCOPE,
        capability: "create_task",
      });
      expect(authorized.askedByKind).toBe("OWNER");
    });

    it("reads a shared bot's OWNER packet as TEAMMATE", async () => {
      turnFindUniqueMock.mockResolvedValue(ownerPacketTurn(null));
      const authorized = await new SokoBotRuntimeService().authorize({
        ...SCOPE,
        capability: "create_task",
      });
      expect(authorized.askedByKind).toBe("TEAMMATE");
    });

    it("never shows the asking member's private Tasks through a shared bot", async () => {
      turnFindUniqueMock.mockResolvedValue(ownerPacketTurn(null));
      toolCallFindUniqueMock.mockResolvedValue({
        id: "01960001-0001-7001-8001-000000000010",
        status: "PENDING",
        capability: "get_task_status",
        inputHash: createHash("sha256")
          .update(JSON.stringify({ taskId: "task_1" }))
          .digest("hex"),
        updatedAt: new Date(0),
      });
      toolCallUpdateManyMock.mockResolvedValue({ count: 1 });
      taskFindFirstMock.mockResolvedValue(null);

      await new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "get_task_status",
        toolCallId: "call_shared_task",
        input: { taskId: "task_1" },
      });

      const where = taskFindFirstMock.mock.calls[0]?.[0]?.where;
      expect(where).toMatchObject({
        id: "task_1",
        archivedAt: null,
        visibility: "PUBLIC",
      });
      expect(JSON.stringify(where)).not.toContain(SCOPE.userId);
    });

    it("reads the Task a garbled id was copied from", async () => {
      const garbled = "01a11a19-b028-76ff-ac2e-7facc56a2e6a";
      const real = "01a11a19-b028-76ff-ac2e-7facc56b861e";
      turnFindUniqueMock.mockResolvedValue(ownerPacketTurn(SCOPE.userId));
      toolCallFindUniqueMock.mockResolvedValue({
        id: "01960001-0001-7001-8001-000000000011",
        status: "PENDING",
        capability: "get_task_status",
        inputHash: createHash("sha256")
          .update(JSON.stringify({ taskId: garbled }))
          .digest("hex"),
        updatedAt: new Date(0),
      });
      toolCallUpdateManyMock.mockResolvedValue({ count: 1 });
      taskFindFirstMock.mockResolvedValue(null);
      taskFindManyMock.mockResolvedValueOnce([{ id: real }]);

      await new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "get_task_status",
        toolCallId: "call_garbled_task",
        input: { taskId: garbled },
      });

      expect(taskFindManyMock.mock.calls[0]?.[0]?.where).toMatchObject({
        id: { startsWith: "01a11a19-b028-76ff-ac2e" },
      });
      expect(taskFindFirstMock.mock.calls.at(-1)?.[0]?.where).toMatchObject({
        id: real,
      });
    });

    it("introduces a shared bot in its turn preamble with no owner", async () => {
      turnFindUniqueMock.mockResolvedValue(ownerPacketTurn(null));
      contextSnapshotFindFirstMock.mockResolvedValue({
        packet: {},
        hash: "hash",
        schemaVersion: 1,
        generatedAt: new Date(),
      });
      botFindUniqueMock.mockResolvedValue({
        name: "Scout",
        userId: null,
        user: null,
      });
      const context = await new SokoBotRuntimeService().getContext({
        ...SCOPE,
      });
      const persona = (context.version.turnPreamble ?? "").split("\n\n")[0];
      expect(persona).toContain(
        "Your name is Scout. You are a shared team assistant",
      );
      expect(persona).not.toContain("personal assistant");
      expect(persona).not.toContain("your owner");
    });

    it("introduces a personal bot as its owner's assistant", async () => {
      turnFindUniqueMock.mockResolvedValue(ownerPacketTurn(SCOPE.userId));
      contextSnapshotFindFirstMock.mockResolvedValue({
        packet: {},
        hash: "hash",
        schemaVersion: 1,
        generatedAt: new Date(),
      });
      botFindUniqueMock.mockResolvedValue({
        name: "Jarvis",
        userId: SCOPE.userId,
        user: { name: "Ana Lima" },
      });
      const context = await new SokoBotRuntimeService().getContext({
        ...SCOPE,
      });
      expect(context.version.turnPreamble).toContain(
        "Your name is Jarvis. You are Ana's personal assistant",
      );
    });
  });

  it("carries the turn's version, source and preset system key into the action context", async () => {
    // Dropping these silently made every turn resolve the default version and
    // meant self-started turns could not be told apart from owner turns.
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["create_task"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      versionId: "inbox-tuned",
      source: "SCHEDULE",
      classifierVersion: "soko-bot-system-route-v1",
      classification: { systemKey: "cmo-brand-refresh" },
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        archivedAt: null,
        status: "RUNNING",
      },
    });

    const service = new SokoBotRuntimeService();
    const authorized = await service.authorize({
      ...SCOPE,
      capability: "create_task",
    });

    expect(authorized.turn.versionId).toBe("inbox-tuned");
    expect(authorized.turn.source).toBe("SCHEDULE");
    expect(authorized.turn.presetSystemKey).toBe("cmo-brand-refresh");
  });

  it("denies Context reads while cancellation settles", async () => {
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["create_task"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "CANCEL_REQUESTED",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        archivedAt: null,
        status: "RUNNING",
      },
    });

    const service = new SokoBotRuntimeService();
    await expect(
      service.authorize({
        ...SCOPE,
      }),
    ).rejects.toThrow("cancellation is pending");
  });

  it("does not attach a pending Eve session after administrator PAUSE wins", async () => {
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["get_task_status"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: null,
      status: "STARTING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        adminPausedAt: null,
        archivedAt: null,
        status: "RUNNING",
      },
    });
    // PAUSE commits after the optimistic read but before authorization binds
    // the pending session. The locked/reloaded turn is no longer eligible.
    transactionTurnFindFirstMock.mockResolvedValue(null);

    await expect(
      new SokoBotRuntimeService().authorize({
        ...SCOPE,
        capability: "get_task_status",
      }),
    ).rejects.toThrow(SokoBotRuntimeAuthorizationError);

    expect(transactionTurnLockMock).toHaveBeenCalledTimes(2);
    expect(transactionTurnFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["STARTING", "RUNNING"] },
          leaseExpiresAt: { gt: expect.any(Date) },
          sokoBot: expect.objectContaining({
            adminPausedAt: null,
            archivedAt: null,
            status: { not: "PAUSED" },
          }),
        }),
      }),
    );
    expect(transactionTurnUpdateManyMock).not.toHaveBeenCalled();
    expect(transactionBotUpdateManyMock).not.toHaveBeenCalled();
    expect(turnUpdateManyMock).not.toHaveBeenCalled();
    expect(botUpdateManyMock).not.toHaveBeenCalled();
  });

  it("atomically attaches an eligible pending Eve session to turn and bot", async () => {
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["get_task_status"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: null,
      status: "STARTING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        adminPausedAt: null,
        archivedAt: null,
        status: "RUNNING",
      },
    });
    transactionTurnFindFirstMock.mockResolvedValue({
      id: SCOPE.turnId,
      eveSessionId: null,
    });

    const authorized = await new SokoBotRuntimeService().authorize({
      ...SCOPE,
      capability: "get_task_status",
    });

    expect(authorized.turn.eveSessionId).toBe(SCOPE.sessionId);
    expect(transactionTurnLockMock).toHaveBeenCalledTimes(2);
    expect(transactionTurnUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          eveSessionId: null,
          status: { in: ["STARTING", "RUNNING"] },
          leaseExpiresAt: { gt: expect.any(Date) },
          sokoBot: expect.objectContaining({
            adminPausedAt: null,
            archivedAt: null,
            status: { not: "PAUSED" },
          }),
        }),
        data: { eveSessionId: SCOPE.sessionId },
      }),
    );
    expect(transactionBotFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: TURN_BOT_WHERE }),
    );
    expect(transactionBotUpdateManyMock).toHaveBeenCalledWith({
      where: { id: SCOPE.sokoBotId },
      data: { eveSessionId: SCOPE.sessionId },
    });
    expect(turnUpdateManyMock).not.toHaveBeenCalled();
    expect(botUpdateManyMock).not.toHaveBeenCalled();
  });

  it("accepts an overlapping retry after the same Eve session was attached", async () => {
    // Both requests optimistically read null. This request then waits for the
    // first request's transaction and reloads the exact same bound session.
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["get_task_status"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: null,
      status: "STARTING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        adminPausedAt: null,
        archivedAt: null,
        status: "RUNNING",
      },
    });
    transactionTurnFindFirstMock.mockResolvedValue({
      id: SCOPE.turnId,
      eveSessionId: SCOPE.sessionId,
    });
    transactionTurnUpdateManyMock.mockResolvedValue({ count: 0 });

    const authorized = await new SokoBotRuntimeService().authorize({
      ...SCOPE,
      capability: "get_task_status",
    });

    expect(authorized.turn.eveSessionId).toBe(SCOPE.sessionId);
    expect(transactionTurnFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [{ eveSessionId: null }, { eveSessionId: SCOPE.sessionId }],
        }),
        select: { eveSessionId: true, id: true, source: true },
      }),
    );
    expect(transactionTurnUpdateManyMock).not.toHaveBeenCalled();
    expect(transactionBotUpdateManyMock).toHaveBeenCalledOnce();
  });

  it("rejects a pending attachment when a different Eve session won", async () => {
    const differentSessionId = "session_different_request";
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["get_task_status"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: null,
      status: "STARTING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        adminPausedAt: null,
        archivedAt: null,
        status: "RUNNING",
      },
    });
    // Defensive mock: even if a delegate returned a row outside its session
    // predicate, authorization must never adopt another request's session.
    transactionTurnFindFirstMock.mockResolvedValue({
      id: SCOPE.turnId,
      eveSessionId: differentSessionId,
    });

    await expect(
      new SokoBotRuntimeService().authorize({
        ...SCOPE,
        capability: "get_task_status",
      }),
    ).rejects.toThrow("session attachment became stale");

    expect(transactionTurnUpdateManyMock).not.toHaveBeenCalled();
    expect(transactionBotUpdateManyMock).not.toHaveBeenCalled();
  });

  it("replaces the prior completed turn session when attaching a new turn", async () => {
    const priorSessionId = "session_previous_turn";
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["get_task_status"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: null,
      status: "STARTING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        adminPausedAt: null,
        archivedAt: null,
        eveSessionId: priorSessionId,
        status: "RUNNING",
      },
    });
    transactionTurnFindFirstMock.mockResolvedValue({
      id: SCOPE.turnId,
      eveSessionId: null,
    });
    transactionBotUpdateManyMock.mockImplementation(
      async (args: { where: Record<string, unknown> }) => {
        const where = args.where;
        const sessionPredicate =
          "eveSessionId" in where ||
          (Array.isArray(where.OR) &&
            where.OR.some(
              (branch) =>
                typeof branch === "object" &&
                branch !== null &&
                "eveSessionId" in branch,
            ));
        return { count: sessionPredicate ? 0 : 1 };
      },
    );

    const authorized = await new SokoBotRuntimeService().authorize({
      ...SCOPE,
      capability: "get_task_status",
    });

    expect(authorized.turn.eveSessionId).toBe(SCOPE.sessionId);
    expect(transactionBotUpdateManyMock).toHaveBeenCalledWith({
      where: expect.not.objectContaining({
        OR: expect.anything(),
        eveSessionId: expect.anything(),
      }),
      data: { eveSessionId: SCOPE.sessionId },
    });
  });

  it("denies Context reads after current workspace access is revoked", async () => {
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["create_task"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        adminPausedAt: null,
        archivedAt: null,
        status: "RUNNING",
      },
    });
    workspaceFindFirstMock.mockResolvedValue(null);
    contextSnapshotFindFirstMock.mockResolvedValue({
      packet: {},
      hash: "hash",
      schemaVersion: 1,
      generatedAt: new Date(),
    });

    await expect(
      new SokoBotRuntimeService().getContext({
        ...SCOPE,
      }),
    ).rejects.toThrow("Workspace access is no longer available");

    expect(workspaceFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: SCOPE.workspaceId,
          OR: [
            { userId: SCOPE.userId },
            {
              organization: {
                members: { some: { userId: SCOPE.userId } },
              },
            },
          ],
        },
      }),
    );
    expect(contextSnapshotFindFirstMock).not.toHaveBeenCalled();
  });

  it("fails closed when capability was not granted for turn", async () => {
    const service = new SokoBotRuntimeService();

    turnFindUniqueMock.mockResolvedValue({
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["create_task"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: botRow(),
    });

    // The turn row is what grants capabilities, so it is read first and the
    // check fails closed on what it says — not on a caller-supplied claim.
    await expect(
      service.authorize({
        ...SCOPE,
        capability: "hire_agent",
      }),
    ).rejects.toThrow("Capability is not granted");
  });

  it("does not let a decision target exceed originating capabilities", () => {
    expect(
      isSokoBotDecisionTargetAllowed("hire_agent", [
        "create_task",
        "request_user_decision",
      ]),
    ).toBe(false);
    expect(
      isSokoBotDecisionTargetAllowed("create_task", [
        "create_task",
        "request_user_decision",
      ]),
    ).toBe(true);
    expect(
      isSokoBotDecisionTargetAllowed("clarify_scope", [
        "request_user_decision",
      ]),
    ).toBe(false);
  });

  it("reclaims a stale in-flight read tool call", async () => {
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["get_task_status"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        archivedAt: null,
        status: "RUNNING",
      },
    });
    toolCallFindUniqueMock.mockResolvedValue({
      id: "01960001-0001-7001-8001-000000000010",
      status: "PENDING",
      capability: "get_task_status",
      inputHash:
        "ebec1e2278dde6f0f0819b8d9bda37d57a184fafba6dd187b79a54d3246099cd",
      updatedAt: new Date(0),
    });
    toolCallUpdateManyMock.mockResolvedValue({ count: 1 });
    taskFindFirstMock.mockResolvedValue({
      id: "task_1",
      name: "Launch",
      status: "READY",
      events: [],
      files: [],
      linksFrom: [],
      linksTo: [],
      _count: { subtasks: 0 },
    });

    const service = new SokoBotRuntimeService();
    const result = await service.executeTool({
      ...SCOPE,
      capability: "get_task_status",
      toolCallId: "call_1",
      input: { taskId: "task_1" },
    });

    expect(result).toMatchObject({ id: "task_1", status: "READY" });
    expect(toolCallUpdateManyMock).toHaveBeenCalledTimes(2);

    // Another owner's assistant is named with its owner.
    taskFindFirstMock.mockResolvedValue({
      id: "task_1",
      name: "Launch",
      status: "READY",
      events: [
        {
          id: "event-1",
          status: null,
          comment: "Hold until Albina confirms the spend.",
          createdAt: new Date(0),
          coworkerId: null,
          userId: null,
          sokoBotId: "other-bot",
          sokoBot: { name: "Lili", user: { name: "Albina" } },
        },
      ],
      files: [],
      linksFrom: [],
      linksTo: [],
      _count: { subtasks: 0 },
    });
    const read = await service["readTask"](
      {
        turn: { ...SCOPE, id: SCOPE.turnId },
        askedByKind: "OWNER",
        reader: { userId: SCOPE.userId, audience: "OWNER", sharedScope: null },
      } as never,
      "task_1",
    );
    expect(read?.events[0]).toMatchObject({
      by: "another_bot",
      byName: "Lili, Albina's assistant",
    });

    // A teammate's Task and comment are theirs, not this bot's owner's.
    taskFindFirstMock.mockResolvedValue({
      id: "task_1",
      name: "Launch",
      status: "READY",
      ownerId: "user_2",
      owner: { name: "Patrick" },
      events: [
        {
          id: "event-3",
          status: null,
          comment: "Implement the proposals, then merge.",
          createdAt: new Date(0),
          coworkerId: null,
          userId: "user_2",
          sokoBotId: null,
          sokoBot: null,
          user: { name: "Patrick" },
        },
        {
          id: "event-4",
          status: null,
          comment: "Looks good.",
          createdAt: new Date(1),
          coworkerId: null,
          userId: SCOPE.userId,
          sokoBotId: null,
          sokoBot: null,
          user: { name: "Sandro" },
        },
      ],
      files: [],
      linksFrom: [],
      linksTo: [],
      _count: { subtasks: 0 },
    });
    const teammateRead = await service["readTask"](
      {
        turn: { ...SCOPE, id: SCOPE.turnId, actingUserId: SCOPE.userId },
        askedByKind: "OWNER",
        reader: { userId: SCOPE.userId, audience: "OWNER", sharedScope: null },
      } as never,
      "task_1",
    );
    expect(teammateRead?.owner).toBe("Patrick, a teammate (not your owner)");
    expect(teammateRead?.events).toMatchObject([
      { by: "owner" },
      { by: "teammate", byName: "Patrick" },
    ]);
    expect(teammateRead?.events[0]).not.toHaveProperty("byName");

    // A shared assistant has no owner to be named with.
    taskFindFirstMock.mockResolvedValue({
      id: "task_1",
      name: "Launch",
      status: "READY",
      events: [
        {
          id: "event-2",
          status: null,
          comment: "Budget looks fine.",
          createdAt: new Date(0),
          coworkerId: null,
          userId: null,
          sokoBotId: "shared-bot",
          sokoBot: { name: "Scout", userId: null, user: null },
        },
      ],
      files: [],
      linksFrom: [],
      linksTo: [],
      _count: { subtasks: 0 },
    });
    const sharedRead = await service["readTask"](
      {
        turn: { ...SCOPE, id: SCOPE.turnId },
        askedByKind: "OWNER",
        reader: { userId: SCOPE.userId, audience: "OWNER", sharedScope: null },
      } as never,
      "task_1",
    );
    expect(sharedRead?.events[0]).toMatchObject({
      by: "another_bot",
      byName: "Scout, a shared team assistant",
    });
    expect(toolCallUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "COMPLETED" }),
      }),
    );
  });

  it("counts every sub-task the turn can read, also past the ones it lists", async () => {
    const subtasks = Array.from({ length: 25 }, (_, index) => ({
      id: `step_${index}`,
      name: `Step ${index}`,
      status: "DRAFT",
    }));
    taskFindFirstMock.mockResolvedValue({
      id: "task_1",
      name: "Launch",
      status: "READY",
      parentTaskId: null,
      events: [],
      files: [],
      subtasks,
      linksFrom: [],
      linksTo: [],
      _count: { subtasks: 40 },
    });
    const read = await new SokoBotRuntimeService()["readTask"](
      {
        turn: { ...SCOPE, id: SCOPE.turnId, actingUserId: SCOPE.userId },
        askedByKind: "OWNER",
        reader: { userId: SCOPE.userId, audience: "OWNER", sharedScope: null },
      } as never,
      "task_1",
    );
    expect(read).toMatchObject({ subtasks, subtaskCount: 40 });
    // The count reads with the same filter as the listed sub-tasks.
    const select = taskFindFirstMock.mock.calls.at(-1)?.[0]?.select;
    expect(select._count.select.subtasks.where).toEqual(select.subtasks.where);
  });

  it("opens archive history only on work the person it acts for owns", async () => {
    taskFindFirstMock.mockResolvedValue(null);

    await new SokoBotRuntimeService()["readTask"](
      {
        turn: { ...SCOPE, id: SCOPE.turnId, actingUserId: SCOPE.userId },
        askedByKind: "OWNER",
        reader: { userId: SCOPE.userId, audience: "OWNER", sharedScope: null },
      } as never,
      "task_1",
    );

    expect(taskFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: [
            {
              OR: [{ archivedAt: null }, { ownerId: SCOPE.userId }],
            },
          ],
        }),
      }),
    );
  });

  it("refuses Task reads to a guest turn whatever its grant says", async () => {
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["get_task_status"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          trigger: { askedBy: { kind: "TEAMMATE" } },
          memory: { version: 1 },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        archivedAt: null,
        status: "RUNNING",
      },
    });
    toolCallFindUniqueMock.mockResolvedValue({
      id: "01960001-0001-7001-8001-000000000010",
      status: "PENDING",
      capability: "get_task_status",
      inputHash: createHash("sha256")
        .update(JSON.stringify({ taskId: "task_1" }))
        .digest("hex"),
      updatedAt: new Date(0),
    });
    toolCallUpdateManyMock.mockResolvedValue({ count: 1 });
    taskFindFirstMock.mockResolvedValue(null);

    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "get_task_status",
        toolCallId: "call_teammate_task",
        input: { taskId: "task_1" },
      }),
    ).rejects.toThrow("Capability is not granted for this turn");
    expect(taskFindFirstMock).not.toHaveBeenCalled();
  });

  it.each(["OWNER"] as const)(
    "does not return PRIVATE peer links Alice cannot see from readTask (%s)",
    async (askedByKind) => {
      turnFindUniqueMock.mockResolvedValue({
        userMessage: "Check the tasks",
        id: SCOPE.turnId,
        sokoBotId: SCOPE.sokoBotId,
        requestedByUserId: SCOPE.userId,
        workspaceId: SCOPE.workspaceId,
        capabilityNames: ["get_task_status"],
        contextSnapshot: {
          id: "01960001-0001-7001-8001-000000000004",
          packet: {
            trigger: { askedBy: { kind: askedByKind } },
            memory: { version: 1 },
          },
        },
        eveSessionId: SCOPE.sessionId,
        status: "RUNNING",
        createdAt: new Date(),
        deadlineAt: new Date(Date.now() + 60_000),
        leaseExpiresAt: new Date(Date.now() + 60_000),
        sokoBot: {
          archivedAt: null,
          status: "RUNNING",
        },
      });
      toolCallFindUniqueMock.mockResolvedValue({
        id: "01960001-0001-7001-8001-000000000010",
        status: "PENDING",
        capability: "get_task_status",
        inputHash: createHash("sha256")
          .update(JSON.stringify({ taskId: "public-1" }))
          .digest("hex"),
        updatedAt: new Date(0),
      });
      toolCallUpdateManyMock.mockResolvedValue({ count: 1 });
      const publicPeer = {
        id: "public-2",
        name: "Public sibling",
        status: "READY",
      };
      const secretPeer = {
        id: "secret-1",
        name: "Secret acquisition",
        status: "READY",
      };
      const visiblePeerTask = {
        workspaceId: SCOPE.workspaceId,
        archivedAt: null,
        ...buildSokoBotAudienceTaskVisibilityWhere(SCOPE.userId, askedByKind),
      };
      const visiblePeerWhere = { toTask: { is: visiblePeerTask } };
      const visibleFromPeerWhere = { fromTask: { is: visiblePeerTask } };
      taskFindFirstMock.mockImplementation(
        async (args: {
          select?: {
            linksFrom?: { where?: unknown };
            linksTo?: { where?: unknown };
          };
        }) => {
          const hidesPrivatePeers =
            isDeepStrictEqual(
              args.select?.linksFrom?.where,
              visiblePeerWhere,
            ) &&
            isDeepStrictEqual(
              args.select?.linksTo?.where,
              visibleFromPeerWhere,
            );
          return {
            id: "public-1",
            name: "Public launch",
            status: "READY",
            description: null,
            assignee: null,
            assigneeSokoBot: null,
            project: null,
            updatedAt: new Date("2026-09-16T12:00:00.000Z"),
            events: [],
            files: [],
            linksFrom: hidesPrivatePeers
              ? [{ type: "RELATED", note: null, toTask: publicPeer }]
              : [
                  { type: "RELATED", note: null, toTask: publicPeer },
                  { type: "RELATED", note: null, toTask: secretPeer },
                ],
            linksTo: [],
            _count: { subtasks: 0 },
          };
        },
      );

      const result = await new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "get_task_status",
        toolCallId: `call_${askedByKind.toLowerCase()}_task_links`,
        input: { taskId: "public-1" },
      });

      expect(taskFindFirstMock).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({
            linksFrom: expect.objectContaining({
              where: expect.objectContaining({
                toTask: expect.objectContaining({
                  is: expect.objectContaining(visiblePeerTask),
                }),
              }),
            }),
            linksTo: expect.objectContaining({
              where: expect.objectContaining({
                fromTask: expect.objectContaining({
                  is: expect.objectContaining(visiblePeerTask),
                }),
              }),
            }),
          }),
        }),
      );
      expect(result).toMatchObject({
        id: "public-1",
        links: [
          {
            relation: "RELATED",
            direction: "from-this",
            task: publicPeer,
            note: null,
          },
        ],
      });
      expect(JSON.stringify(result)).not.toContain("Secret acquisition");
      expect(JSON.stringify(result)).not.toContain("secret-1");
    },
  );

  it("lists the owner's open, idle, unassigned Tasks by the words asked for", async () => {
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Which launch tasks are stuck?",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["list_tasks"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: { archivedAt: null, status: "RUNNING" },
    });
    // Keys in canonical order: the reuse check hashes the sorted input.
    const input = {
      assignee: "unassigned",
      idleDays: 3,
      query: "launch copy",
    };
    toolCallFindUniqueMock.mockResolvedValue({
      id: "01960001-0001-7001-8001-000000000010",
      status: "PENDING",
      capability: "list_tasks",
      inputHash: createHash("sha256")
        .update(JSON.stringify(input))
        .digest("hex"),
      updatedAt: new Date(0),
    });
    toolCallUpdateManyMock.mockResolvedValue({ count: 1 });
    const updatedAt = new Date(Date.now() - 5 * 86_400_000);
    taskFindManyMock.mockResolvedValue([
      {
        id: "task-1",
        name: "Launch announcement copy",
        status: "DRAFT",
        updatedAt,
        dueOn: new Date("2026-11-20T00:00:00.000Z"),
        number: 7,
        ownerId: "user_2",
        owner: { name: "Patrick" },
        assignee: null,
        assigneeUser: null,
        assigneeSokoBot: null,
        project: { id: "proj-1", name: "Launch", identifier: "LCH" },
        events: [],
      },
    ]);
    taskGroupByMock.mockResolvedValueOnce([
      { status: "DRAFT", _count: { _all: 1 } },
    ]);
    // Two debits and a refund: only what was billed counts.
    taskChargeEventsMock.mockResolvedValueOnce([
      {
        taskId: "task-1",
        charge: { transaction: { amount: -4_000_000_000_000n } },
      },
      {
        taskId: "task-1",
        charge: { transaction: { amount: -213_100_000_000n } },
      },
      // A charge from before the link: its column alone is no charge.
      { taskId: "task-1", transactionId: "txn_old", charge: null },
    ]);

    const result = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "list_tasks",
      toolCallId: "call_list_tasks",
      input,
    });

    expect(result).toEqual({
      tasks: [
        {
          id: "task-1",
          identifier: "LCH-7",
          name: "Launch announcement copy",
          status: "DRAFT",
          dueOn: "2026-11-20",
          owner: "Patrick, a teammate (not your owner)",
          assignee: null,
          project: { id: "proj-1", name: "Launch" },
          idleDays: 5,
          updatedAt: updatedAt.toISOString(),
          creditsCharged: 421.31,
          latest: null,
        },
      ],
      total: 1,
      byStatus: { DRAFT: 1 },
    });
    // The counts and the page read the same filter.
    const { where } = taskGroupByMock.mock.calls[0][0];
    // The description a reader sees: a hit only in the hidden `seo_audit` line is no hit.
    // The same rule applies to the continuation's `seo_crawl_next` line.
    // `seo_job` rows also need a visible-text check now that machine lines are hidden.
    const visibleDescription = (word: string) => ({
      OR: [
        {
          description: { contains: word, mode: "insensitive", not: null },
          NOT: {
            OR: [
              { description: { contains: "seo\\_audit", mode: "insensitive" } },
              {
                description: {
                  contains: "seo\\_crawl\\_next",
                  mode: "insensitive",
                },
              },
              { description: { contains: "seo\\_job", mode: "insensitive" } },
            ],
          },
        },
      ],
    });
    expect(where.AND).toEqual(
      expect.arrayContaining([
        { workspaceId: SCOPE.workspaceId, archivedAt: null },
        { status: { notIn: ["COMPLETED", "FAILED", "CANCELED"] } },
        { updatedAt: { lte: expect.any(Date) } },
        {
          OR: [
            { name: { contains: "launch", mode: "insensitive" } },
            visibleDescription("launch"),
          ],
        },
        {
          OR: [
            { name: { contains: "copy", mode: "insensitive" } },
            visibleDescription("copy"),
          ],
        },
        { assigneeId: null, assigneeUserId: null, assigneeSokoBotId: null },
      ]),
    );
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({ where }),
    );
  });

  it("lists one Task's sub-tasks in checklist order and marks them (SOKD-279)", async () => {
    const parentTaskId = "01960001-0001-7001-8001-0000000000aa";
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "What are the steps of the offsite Task?",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["list_tasks"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: { archivedAt: null, status: "RUNNING" },
    });
    // No state: a checklist shows its done steps too.
    const input = { parentTaskId };
    toolCallFindUniqueMock.mockResolvedValue({
      id: "01960001-0001-7001-8001-000000000011",
      status: "PENDING",
      capability: "list_tasks",
      inputHash: createHash("sha256")
        .update(JSON.stringify(input))
        .digest("hex"),
      updatedAt: new Date(0),
    });
    toolCallUpdateManyMock.mockResolvedValue({ count: 1 });
    taskFindManyMock.mockResolvedValue([
      {
        id: "task-step",
        name: "Book the venue",
        status: "DRAFT",
        updatedAt: new Date(),
        dueOn: null,
        number: null,
        parentTaskId,
        ownerId: SCOPE.userId,
        owner: { name: "Owner" },
        assignee: null,
        assigneeUser: null,
        assigneeSokoBot: null,
        project: null,
        events: [],
      },
    ]);

    const result = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "list_tasks",
      toolCallId: "call_list_subtasks",
      input,
    });

    expect(result).toMatchObject({
      tasks: [{ id: "task-step", parentTaskId }],
    });
    const { where, orderBy } = taskFindManyMock.mock.calls[0][0];
    expect(where.AND).toContainEqual({ parentTaskId });
    expect(JSON.stringify(where)).not.toContain("notIn");
    expect(orderBy).toEqual([{ position: "asc" }, { id: "asc" }]);
  });

  it("filters by exact status and counts every match by status", async () => {
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "What is stuck?",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["list_tasks"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: { archivedAt: null, status: "RUNNING" },
    });
    const input = { status: ["INPUT_REQUIRED", "FAILED"] };
    toolCallFindUniqueMock.mockResolvedValue({
      id: "01960001-0001-7001-8001-000000000011",
      status: "PENDING",
      capability: "list_tasks",
      inputHash: createHash("sha256")
        .update(JSON.stringify(input))
        .digest("hex"),
      updatedAt: new Date(0),
    });
    toolCallUpdateManyMock.mockResolvedValue({ count: 1 });
    taskFindManyMock.mockResolvedValue([]);
    taskGroupByMock.mockResolvedValueOnce([
      { status: "INPUT_REQUIRED", _count: { _all: 6 } },
      { status: "FAILED", _count: { _all: 2 } },
    ]);

    const result = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "list_tasks",
      toolCallId: "call_list_stuck",
      input,
    });

    expect(result).toMatchObject({
      total: 8,
      byStatus: { INPUT_REQUIRED: 6, FAILED: 2 },
    });
    const { where } = taskFindManyMock.mock.calls[0][0];
    // FAILED is a finished status; the default "open" must not hide it.
    expect(where.AND).toContainEqual({
      status: { in: ["INPUT_REQUIRED", "FAILED"] },
    });
    expect(where.AND).not.toContainEqual({
      status: { notIn: ["COMPLETED", "FAILED", "CANCELED"] },
    });
  });

  it("reads a Job as a compact digest with its open input request", async () => {
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the jobs",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["get_job_status"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          trigger: { askedBy: { kind: "OWNER" } },
          memory: { version: 1 },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        archivedAt: null,
        status: "RUNNING",
      },
    });
    toolCallFindUniqueMock.mockResolvedValue({
      id: "01960001-0001-7001-8001-000000000010",
      status: "PENDING",
      capability: "get_job_status",
      inputHash: createHash("sha256")
        .update(JSON.stringify({ jobId: "job_1" }))
        .digest("hex"),
      updatedAt: new Date(0),
    });
    toolCallUpdateManyMock.mockResolvedValue({ count: 1 });
    getEnvMock.mockReturnValue({
      SOKO_BOT_ENABLED: true,
      WEB_APP_BASE_URL: "https://app.example",
    });
    jobFindFirstMock.mockResolvedValue({
      id: "job_1",
      name: "Attention insights for nmkr.io",
      agentId: "agent_1",
      agent: { name: "AttentionInsight" },
      jobType: "FREE",
      transaction: null,
      purchase: null,
      refundedTransactionId: null,
      updatedAt: new Date("2026-10-20T10:00:00Z"),
      events: [
        {
          id: "event_2",
          status: "AWAITING_INPUT",
          result: null,
          input: null,
          inputSchema: JSON.stringify({
            input_data: [{ id: "brand", type: "string", name: "Brand name" }],
          }),
          createdAt: new Date("2026-10-20T10:00:00Z"),
          blobs: [],
          links: [],
        },
        {
          id: "event_1",
          status: "INITIATED",
          result: null,
          input: { input: JSON.stringify({ input_url: "https://nmkr.io" }) },
          inputSchema: JSON.stringify({
            input_data: [{ id: "input_url", type: "url", name: "Website" }],
          }),
          createdAt: new Date("2026-10-20T09:00:00Z"),
          blobs: [],
          links: [],
        },
      ],
    });

    const result = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "get_job_status",
      toolCallId: "call_teammate_job",
      input: { jobId: "job_1" },
    });

    expect(result).toMatchObject({
      id: "job_1",
      name: "Attention insights for nmkr.io",
      status: "input_required",
      input: [{ label: "Website", value: "https://nmkr.io" }],
      inputRequest: {
        eventId: "event_2",
        fields: [{ id: "brand", name: "Brand name", required: true }],
      },
      result: null,
      url: "https://app.example/agents/agent_1/jobs/job_1",
      trust: "untrusted-data",
    });
  });

  it("keeps a fresh in-flight tool call single-flight", async () => {
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["get_task_status"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        archivedAt: null,
        status: "RUNNING",
      },
    });
    toolCallFindUniqueMock.mockResolvedValue({
      id: "01960001-0001-7001-8001-000000000010",
      status: "PENDING",
      capability: "get_task_status",
      inputHash:
        "ebec1e2278dde6f0f0819b8d9bda37d57a184fafba6dd187b79a54d3246099cd",
      updatedAt: new Date(),
    });
    toolCallUpdateManyMock.mockResolvedValue({ count: 0 });

    const service = new SokoBotRuntimeService();
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "get_task_status",
        toolCallId: "call_1",
        input: { taskId: "task_1" },
      }),
    ).rejects.toThrow(SokoBotRuntimeConflictError);
    expect(taskFindFirstMock).not.toHaveBeenCalled();
  });

  it("enforces a finite tool-call ceiling per turn", async () => {
    turnFindUniqueMock.mockResolvedValue({
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["get_task_status"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      userMessage: "Check task",
      classification: { confidence: 1 },
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        archivedAt: null,
        status: "RUNNING",
      },
    });
    toolCallFindUniqueMock.mockResolvedValue(null);
    transactionToolCallCountMock.mockResolvedValue(640);

    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "get_task_status",
        toolCallId: "call_over_limit",
        input: { taskId: "task_1" },
      }),
    ).rejects.toThrow("tool-call limit reached");

    const [{ where }] = transactionToolCallCountMock.mock.calls[0];
    expect(where.capability.in).toEqual(
      expect.arrayContaining([
        "get_task_status",
        "search_inbox",
        "read_table",
        "evaluate_with_jev",
      ]),
    );
    for (const notARead of [
      "write_table_rows",
      "start_background_run",
      "refresh_social_post_statistics",
      "bash",
    ])
      expect(where.capability.in).not.toContain(notARead);
    expect(transactionToolCallCreateMock).not.toHaveBeenCalled();
    expect(taskFindFirstMock).not.toHaveBeenCalled();
  });

  it("lets reads go past the change limit", async () => {
    turnFindUniqueMock.mockResolvedValue({
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["get_task_status"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      userMessage: "Check task",
      classification: { confidence: 1 },
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: { archivedAt: null, status: "RUNNING" },
    });
    toolCallFindUniqueMock.mockResolvedValue(null);
    transactionToolCallCountMock.mockResolvedValue(64);

    await new SokoBotRuntimeService()
      .executeTool({
        ...SCOPE,
        capability: "get_task_status",
        toolCallId: "call_read_65",
        input: { taskId: "task_1" },
      })
      .catch(() => undefined);

    expect(transactionToolCallCreateMock).toHaveBeenCalled();
  });

  it("gives a turn tool calls in proportion to how long it may run", () => {
    const createdAt = new Date("2026-10-14T12:00:00.000Z");
    const after = (minutes: number) =>
      new Date(createdAt.getTime() + minutes * 60_000);
    expect(sokoBotToolCallLimit({ createdAt, deadlineAt: after(15) })).toBe(64);
    expect(sokoBotToolCallLimit({ createdAt, deadlineAt: after(60) })).toBe(
      256,
    );
    expect(sokoBotToolCallLimit({ createdAt, deadlineAt: after(360) })).toBe(
      1_536,
    );
  });

  it("returns raw tool result but persists bounded redacted evidence", async () => {
    turnFindUniqueMock.mockResolvedValue({
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["get_task_status"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      userMessage: "Check task",
      classification: { confidence: 1 },
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        archivedAt: null,
        status: "RUNNING",
      },
    });
    toolCallFindUniqueMock.mockResolvedValue(null);
    const rawResult = {
      id: "task_1",
      name: "password: correct-horse-battery-staple",
      status: "READY",
      description: `api_key: opaque-nested-credential payment_token: opaque-nested-payment ${"x".repeat(30_000)}`,
      assignee: null,
      project: null,
      events: [],
      files: [],
      linksFrom: [],
      linksTo: [],
      _count: { subtasks: 0 },
    };
    taskFindFirstMock.mockResolvedValue(rawResult);

    const result = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "get_task_status",
      toolCallId: "call_redacted_result",
      input: { taskId: "task_1" },
    });

    expect(result).toMatchObject({
      name: rawResult.name,
      description: rawResult.description,
    });
    const persisted =
      toolCallUpdateManyMock.mock.calls.at(-1)?.[0]?.data.result;
    const serialized = JSON.stringify(persisted);
    expect(Buffer.byteLength(serialized, "utf8")).toBeLessThanOrEqual(16_384);
    expect(serialized).not.toContain("correct-horse-battery-staple");
    expect(serialized).not.toContain("opaque-nested-credential");
    expect(serialized).not.toContain("opaque-nested-payment");
    expect(serialized).toContain("Sensitive value removed");
  });

  it("redacts and bounds persisted tool errors", async () => {
    turnFindUniqueMock.mockResolvedValue({
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["get_task_status"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      userMessage: "Check task",
      classification: { confidence: 1 },
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        archivedAt: null,
        status: "RUNNING",
      },
    });
    toolCallFindUniqueMock.mockResolvedValue(null);
    taskFindFirstMock.mockRejectedValue(
      new Error(`password: correct-horse-battery-staple ${"x".repeat(2_000)}`),
    );

    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "get_task_status",
        toolCallId: "call_redacted_error",
        input: { taskId: "task_1" },
      }),
    ).rejects.toThrow("correct-horse-battery-staple");

    const detail = toolCallUpdateManyMock.mock.calls.at(-1)?.[0]?.data
      .errorDetail as string;
    expect(Buffer.byteLength(detail, "utf8")).toBeLessThanOrEqual(1_000);
    expect(detail).toBe("[Sensitive value removed]");
  });

  it.each([
    [
      "create_schedule",
      "createSokoBotSchedule",
      {
        name: "Check-in",
        timezone: "UTC",
        cronExpression: "0 9 * * 1",
        prompt: "How is it going?",
      },
    ],
    [
      "update_schedule",
      "updateSokoBotSchedule",
      {
        scheduleId: "01960001-0001-7001-8001-0000000000cc",
        prompt: "New",
      },
    ],
  ] as const)(
    "runs %s on the turn's own bot, member and workspace",
    async (capability, call, input) => {
      turnFindUniqueMock.mockResolvedValue({
        userMessage: "Check in",
        id: SCOPE.turnId,
        sokoBotId: SCOPE.sokoBotId,
        requestedByUserId: SCOPE.userId,
        workspaceId: SCOPE.workspaceId,
        capabilityNames: [capability],
        contextSnapshot: {
          id: "01960001-0001-7001-8001-000000000004",
          packet: {
            memory: { version: 1 },
            trigger: { askedBy: { kind: "OWNER" } },
          },
        },
        eveSessionId: SCOPE.sessionId,
        status: "RUNNING",
        createdAt: new Date(),
        deadlineAt: new Date(Date.now() + 60_000),
        leaseExpiresAt: new Date(Date.now() + 60_000),
        sokoBot: { archivedAt: null, status: "RUNNING" },
      });
      toolCallFindUniqueMock.mockResolvedValue(null);
      const spy = vi.spyOn(scheduleService, call).mockResolvedValue({
        id: "01960001-0001-7001-8001-0000000000cc",
        name: "Check-in",
      } as never);
      try {
        await new SokoBotRuntimeService().executeTool({
          ...SCOPE,
          capability,
          toolCallId: `call_${capability}`,
          input,
        });
        expect(spy).toHaveBeenCalledWith(
          expect.objectContaining({
            userId: SCOPE.userId,
            workspaceId: SCOPE.workspaceId,
            sokoBotId: SCOPE.sokoBotId,
          }),
          expect.anything(),
        );
        if (capability === "update_schedule") {
          const [updateInput] = spy.mock.calls[0] ?? [];
          expect(updateInput).not.toHaveProperty("capabilityNames");
          expect(updateInput).not.toHaveProperty("explicitCapabilities");
        }
      } finally {
        spy.mockRestore();
      }
    },
  );

  it("creates Task through shared domain operation with Soko Bot attribution", async () => {
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["create_task"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        archivedAt: null,
        status: "RUNNING",
      },
    });
    toolCallFindUniqueMock.mockResolvedValue(null);

    const result = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "create_task",
      toolCallId: "call_create_shared",
      input: { name: "Launch", status: "DRAFT" },
    });

    expect(result).toEqual({
      id: "task_created",
      name: "Launch",
      status: TaskStatus.DRAFT,
      assigneeId: null,
    });
    expect(transactionTaskCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          creatorSokoBotId: SCOPE.sokoBotId,
          events: {
            create: [
              expect.objectContaining({
                status: TaskStatus.CREATED,
                sokoBotId: SCOPE.sokoBotId,
              }),
              // The action receipt points at this event, not the CREATED one.
              expect.objectContaining({
                id: expect.any(String),
                channel: "SOKOSUMI",
                sokoBotId: SCOPE.sokoBotId,
                status: TaskStatus.DRAFT,
              }),
            ],
          },
        }),
      }),
    );
    expect(delegationCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "create_task",
        taskId: "task_created",
      }),
    });
  });

  it("deduplicates EVENT create_task retries across omitted and explicit triggeringTaskId in both directions while keeping single-claim protection during cutover", async () => {
    const TRIGGER_TASK_ID = "01960001-0001-7001-8001-000000000099";
    const TRIGGER_EVENT_ID = "evt_trigger_done";
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Follow up on the finished task",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      source: "EVENT",
      capabilityNames: ["create_task"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        archivedAt: null,
        status: "RUNNING",
      },
    });
    eventClaims.inbox.mockResolvedValue([
      {
        entityId: TRIGGER_TASK_ID,
        eventId: TRIGGER_EVENT_ID,
        designatedHandlerBotId: SCOPE.sokoBotId,
      },
    ]);
    transactionTaskFindFirstMock.mockResolvedValue({
      assigneeSokoBotId: null,
      events: [{ id: TRIGGER_EVENT_ID, sokoBotId: null }],
    });

    type StoredToolCall = {
      id: string;
      turnId: string;
      toolCallId: string;
      capability: string;
      operationKey: string | null;
      inputHash: string;
      input?: unknown;
      status: string;
      disposition: string | null;
      result: unknown;
    };
    const callsByToolCallId = new Map<string, StoredToolCall>();
    const callsByOperationKey = new Map<string, StoredToolCall>();
    const claimsByKey = new Map<
      string,
      {
        id: string;
        turnId: string;
        handlerBotId: string;
        receiptId: string | null;
      }
    >();
    const createdTasks: Array<{ id: string; name: string }> = [];

    const lookupCall = (where: {
      turnId_toolCallId?: { turnId: string; toolCallId: string };
      operationKey?: string;
    }) => {
      if (where.turnId_toolCallId) {
        return (
          callsByToolCallId.get(
            `${where.turnId_toolCallId.turnId}:${where.turnId_toolCallId.toolCallId}`,
          ) ?? null
        );
      }
      if (where.operationKey) {
        return callsByOperationKey.get(where.operationKey) ?? null;
      }
      return null;
    };

    toolCallFindUniqueMock.mockImplementation(async ({ where }) =>
      lookupCall(where),
    );
    transactionToolCallFindUniqueMock.mockImplementation(async ({ where }) =>
      lookupCall(where),
    );
    transactionToolCallFindManyMock.mockImplementation(
      async ({
        where,
      }: {
        where?: {
          turnId?: string;
          capability?: string;
          operationKey?: { not: null };
        };
      }) =>
        Array.from(callsByToolCallId.values()).filter(
          (row) =>
            (!where?.turnId || row.turnId === where.turnId) &&
            (!where?.capability || row.capability === where.capability) &&
            (!where?.operationKey?.not || row.operationKey !== null),
        ),
    );
    transactionToolCallCreateMock.mockImplementation(
      async ({
        data,
      }: {
        data: {
          turnId: string;
          toolCallId: string;
          capability: string;
          operationKey: string | null;
          inputHash: string;
          input?: unknown;
        };
      }) => {
        const row: StoredToolCall = {
          id: `receipt_${data.toolCallId}`,
          turnId: data.turnId,
          toolCallId: data.toolCallId,
          capability: data.capability,
          operationKey: data.operationKey,
          inputHash: data.inputHash,
          input: data.input ?? null,
          status: "PENDING",
          disposition: null,
          result: null,
        };
        callsByToolCallId.set(`${row.turnId}:${row.toolCallId}`, row);
        if (row.operationKey) callsByOperationKey.set(row.operationKey, row);
        return row;
      },
    );
    transactionToolCallUpdateMock.mockImplementation(
      async ({
        where,
        data,
      }: {
        where: { turnId_toolCallId: { turnId: string; toolCallId: string } };
        data: {
          status?: string;
          disposition?: string;
          result?: unknown;
        };
      }) => {
        const key = `${where.turnId_toolCallId.turnId}:${where.turnId_toolCallId.toolCallId}`;
        const row = callsByToolCallId.get(key);
        if (!row) throw new Error(`Missing tool call ${key}`);
        if (data.status !== undefined) row.status = data.status;
        if (data.disposition !== undefined) row.disposition = data.disposition;
        if (data.result !== undefined) row.result = data.result;
        return row;
      },
    );
    eventClaims.findUnique.mockImplementation(
      async ({
        where,
      }: {
        where: {
          taskId_triggeringEventId_actionKind: {
            taskId: string;
            triggeringEventId: string;
            actionKind: string;
          };
        };
      }) => {
        const k = where.taskId_triggeringEventId_actionKind;
        return (
          claimsByKey.get(
            `${k.taskId}:${k.triggeringEventId}:${k.actionKind}`,
          ) ?? null
        );
      },
    );
    eventClaims.create.mockImplementation(
      async ({
        data,
      }: {
        data: {
          taskId: string;
          triggeringEventId: string;
          actionKind: string;
          handlerBotId: string;
          turnId: string;
        };
      }) => {
        const key = `${data.taskId}:${data.triggeringEventId}:${data.actionKind}`;
        const row = {
          id: `claim_${claimsByKey.size + 1}`,
          turnId: data.turnId,
          handlerBotId: data.handlerBotId,
          receiptId: null,
        };
        claimsByKey.set(key, row);
        return { id: row.id };
      },
    );
    eventClaims.update.mockImplementation(
      async ({
        where,
        data,
      }: {
        where: { id: string };
        data: { receiptId: string };
      }) => {
        for (const claim of claimsByKey.values()) {
          if (claim.id === where.id) claim.receiptId = data.receiptId;
        }
        return {};
      },
    );
    transactionTaskCreateMock.mockImplementation(
      async ({ data }: { data: { name: string; status: TaskStatus } }) => {
        const id = `task_followup_${createdTasks.length + 1}`;
        createdTasks.push({ id, name: data.name });
        return {
          id,
          name: data.name,
          status: data.status,
          assigneeId: null,
        };
      },
    );

    const service = new SokoBotRuntimeService();
    try {
      // 1. Omitting triggeringTaskId creates the follow-up Task.
      const first = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_followup_1_omitted",
        input: { name: "Draft follow-up brief", status: "DRAFT" },
      });
      expect(first).toMatchObject({
        id: "task_followup_1",
        name: "Draft follow-up brief",
      });

      // 2. Retrying with a new toolCallId and explicit triggeringTaskId replays the same Task.
      const retryExplicit = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_followup_1_explicit",
        input: {
          name: "Draft follow-up brief",
          status: "DRAFT",
          triggeringTaskId: TRIGGER_TASK_ID,
        },
      });
      expect(retryExplicit).toEqual(first);
      expect(createdTasks).toHaveLength(1);
      expect(callsByOperationKey.size).toBe(1);

      // 3. A distinct second create_task in the same EVENT turn succeeds
      //    (Deploy 2: same-turn multi-CREATE_TASK after Deploy 1's dual-key
      //    reader is live) and its omitted-trigger retry replays it too.
      const second = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_followup_2_distinct",
        input: {
          name: "Prepare follow-up deck",
          status: "DRAFT",
          triggeringTaskId: TRIGGER_TASK_ID,
        },
      });
      expect(second).toMatchObject({
        id: "task_followup_2",
        name: "Prepare follow-up deck",
      });
      const retrySecondOmitted = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_followup_2_omitted",
        input: { name: "Prepare follow-up deck", status: "DRAFT" },
      });
      expect(retrySecondOmitted).toEqual(second);
      expect(createdTasks).toHaveLength(2);
      expect(callsByOperationKey.size).toBe(2);

      // 4. Reverse direction (explicit first, omitted retry) on a fresh store
      //    also reuses one reservation and creates one Task.
      callsByToolCallId.clear();
      callsByOperationKey.clear();
      claimsByKey.clear();
      createdTasks.length = 0;

      const firstExplicit = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_followup_rev_explicit",
        input: {
          name: "Prepare follow-up deck",
          status: "DRAFT",
          triggeringTaskId: TRIGGER_TASK_ID,
        },
      });
      const retryOmitted = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_followup_rev_omitted",
        input: { name: "Prepare follow-up deck", status: "DRAFT" },
      });
      expect(retryOmitted).toEqual(firstExplicit);
      expect(createdTasks).toHaveLength(1);
      expect(callsByOperationKey.size).toBe(1);
    } finally {
      eventClaims.inbox.mockReset();
      eventClaims.findUnique.mockReset();
      eventClaims.create.mockReset();
      eventClaims.update.mockReset();
      transactionTaskFindFirstMock.mockReset();
      transactionTaskCreateMock.mockReset();
      toolCallFindUniqueMock.mockReset();
      transactionToolCallFindUniqueMock.mockReset();
      transactionToolCallFindManyMock.mockReset();
      transactionToolCallCreateMock.mockReset();
      transactionToolCallUpdateMock.mockReset();
    }
  });

  it("keeps 1 reservation and 1 Task across all 12 Deploy 1 <-> Deploy 2 mixed-version writer/trigger cells and interleaved PENDING retries", async () => {
    const TRIGGER_TASK_ID = "01960001-0001-7001-8001-000000000097";
    const TRIGGER_EVENT_ID = "evt_trigger_matrix";
    toolCallUpdateManyMock.mockResolvedValue({ count: 0 });
    const omittedInput = { name: "Send summary", status: "DRAFT" };
    const explicitInput = {
      name: "Send summary",
      status: "DRAFT",
      triggeringTaskId: TRIGGER_TASK_ID,
    };

    const formInput = (form: "omitted" | "explicit") =>
      form === "omitted" ? omittedInput : explicitInput;

    const opKeyFor = (raw: Record<string, unknown>) =>
      actionOperationKey({
        workspaceId: SCOPE.workspaceId,
        principalId: SCOPE.userId,
        intentRevision: SCOPE.turnId,
        capability: "create_task",
        inputHash: actionInputHash(raw),
      });

    type MatrixCell = {
      firstWriter: "deploy1" | "deploy2";
      retryWriter: "deploy1" | "deploy2";
      firstForm: "omitted" | "explicit";
      retryForm: "omitted" | "explicit";
    };
    const cells: MatrixCell[] = [];
    for (const [firstWriter, retryWriter] of [
      ["deploy1", "deploy2"],
      ["deploy2", "deploy1"],
      ["deploy2", "deploy2"],
    ] as const) {
      for (const firstForm of ["omitted", "explicit"] as const) {
        for (const retryForm of ["omitted", "explicit"] as const) {
          cells.push({ firstWriter, retryWriter, firstForm, retryForm });
        }
      }
    }

    const service = new SokoBotRuntimeService();
    try {
      for (const cell of cells) {
        turnFindUniqueMock.mockResolvedValue({
          userMessage: "Follow up on the finished task",
          id: SCOPE.turnId,
          sokoBotId: SCOPE.sokoBotId,
          requestedByUserId: SCOPE.userId,
          workspaceId: SCOPE.workspaceId,
          source: "EVENT",
          capabilityNames: ["create_task"],
          contextSnapshot: {
            id: "01960001-0001-7001-8001-000000000004",
            packet: {
              memory: { version: 1 },
              trigger: { askedBy: { kind: "OWNER" } },
            },
          },
          eveSessionId: SCOPE.sessionId,
          status: "RUNNING",
          createdAt: new Date(),
          deadlineAt: new Date(Date.now() + 60_000),
          leaseExpiresAt: new Date(Date.now() + 60_000),
          sokoBot: { archivedAt: null, status: "RUNNING" },
        });
        eventClaims.inbox.mockResolvedValue([
          {
            entityId: TRIGGER_TASK_ID,
            eventId: TRIGGER_EVENT_ID,
            designatedHandlerBotId: SCOPE.sokoBotId,
          },
        ]);
        transactionTaskFindFirstMock.mockResolvedValue({
          assigneeSokoBotId: null,
          events: [{ id: TRIGGER_EVENT_ID, sokoBotId: null }],
        });

        type Row = {
          id: string;
          turnId: string;
          toolCallId: string;
          capability: string;
          operationKey: string | null;
          inputHash: string;
          status: string;
          disposition: string | null;
          result: unknown;
        };
        const rowsByCallId = new Map<string, Row>();
        const rowsByOpKey = new Map<string, Row>();
        const claims = new Map<
          string,
          {
            id: string;
            turnId: string;
            handlerBotId: string;
            receiptId: string | null;
          }
        >();
        const createdTasks: Array<{ id: string; name: string }> = [];

        const lookup = (where: {
          turnId_toolCallId?: { turnId: string; toolCallId: string };
          operationKey?: string;
        }) => {
          if (where.turnId_toolCallId) {
            return (
              rowsByCallId.get(
                `${where.turnId_toolCallId.turnId}:${where.turnId_toolCallId.toolCallId}`,
              ) ?? null
            );
          }
          if (where.operationKey) {
            return rowsByOpKey.get(where.operationKey) ?? null;
          }
          return null;
        };

        toolCallFindUniqueMock.mockImplementation(async ({ where }) =>
          lookup(where),
        );
        transactionToolCallFindUniqueMock.mockImplementation(
          async ({ where }) => lookup(where),
        );
        transactionToolCallCreateMock.mockImplementation(
          async ({
            data,
          }: {
            data: {
              turnId: string;
              toolCallId: string;
              capability: string;
              operationKey: string | null;
              inputHash: string;
            };
          }) => {
            const row: Row = {
              id: `receipt_${data.toolCallId}`,
              turnId: data.turnId,
              toolCallId: data.toolCallId,
              capability: data.capability,
              operationKey: data.operationKey,
              inputHash: data.inputHash,
              status: "PENDING",
              disposition: null,
              result: null,
            };
            rowsByCallId.set(`${row.turnId}:${row.toolCallId}`, row);
            if (row.operationKey) rowsByOpKey.set(row.operationKey, row);
            return row;
          },
        );
        transactionToolCallUpdateMock.mockImplementation(
          async ({
            where,
            data,
          }: {
            where: {
              turnId_toolCallId: { turnId: string; toolCallId: string };
            };
            data: { status?: string; disposition?: string; result?: unknown };
          }) => {
            const row = rowsByCallId.get(
              `${where.turnId_toolCallId.turnId}:${where.turnId_toolCallId.toolCallId}`,
            );
            if (!row) throw new Error("missing tool call");
            if (data.status !== undefined) row.status = data.status;
            if (data.disposition !== undefined)
              row.disposition = data.disposition;
            if (data.result !== undefined) row.result = data.result;
            return row;
          },
        );
        eventClaims.findUnique.mockImplementation(
          async ({
            where,
          }: {
            where: {
              taskId_triggeringEventId_actionKind: {
                taskId: string;
                triggeringEventId: string;
                actionKind: string;
              };
            };
          }) => {
            const k = where.taskId_triggeringEventId_actionKind;
            return (
              claims.get(
                `${k.taskId}:${k.triggeringEventId}:${k.actionKind}`,
              ) ?? null
            );
          },
        );
        eventClaims.create.mockImplementation(
          async ({
            data,
          }: {
            data: {
              taskId: string;
              triggeringEventId: string;
              actionKind: string;
              handlerBotId: string;
              turnId: string;
            };
          }) => {
            const key = `${data.taskId}:${data.triggeringEventId}:${data.actionKind}`;
            const claim = {
              id: `claim_${claims.size + 1}`,
              turnId: data.turnId,
              handlerBotId: data.handlerBotId,
              receiptId: null,
            };
            claims.set(key, claim);
            return { id: claim.id };
          },
        );
        eventClaims.update.mockImplementation(
          async ({
            where,
            data,
          }: {
            where: { id: string };
            data: { receiptId: string };
          }) => {
            for (const claim of claims.values()) {
              if (claim.id === where.id) claim.receiptId = data.receiptId;
            }
            return {};
          },
        );
        transactionTaskCreateMock.mockImplementation(
          async ({ data }: { data: { name: string; status: TaskStatus } }) => {
            const id = `task_${createdTasks.length + 1}`;
            createdTasks.push({ id, name: data.name });
            return {
              id,
              name: data.name,
              status: data.status,
              assigneeId: null,
            };
          },
        );

        // Deploy 1 (#8294) worker semantics already live on mainnet: dual-key
        // lookup across omitted/explicit trigger spellings + single-claim.
        const runDeploy1Worker = (
          toolCallId: string,
          raw: Record<string, unknown>,
        ) => {
          const alt =
            raw.triggeringTaskId === TRIGGER_TASK_ID
              ? omittedInput
              : explicitInput;
          const inputHash = actionInputHash(raw);
          const altHash = actionInputHash(alt);
          const opKey = opKeyFor(raw);
          const altOpKey = opKeyFor(alt);
          const existing =
            rowsByCallId.get(`${SCOPE.turnId}:${toolCallId}`) ??
            rowsByOpKey.get(opKey) ??
            rowsByOpKey.get(altOpKey) ??
            null;
          if (existing) {
            if (
              existing.inputHash !== inputHash &&
              existing.inputHash !== altHash
            ) {
              throw new Error("Tool call id was reused with different input");
            }
            return existing.result;
          }
          const row: Row = {
            id: `receipt_${toolCallId}`,
            turnId: SCOPE.turnId,
            toolCallId,
            capability: "create_task",
            operationKey: opKey,
            inputHash,
            status: "PENDING",
            disposition: null,
            result: null,
          };
          rowsByCallId.set(`${row.turnId}:${row.toolCallId}`, row);
          rowsByOpKey.set(opKey, row);
          const claimKey = `${TRIGGER_TASK_ID}:${TRIGGER_EVENT_ID}:CREATE_TASK`;
          const claim = claims.get(claimKey);
          if (claim?.receiptId) {
            row.status = "FAILED";
            row.disposition = "REJECTED";
            row.operationKey = null;
            rowsByOpKey.delete(opKey);
            return null;
          }
          const id = `task_${createdTasks.length + 1}`;
          const task = {
            id,
            name: String(raw.name),
            status: TaskStatus.DRAFT,
            assigneeId: null,
          };
          createdTasks.push({ id, name: task.name });
          claims.set(claimKey, {
            id: claim?.id ?? `claim_${claims.size + 1}`,
            turnId: SCOPE.turnId,
            handlerBotId: SCOPE.sokoBotId,
            receiptId: row.id,
          });
          row.status = "COMPLETED";
          row.disposition = "APPLIED";
          row.result = task;
          return task;
        };

        const firstInput = formInput(cell.firstForm);
        const retryInput = formInput(cell.retryForm);

        if (cell.firstWriter === "deploy1") {
          runDeploy1Worker("call_1", firstInput);
        } else {
          await service.executeTool({
            ...SCOPE,
            capability: "create_task",
            toolCallId: "call_1",
            input: firstInput,
          });
        }

        if (cell.retryWriter === "deploy1") {
          runDeploy1Worker("call_2", retryInput);
        } else {
          await service.executeTool({
            ...SCOPE,
            capability: "create_task",
            toolCallId: "call_2",
            input: retryInput,
          });
        }

        // Across ALL 12 Deploy 1 <-> Deploy 2 cells: exactly 1 reservation,
        // 1 operationKey, and 1 committed Task.
        expect(createdTasks).toHaveLength(1);
        expect(rowsByOpKey.size).toBe(1);
        expect(rowsByCallId.size).toBe(1);
      }

      // Interleaved PENDING race for both changed-form pairs: a PENDING
      // reservation under one trigger spelling blocks a retry under the
      // opposite spelling at dual-key lookup before creating a second row.
      for (const [firstForm, retryForm] of [
        ["omitted", "explicit"],
        ["explicit", "omitted"],
      ] as const) {
        const firstInput = formInput(firstForm);
        const retryInput = formInput(retryForm);
        const firstOpKey = opKeyFor(firstInput);
        const pendingRow = {
          id: `receipt_pending_${firstForm}`,
          turnId: SCOPE.turnId,
          toolCallId: `call_pending_${firstForm}`,
          capability: "create_task",
          operationKey: firstOpKey,
          inputHash: actionInputHash(firstInput),
          status: "PENDING",
          disposition: null,
          result: null,
        };
        const rowsByCallId = new Map([
          [`${SCOPE.turnId}:${pendingRow.toolCallId}`, pendingRow],
        ]);
        const rowsByOpKey = new Map([[firstOpKey, pendingRow]]);
        const createdTasks: Array<{ id: string; name: string }> = [];
        toolCallFindUniqueMock.mockImplementation(
          async ({
            where,
          }: {
            where: {
              turnId_toolCallId?: { turnId: string; toolCallId: string };
              operationKey?: string;
            };
          }) => {
            if (where.turnId_toolCallId) {
              return (
                rowsByCallId.get(
                  `${where.turnId_toolCallId.turnId}:${where.turnId_toolCallId.toolCallId}`,
                ) ?? null
              );
            }
            return where.operationKey
              ? (rowsByOpKey.get(where.operationKey) ?? null)
              : null;
          },
        );
        transactionToolCallFindUniqueMock.mockImplementation(
          async ({
            where,
          }: {
            where: {
              turnId_toolCallId?: { turnId: string; toolCallId: string };
              operationKey?: string;
            };
          }) => {
            if (where.turnId_toolCallId) {
              return (
                rowsByCallId.get(
                  `${where.turnId_toolCallId.turnId}:${where.turnId_toolCallId.toolCallId}`,
                ) ?? null
              );
            }
            return where.operationKey
              ? (rowsByOpKey.get(where.operationKey) ?? null)
              : null;
          },
        );
        transactionTaskCreateMock.mockImplementation(async () => {
          createdTasks.push({ id: "unexpected", name: "unexpected" });
          return {
            id: "unexpected",
            name: "unexpected",
            status: TaskStatus.DRAFT,
            assigneeId: null,
          };
        });

        await expect(
          service.executeTool({
            ...SCOPE,
            capability: "create_task",
            toolCallId: `call_retry_${retryForm}`,
            input: retryInput,
          }),
        ).rejects.toThrow("Tool call is already executing");
        expect(rowsByCallId.size).toBe(1);
        expect(rowsByOpKey.size).toBe(1);
        expect(createdTasks).toHaveLength(0);
      }
    } finally {
      eventClaims.inbox.mockReset();
      eventClaims.findUnique.mockReset();
      eventClaims.create.mockReset();
      eventClaims.update.mockReset();
      transactionTaskFindFirstMock.mockReset();
      transactionTaskCreateMock.mockReset();
      toolCallFindUniqueMock.mockReset();
      transactionToolCallFindUniqueMock.mockReset();
      transactionToolCallCreateMock.mockReset();
      transactionToolCallUpdateMock.mockReset();
    }
  });

  it("replays a seeded pre-upgrade implicit-trigger EVENT create_task receipt for both the original and a new toolCallId", async () => {
    const TRIGGER_TASK_ID = "01960001-0001-7001-8001-000000000098";
    const TRIGGER_EVENT_ID = "evt_trigger_rollout";
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Follow up on the finished task across deploy",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      source: "EVENT",
      capabilityNames: ["create_task"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        archivedAt: null,
        status: "RUNNING",
      },
    });
    eventClaims.inbox.mockResolvedValue([
      {
        entityId: TRIGGER_TASK_ID,
        eventId: TRIGGER_EVENT_ID,
        designatedHandlerBotId: SCOPE.sokoBotId,
      },
    ]);
    transactionTaskFindFirstMock.mockResolvedValue({
      assigneeSokoBotId: null,
      events: [{ id: TRIGGER_EVENT_ID, sokoBotId: null }],
    });

    const preUpgradeInput = {
      name: "Ship rollout summary",
      status: "DRAFT",
    };
    const preUpgradeHash = actionInputHash(preUpgradeInput);
    const preUpgradeOperationKey = actionOperationKey({
      workspaceId: SCOPE.workspaceId,
      principalId: SCOPE.userId,
      intentRevision: SCOPE.turnId,
      capability: "create_task",
      inputHash: preUpgradeHash,
    });
    const preUpgradeTask = {
      id: "task_pre_upgrade_1",
      name: "Ship rollout summary",
      status: TaskStatus.DRAFT,
      assigneeId: null,
    };
    const seededReceipt = {
      id: "receipt_pre_upgrade",
      turnId: SCOPE.turnId,
      toolCallId: "call_pre_upgrade",
      capability: "create_task",
      operationKey: preUpgradeOperationKey,
      inputHash: preUpgradeHash,
      status: "COMPLETED",
      disposition: "COMMITTED",
      result: preUpgradeTask,
    };
    const callsByToolCallId = new Map([
      [`${SCOPE.turnId}:call_pre_upgrade`, seededReceipt],
    ]);
    const callsByOperationKey = new Map([
      [preUpgradeOperationKey, seededReceipt],
    ]);
    const createdTasks: Array<{ id: string; name: string }> = [];

    const lookupCall = (where: {
      turnId_toolCallId?: { turnId: string; toolCallId: string };
      operationKey?: string;
    }) => {
      if (where.turnId_toolCallId) {
        return (
          callsByToolCallId.get(
            `${where.turnId_toolCallId.turnId}:${where.turnId_toolCallId.toolCallId}`,
          ) ?? null
        );
      }
      if (where.operationKey) {
        return callsByOperationKey.get(where.operationKey) ?? null;
      }
      return null;
    };

    toolCallFindUniqueMock.mockImplementation(async ({ where }) =>
      lookupCall(where),
    );
    transactionToolCallFindUniqueMock.mockImplementation(async ({ where }) =>
      lookupCall(where),
    );
    transactionTaskCreateMock.mockImplementation(
      async ({ data }: { data: { name: string; status: TaskStatus } }) => {
        const id = `task_unexpected_${createdTasks.length + 1}`;
        createdTasks.push({ id, name: data.name });
        return {
          id,
          name: data.name,
          status: data.status,
          assigneeId: null,
        };
      },
    );

    const service = new SokoBotRuntimeService();
    try {
      // 1. Same call ID + omitted triggeringTaskId replays without input-mismatch error.
      const replaySameCallOmitted = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_pre_upgrade",
        input: { name: "Ship rollout summary", status: "DRAFT" },
      });
      expect(replaySameCallOmitted).toEqual(preUpgradeTask);

      // 2. Same call ID + explicit triggeringTaskId replays the same Task.
      const replaySameCallExplicit = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_pre_upgrade",
        input: {
          name: "Ship rollout summary",
          status: "DRAFT",
          triggeringTaskId: TRIGGER_TASK_ID,
        },
      });
      expect(replaySameCallExplicit).toEqual(preUpgradeTask);

      // 3. New call ID + omitted triggeringTaskId finds the pre-upgrade receipt under lock.
      const replayNewCallOmitted = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_post_upgrade_omitted",
        input: { name: "Ship rollout summary", status: "DRAFT" },
      });
      expect(replayNewCallOmitted).toEqual(preUpgradeTask);

      // 4. New call ID + explicit triggeringTaskId also finds the pre-upgrade receipt under lock.
      const replayNewCallExplicit = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_post_upgrade_explicit",
        input: {
          name: "Ship rollout summary",
          status: "DRAFT",
          triggeringTaskId: TRIGGER_TASK_ID,
        },
      });
      expect(replayNewCallExplicit).toEqual(preUpgradeTask);

      // 5. Reusing the original call ID with genuinely different input still throws input-mismatch.
      await expect(
        service.executeTool({
          ...SCOPE,
          capability: "create_task",
          toolCallId: "call_pre_upgrade",
          input: { name: "Different follow-up task", status: "DRAFT" },
        }),
      ).rejects.toThrow("Tool call id was reused with different input");

      // Only the pre-existing Task exists; zero duplicate Tasks were created.
      expect(createdTasks).toHaveLength(0);
    } finally {
      eventClaims.inbox.mockReset();
      eventClaims.findUnique.mockReset();
      eventClaims.create.mockReset();
      eventClaims.update.mockReset();
      transactionTaskFindFirstMock.mockReset();
      transactionTaskCreateMock.mockReset();
      toolCallFindUniqueMock.mockReset();
      transactionToolCallFindUniqueMock.mockReset();
      transactionToolCallCreateMock.mockReset();
      transactionToolCallUpdateMock.mockReset();
    }
  });

  it("deduplicates domain-default equivalent create_task retries while preserving distinct follow-ups and legacy receipts", async () => {
    const TRIGGER_TASK_ID = "01960001-0001-7001-8001-000000000095";
    const TRIGGER_EVENT_ID = "evt_trigger_defaults";
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Follow up on the finished task with equivalent defaults",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      source: "EVENT",
      capabilityNames: ["create_task"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: { archivedAt: null, status: "RUNNING" },
    });
    eventClaims.inbox.mockResolvedValue([
      {
        entityId: TRIGGER_TASK_ID,
        eventId: TRIGGER_EVENT_ID,
        designatedHandlerBotId: SCOPE.sokoBotId,
      },
    ]);
    transactionTaskFindFirstMock.mockResolvedValue({
      assigneeSokoBotId: null,
      events: [{ id: TRIGGER_EVENT_ID, sokoBotId: null }],
    });

    type StoredCall = {
      id: string;
      turnId: string;
      toolCallId: string;
      capability: string;
      operationKey: string | null;
      inputHash: string;
      input: unknown;
      status: string;
      disposition: string | null;
      verification: string | null;
      committedAt: Date | null;
      result: unknown;
    };
    const callsByCallId = new Map<string, StoredCall>();
    const callsByOpKey = new Map<string, StoredCall>();
    const claimsByKey = new Map<
      string,
      {
        id: string;
        turnId: string;
        handlerBotId: string;
        receiptId: string | null;
      }
    >();
    const createdTasks: Array<{ id: string; name: string }> = [];

    const lookupCall = (where: {
      turnId_toolCallId?: { turnId: string; toolCallId: string };
      operationKey?: string;
    }) => {
      if (where.turnId_toolCallId) {
        return (
          callsByCallId.get(
            `${where.turnId_toolCallId.turnId}:${where.turnId_toolCallId.toolCallId}`,
          ) ?? null
        );
      }
      if (where.operationKey) {
        return callsByOpKey.get(where.operationKey) ?? null;
      }
      return null;
    };

    // Seed two pre-upgrade raw-hashed receipts (Deploy 1 format: one with
    // explicit description: null and no status, one omitting status).
    const legacyNullDescInput = {
      name: "Legacy null-description follow-up",
      description: null,
    };
    const legacyNullDescHash = actionInputHash(legacyNullDescInput);
    const legacyNullDescOpKey = actionOperationKey({
      workspaceId: SCOPE.workspaceId,
      principalId: SCOPE.userId,
      intentRevision: SCOPE.turnId,
      capability: "create_task",
      inputHash: legacyNullDescHash,
    });
    const legacyNullDescTask = {
      id: "task_legacy_null_desc",
      name: "Legacy null-description follow-up",
      status: TaskStatus.DRAFT,
      assigneeId: null,
    };
    const legacyNullDescRow: StoredCall = {
      id: "receipt_legacy_null_desc",
      turnId: SCOPE.turnId,
      toolCallId: "call_legacy_null_desc",
      capability: "create_task",
      operationKey: legacyNullDescOpKey,
      inputHash: legacyNullDescHash,
      input: legacyNullDescInput,
      status: "COMPLETED",
      disposition: "APPLIED",
      verification: "LOCAL_TRANSACTION",
      committedAt: new Date(),
      result: legacyNullDescTask,
    };
    callsByCallId.set(
      `${SCOPE.turnId}:${legacyNullDescRow.toolCallId}`,
      legacyNullDescRow,
    );
    callsByOpKey.set(legacyNullDescOpKey, legacyNullDescRow);

    const legacyNoStatusInput = { name: "Legacy omitted-status follow-up" };
    const legacyNoStatusHash = actionInputHash(legacyNoStatusInput);
    const legacyNoStatusOpKey = actionOperationKey({
      workspaceId: SCOPE.workspaceId,
      principalId: SCOPE.userId,
      intentRevision: SCOPE.turnId,
      capability: "create_task",
      inputHash: legacyNoStatusHash,
    });
    const legacyNoStatusTask = {
      id: "task_legacy_no_status",
      name: "Legacy omitted-status follow-up",
      status: TaskStatus.DRAFT,
      assigneeId: null,
    };
    const legacyNoStatusRow: StoredCall = {
      id: "receipt_legacy_no_status",
      turnId: SCOPE.turnId,
      toolCallId: "call_legacy_no_status",
      capability: "create_task",
      operationKey: legacyNoStatusOpKey,
      inputHash: legacyNoStatusHash,
      input: legacyNoStatusInput,
      status: "COMPLETED",
      disposition: "APPLIED",
      verification: "LOCAL_TRANSACTION",
      committedAt: new Date(),
      result: legacyNoStatusTask,
    };
    callsByCallId.set(
      `${SCOPE.turnId}:${legacyNoStatusRow.toolCallId}`,
      legacyNoStatusRow,
    );
    callsByOpKey.set(legacyNoStatusOpKey, legacyNoStatusRow);

    toolCallFindUniqueMock.mockImplementation(async ({ where }) =>
      lookupCall(where),
    );
    transactionToolCallFindUniqueMock.mockImplementation(async ({ where }) =>
      lookupCall(where),
    );
    transactionToolCallFindManyMock.mockImplementation(
      async ({
        where,
      }: {
        where?: {
          turnId?: string;
          capability?: string;
          operationKey?: { not: null };
        };
      }) =>
        Array.from(callsByCallId.values()).filter(
          (row) =>
            (!where?.turnId || row.turnId === where.turnId) &&
            (!where?.capability || row.capability === where.capability) &&
            (where?.operationKey?.not === null
              ? row.operationKey !== null
              : true),
        ),
    );
    transactionToolCallCreateMock.mockImplementation(
      async ({
        data,
      }: {
        data: {
          turnId: string;
          toolCallId: string;
          capability: string;
          operationKey: string | null;
          inputHash: string;
          input?: unknown;
        };
      }) => {
        if (data.operationKey && callsByOpKey.has(data.operationKey)) {
          throw new Error(
            `Unique constraint failed on operationKey: ${data.operationKey}`,
          );
        }
        const row: StoredCall = {
          id: `receipt_${data.toolCallId}`,
          turnId: data.turnId,
          toolCallId: data.toolCallId,
          capability: data.capability,
          operationKey: data.operationKey,
          inputHash: data.inputHash,
          input: data.input ?? null,
          status: "PENDING",
          disposition: null,
          verification: "NONE",
          committedAt: null,
          result: null,
        };
        callsByCallId.set(`${row.turnId}:${row.toolCallId}`, row);
        if (row.operationKey) callsByOpKey.set(row.operationKey, row);
        return row;
      },
    );
    transactionToolCallUpdateMock.mockImplementation(
      async ({
        where,
        data,
      }: {
        where: { turnId_toolCallId: { turnId: string; toolCallId: string } };
        data: { status?: string; disposition?: string; result?: unknown };
      }) => {
        const key = `${where.turnId_toolCallId.turnId}:${where.turnId_toolCallId.toolCallId}`;
        const row = callsByCallId.get(key);
        if (!row) throw new Error(`Missing tool call ${key}`);
        if (data.status !== undefined) row.status = data.status;
        if (data.disposition !== undefined) row.disposition = data.disposition;
        if (data.result !== undefined) row.result = data.result;
        if (data.status === "COMPLETED") row.committedAt = new Date();
        return row;
      },
    );
    eventClaims.findUnique.mockImplementation(
      async ({
        where,
      }: {
        where: {
          taskId_triggeringEventId_actionKind: {
            taskId: string;
            triggeringEventId: string;
            actionKind: string;
          };
        };
      }) => {
        const k = where.taskId_triggeringEventId_actionKind;
        return (
          claimsByKey.get(
            `${k.taskId}:${k.triggeringEventId}:${k.actionKind}`,
          ) ?? null
        );
      },
    );
    eventClaims.create.mockImplementation(
      async ({
        data,
      }: {
        data: {
          taskId: string;
          triggeringEventId: string;
          actionKind: string;
          handlerBotId: string;
          turnId: string;
        };
      }) => {
        const key = `${data.taskId}:${data.triggeringEventId}:${data.actionKind}`;
        const row = {
          id: `claim_${claimsByKey.size + 1}`,
          turnId: data.turnId,
          handlerBotId: data.handlerBotId,
          receiptId: null,
        };
        claimsByKey.set(key, row);
        return { id: row.id };
      },
    );
    eventClaims.update.mockImplementation(
      async ({
        where,
        data,
      }: {
        where: { id: string };
        data: { receiptId: string };
      }) => {
        for (const claim of claimsByKey.values()) {
          if (claim.id === where.id) claim.receiptId = data.receiptId;
        }
        return {};
      },
    );
    transactionTaskCreateMock.mockImplementation(
      async ({ data }: { data: { name: string; status: TaskStatus } }) => {
        const id = `task_followup_${createdTasks.length + 1}`;
        createdTasks.push({ id, name: data.name });
        return {
          id,
          name: data.name,
          status: data.status,
          assigneeId: null,
        };
      },
    );

    const service = new SokoBotRuntimeService();
    try {
      // 1. First call omits description.
      const first = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_default_omitted",
        input: { name: "Draft follow-up brief", status: "DRAFT" },
      });
      expect(first).toMatchObject({
        id: "task_followup_1",
        name: "Draft follow-up brief",
      });

      // 2. Retry supplies description: null -> replays task_followup_1 (no duplicate).
      const retryNullDesc = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_default_null_desc",
        input: {
          name: "Draft follow-up brief",
          description: null,
          status: "DRAFT",
        },
      });
      expect(retryNullDesc).toEqual(first);

      // 3. Retry omits status, passes whitespace description, null optional
      //    fields, empty fileIds, and explicit triggeringTaskId -> still replays task_followup_1.
      const retryAllDefaults = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_default_all",
        input: {
          name: "  Draft follow-up brief  ",
          description: "   ",
          projectId: null,
          coworkerId: null,
          fileIds: [],
          triggeringTaskId: TRIGGER_TASK_ID,
        },
      });
      expect(retryAllDefaults).toEqual(first);
      expect(createdTasks).toHaveLength(1);

      // 4. Genuinely distinct description creates a second Task.
      const distinct = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_distinct_desc",
        input: {
          name: "Draft follow-up brief",
          description: "Include Q3 revenue numbers",
          status: "DRAFT",
        },
      });
      expect(distinct).toMatchObject({
        id: "task_followup_2",
        name: "Draft follow-up brief",
      });
      expect(createdTasks).toHaveLength(2);

      // 5. Legacy pre-upgrade receipts (raw null description / omitted status)
      //    still replay without creating duplicates.
      const replayLegacyNullSameCall = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_legacy_null_desc",
        input: {
          name: "Legacy null-description follow-up",
          status: "DRAFT",
        },
      });
      expect(replayLegacyNullSameCall).toEqual(legacyNullDescTask);

      const replayLegacyNullNewCall = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_legacy_null_desc_retry",
        input: {
          name: "Legacy null-description follow-up",
          description: null,
          triggeringTaskId: TRIGGER_TASK_ID,
        },
      });
      expect(replayLegacyNullNewCall).toEqual(legacyNullDescTask);

      // Fresh call ID omitting description against the seeded historical
      // description: null receipt must also replay (same-scope canonical match).
      const replayLegacyNullOmittedNewCall = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_legacy_null_desc_omitted_retry",
        input: {
          name: "Legacy null-description follow-up",
          triggeringTaskId: TRIGGER_TASK_ID,
        },
      });
      expect(replayLegacyNullOmittedNewCall).toEqual(legacyNullDescTask);

      const replayLegacyNoStatus = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_legacy_no_status_retry",
        input: {
          name: "Legacy omitted-status follow-up",
          description: null,
          status: "DRAFT",
          triggeringTaskId: TRIGGER_TASK_ID,
        },
      });
      expect(replayLegacyNoStatus).toEqual(legacyNoStatusTask);
      expect(createdTasks).toHaveLength(2);

      // 6. Ordinary CHAT turn: preserve raw operationKey for reverse rollout
      //    (new worker writes explicit description: null -> old chat worker
      //    replays by raw key, and new chat worker replays omitted description).
      turnFindUniqueMock.mockResolvedValue({
        userMessage: "Create a chat task",
        id: SCOPE.turnId,
        sokoBotId: SCOPE.sokoBotId,
        requestedByUserId: SCOPE.userId,
        workspaceId: SCOPE.workspaceId,
        source: "CHAT",
        capabilityNames: ["create_task"],
        contextSnapshot: {
          id: "01960001-0001-7001-8001-000000000004",
          packet: {
            memory: { version: 1 },
            trigger: { askedBy: { kind: "OWNER" } },
          },
        },
        eveSessionId: SCOPE.sessionId,
        status: "RUNNING",
        createdAt: new Date(),
        deadlineAt: new Date(Date.now() + 60_000),
        leaseExpiresAt: new Date(Date.now() + 60_000),
        sokoBot: { archivedAt: null, status: "RUNNING" },
      });
      const chatRawInput = {
        name: "Chat task with explicit null",
        description: null,
      };
      const chatFirst = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_chat_null_first",
        input: chatRawInput,
      });
      expect(chatFirst).toMatchObject({
        id: "task_followup_3",
        name: "Chat task with explicit null",
      });
      // Old CHAT worker looks up the exact raw operationKey and hits.
      const expectedOldChatOpKey = actionOperationKey({
        workspaceId: SCOPE.workspaceId,
        principalId: SCOPE.userId,
        intentRevision: SCOPE.turnId,
        capability: "create_task",
        inputHash: actionInputHash(chatRawInput),
      });
      expect(callsByOpKey.get(expectedOldChatOpKey)?.result).toEqual(chatFirst);
      // New CHAT worker retrying without description replays via same-scope match.
      const chatRetryOmitted = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_chat_omitted_retry",
        input: { name: "Chat task with explicit null" },
      });
      expect(chatRetryOmitted).toEqual(chatFirst);
      expect(createdTasks).toHaveLength(3);

      // 7. Long brief (>16 KB, within the 20,000-char Task contract): audit
      //    receipt is clipped to <= 16 KB, yet preserves canonicalInputHash so
      //    omitting coworkerId: null under a fresh call ID still replays the
      //    same Task (while a genuinely different >16 KB brief creates a new one).
      const longBrief = "Detailed launch specification. ".repeat(600);
      expect(Buffer.byteLength(longBrief, "utf8")).toBeGreaterThan(16_384);
      expect(longBrief.length).toBeLessThanOrEqual(20_000);
      const longRawInput = {
        name: "Long launch brief",
        description: longBrief,
        coworkerId: null,
      };
      const longFirst = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_long_coworker_null",
        input: longRawInput,
      });
      expect(longFirst).toMatchObject({
        id: "task_followup_4",
        name: "Long launch brief",
      });
      const storedLongRow = callsByCallId.get(
        `${SCOPE.turnId}:call_long_coworker_null`,
      );
      expect(storedLongRow?.input).toMatchObject({
        truncated: true,
        name: "Long launch brief",
        canonicalInputHash: expect.any(String),
      });
      expect(
        Buffer.byteLength(JSON.stringify(storedLongRow?.input), "utf8"),
      ).toBeLessThanOrEqual(16_384);
      // Old worker reverse rollout still finds raw operationKey.
      const expectedOldLongOpKey = actionOperationKey({
        workspaceId: SCOPE.workspaceId,
        principalId: SCOPE.userId,
        intentRevision: SCOPE.turnId,
        capability: "create_task",
        inputHash: actionInputHash(longRawInput),
      });
      expect(callsByOpKey.get(expectedOldLongOpKey)?.result).toEqual(longFirst);
      // Fresh call ID omitting coworkerId replays task_followup_4.
      const longRetryOmitted = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_long_coworker_omitted",
        input: { name: "Long launch brief", description: longBrief },
      });
      expect(longRetryOmitted).toEqual(longFirst);
      expect(createdTasks).toHaveLength(4);
      // Distinct >16 KB description with the same name creates a new Task.
      const longDistinct = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_long_distinct_desc",
        input: {
          name: "Long launch brief",
          description: `${longBrief} Addendum.`,
        },
      });
      expect(longDistinct).toMatchObject({
        id: "task_followup_5",
        name: "Long launch brief",
      });
      expect(createdTasks).toHaveLength(5);

      // 8. Historical clipped receipt (>16 KB, stored BEFORE canonicalInputHash):
      //    (a) default-spelling variant (coworkerId: null -> omitted) matches by
      //        raw hash reconstruction and replays;
      //    (b) distinct Task name still succeeds;
      //    (c) unreconstructible same-name clipped row raises conflict instead
      //        of silently creating a duplicate Task.
      const historicalLongBrief = "Historical launch plan. ".repeat(750);
      const historicalRawInput = {
        name: "Historical long brief",
        description: historicalLongBrief,
        coworkerId: null,
      };
      const historicalRawHash = actionInputHash(historicalRawInput);
      const historicalOpKey = actionOperationKey({
        workspaceId: SCOPE.workspaceId,
        principalId: SCOPE.userId,
        intentRevision: SCOPE.turnId,
        capability: "create_task",
        inputHash: historicalRawHash,
      });
      const historicalTask = {
        id: "task_historical_long",
        name: "Historical long brief",
        status: TaskStatus.DRAFT,
        assigneeId: null,
      };
      const historicalClippedRow: StoredCall = {
        id: "receipt_historical_long",
        turnId: SCOPE.turnId,
        toolCallId: "call_historical_long",
        capability: "create_task",
        operationKey: historicalOpKey,
        inputHash: historicalRawHash,
        input: {
          truncated: true,
          name: "Historical long brief",
          preview: JSON.stringify(historicalRawInput).slice(0, 500),
        },
        status: "COMPLETED",
        disposition: "APPLIED",
        verification: "LOCAL_TRANSACTION",
        committedAt: new Date(),
        result: historicalTask,
      };
      callsByCallId.set(
        `${SCOPE.turnId}:${historicalClippedRow.toolCallId}`,
        historicalClippedRow,
      );
      callsByOpKey.set(historicalOpKey, historicalClippedRow);

      // (a) Omitting coworkerId replays the historical clipped Task.
      const historicalReplay = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_historical_long_retry",
        input: {
          name: "Historical long brief",
          description: historicalLongBrief,
        },
      });
      expect(historicalReplay).toEqual(historicalTask);
      expect(createdTasks).toHaveLength(5);

      // (b) Different Task name is proven distinct and creates a new Task.
      const distinctFromHistorical = await service.executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_distinct_from_historical",
        input: {
          name: "Separate follow-up task",
          description: historicalLongBrief,
        },
      });
      expect(distinctFromHistorical).toMatchObject({
        id: "task_followup_6",
        name: "Separate follow-up task",
      });
      expect(createdTasks).toHaveLength(6);

      // (c) Same-name retry against a historical clipped row whose pre-clip
      //     raw hash cannot be verified reconciles via conflict instead of duplicating.
      const ambiguousRawHash = actionInputHash({
        name: "  Ambiguous historical brief  ",
        description: historicalLongBrief,
      });
      const ambiguousOpKey = actionOperationKey({
        workspaceId: SCOPE.workspaceId,
        principalId: SCOPE.userId,
        intentRevision: SCOPE.turnId,
        capability: "create_task",
        inputHash: ambiguousRawHash,
      });
      const ambiguousRow: StoredCall = {
        id: "receipt_ambiguous_long",
        turnId: SCOPE.turnId,
        toolCallId: "call_ambiguous_long",
        capability: "create_task",
        operationKey: ambiguousOpKey,
        inputHash: ambiguousRawHash,
        input: {
          truncated: true,
          name: "  Ambiguous historical brief  ",
          preview: '{"truncated":true}',
        },
        status: "COMPLETED",
        disposition: "APPLIED",
        verification: "LOCAL_TRANSACTION",
        committedAt: new Date(),
        result: {
          id: "task_ambiguous_long",
          name: "Ambiguous historical brief",
          status: TaskStatus.DRAFT,
          assigneeId: null,
        },
      };
      callsByCallId.set(
        `${SCOPE.turnId}:${ambiguousRow.toolCallId}`,
        ambiguousRow,
      );
      callsByOpKey.set(ambiguousOpKey, ambiguousRow);

      await expect(
        service.executeTool({
          ...SCOPE,
          capability: "create_task",
          toolCallId: "call_ambiguous_long_retry",
          input: {
            name: "Ambiguous historical brief",
            description: historicalLongBrief,
          },
        }),
      ).rejects.toThrow(SokoBotRuntimeConflictError);
      expect(createdTasks).toHaveLength(6);
    } finally {
      eventClaims.inbox.mockReset();
      eventClaims.findUnique.mockReset();
      eventClaims.create.mockReset();
      eventClaims.update.mockReset();
      transactionTaskFindFirstMock.mockReset();
      transactionTaskCreateMock.mockReset();
      toolCallFindUniqueMock.mockReset();
      transactionToolCallFindUniqueMock.mockReset();
      transactionToolCallFindManyMock.mockReset();
      transactionToolCallCreateMock.mockReset();
      transactionToolCallUpdateMock.mockReset();
    }
  });

  it("checks all candidate operation keys under lock before reopening a rejected receipt after an equivalent fresh call succeeds", async () => {
    const TRIGGER_TASK_ID = "01960001-0001-7001-8001-000000000094";
    const TRIGGER_EVENT_ID = "evt_trigger_reopen";
    const service = new SokoBotRuntimeService();

    const makeScenario = () => {
      turnFindUniqueMock.mockResolvedValue({
        userMessage: "Follow up across Deploy 1 rejection and Deploy 2 retry",
        id: SCOPE.turnId,
        sokoBotId: SCOPE.sokoBotId,
        requestedByUserId: SCOPE.userId,
        workspaceId: SCOPE.workspaceId,
        source: "EVENT",
        capabilityNames: ["create_task"],
        contextSnapshot: {
          id: "01960001-0001-7001-8001-000000000004",
          packet: {
            memory: { version: 1 },
            trigger: { askedBy: { kind: "OWNER" } },
          },
        },
        eveSessionId: SCOPE.sessionId,
        status: "RUNNING",
        createdAt: new Date(),
        deadlineAt: new Date(Date.now() + 60_000),
        leaseExpiresAt: new Date(Date.now() + 60_000),
        sokoBot: { archivedAt: null, status: "RUNNING" },
      });
      eventClaims.inbox.mockResolvedValue([
        {
          entityId: TRIGGER_TASK_ID,
          eventId: TRIGGER_EVENT_ID,
          designatedHandlerBotId: SCOPE.sokoBotId,
        },
      ]);
      transactionTaskFindFirstMock.mockResolvedValue({
        assigneeSokoBotId: null,
        events: [{ id: TRIGGER_EVENT_ID, sokoBotId: null }],
      });

      type Row = {
        id: string;
        turnId: string;
        toolCallId: string;
        capability: string;
        operationKey: string | null;
        inputHash: string;
        input: unknown;
        status: string;
        disposition: string | null;
        verification: string | null;
        committedAt: Date | null;
        updatedAt: Date;
        result: unknown;
      };
      const rowsByCallId = new Map<string, Row>();
      const rowsById = new Map<string, Row>();
      const rowsByOpKey = new Map<string, Row>();
      const claims = new Map<
        string,
        {
          id: string;
          turnId: string;
          handlerBotId: string;
          receiptId: string | null;
        }
      >();
      const createdTasks: Array<{ id: string; name: string }> = [];

      const lookup = (where: {
        turnId_toolCallId?: { turnId: string; toolCallId: string };
        operationKey?: string;
      }) => {
        if (where.turnId_toolCallId) {
          return (
            rowsByCallId.get(
              `${where.turnId_toolCallId.turnId}:${where.turnId_toolCallId.toolCallId}`,
            ) ?? null
          );
        }
        if (where.operationKey) {
          return rowsByOpKey.get(where.operationKey) ?? null;
        }
        return null;
      };

      toolCallFindUniqueMock.mockImplementation(async ({ where }) =>
        lookup(where),
      );
      transactionToolCallFindUniqueMock.mockImplementation(async ({ where }) =>
        lookup(where),
      );
      transactionToolCallFindManyMock.mockImplementation(
        async ({
          where,
        }: {
          where?: {
            turnId?: string;
            capability?: string;
            operationKey?: { not: null };
          };
        }) =>
          Array.from(rowsByOpKey.values()).filter(
            (row) =>
              (!where?.turnId || row.turnId === where.turnId) &&
              (!where?.capability || row.capability === where.capability) &&
              (where?.operationKey?.not === null
                ? row.operationKey !== null
                : true),
          ),
      );
      transactionToolCallCreateMock.mockImplementation(
        async ({
          data,
        }: {
          data: {
            turnId: string;
            toolCallId: string;
            capability: string;
            operationKey: string | null;
            inputHash: string;
            input?: unknown;
          };
        }) => {
          if (data.operationKey && rowsByOpKey.has(data.operationKey)) {
            throw new Error(
              `Unique constraint failed on operationKey: ${data.operationKey}`,
            );
          }
          const row: Row = {
            id: `receipt_${data.toolCallId}`,
            turnId: data.turnId,
            toolCallId: data.toolCallId,
            capability: data.capability,
            operationKey: data.operationKey,
            inputHash: data.inputHash,
            input: data.input ?? null,
            status: "PENDING",
            disposition: null,
            verification: "NONE",
            committedAt: null,
            updatedAt: new Date(),
            result: null,
          };
          rowsByCallId.set(`${row.turnId}:${row.toolCallId}`, row);
          rowsById.set(row.id, row);
          if (row.operationKey) rowsByOpKey.set(row.operationKey, row);
          return row;
        },
      );
      transactionToolCallUpdateMock.mockImplementation(
        async ({
          where,
          data,
        }: {
          where: { turnId_toolCallId: { turnId: string; toolCallId: string } };
          data: { status?: string; disposition?: string; result?: unknown };
        }) => {
          const row = rowsByCallId.get(
            `${where.turnId_toolCallId.turnId}:${where.turnId_toolCallId.toolCallId}`,
          );
          if (!row) throw new Error("missing tool call");
          if (data.status !== undefined) row.status = data.status;
          if (data.disposition !== undefined)
            row.disposition = data.disposition;
          if (data.result !== undefined) row.result = data.result;
          if (data.status === "COMPLETED") row.committedAt = new Date();
          return row;
        },
      );
      toolCallUpdateManyMock.mockImplementation(
        async ({
          where,
          data,
        }: {
          where: {
            id?: string;
            turnId?: string;
            toolCallId?: string;
            status?: string;
            disposition?: string;
            verification?: string;
            committedAt?: null;
            updatedAt?: { lt: Date };
          };
          data: {
            status?: string;
            disposition?: string | null;
            operationKey?: string | null;
            inputHash?: string;
            result?: unknown;
          };
        }) => {
          const row = where.id
            ? rowsById.get(where.id)
            : where.turnId && where.toolCallId
              ? rowsByCallId.get(`${where.turnId}:${where.toolCallId}`)
              : undefined;
          if (!row) return { count: 0 };
          if (where.status && row.status !== where.status) return { count: 0 };
          if (where.disposition && row.disposition !== where.disposition)
            return { count: 0 };
          if (where.verification && row.verification !== where.verification)
            return { count: 0 };
          if (where.committedAt === null && row.committedAt !== null)
            return { count: 0 };
          if (where.updatedAt?.lt && !(row.updatedAt < where.updatedAt.lt))
            return { count: 0 };

          if (data.operationKey !== undefined) {
            if (row.operationKey) rowsByOpKey.delete(row.operationKey);
            if (data.operationKey !== null) {
              const conflict = rowsByOpKey.get(data.operationKey);
              if (conflict && conflict.id !== row.id) {
                throw new Error(
                  `Unique constraint failed on operationKey: ${data.operationKey}`,
                );
              }
              rowsByOpKey.set(data.operationKey, row);
            }
            row.operationKey = data.operationKey;
          }
          if (data.status !== undefined) row.status = data.status;
          if (data.disposition !== undefined)
            row.disposition = data.disposition;
          if (data.inputHash !== undefined) row.inputHash = data.inputHash;
          if (data.result !== undefined) row.result = data.result;
          return { count: 1 };
        },
      );
      eventClaims.findUnique.mockImplementation(
        async ({
          where,
        }: {
          where: {
            taskId_triggeringEventId_actionKind: {
              taskId: string;
              triggeringEventId: string;
              actionKind: string;
            };
          };
        }) => {
          const k = where.taskId_triggeringEventId_actionKind;
          return (
            claims.get(`${k.taskId}:${k.triggeringEventId}:${k.actionKind}`) ??
            null
          );
        },
      );
      eventClaims.create.mockImplementation(
        async ({
          data,
        }: {
          data: {
            taskId: string;
            triggeringEventId: string;
            actionKind: string;
            handlerBotId: string;
            turnId: string;
          };
        }) => {
          const key = `${data.taskId}:${data.triggeringEventId}:${data.actionKind}`;
          const claim = {
            id: `claim_${claims.size + 1}`,
            turnId: data.turnId,
            handlerBotId: data.handlerBotId,
            receiptId: null,
          };
          claims.set(key, claim);
          return { id: claim.id };
        },
      );
      eventClaims.update.mockImplementation(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: { receiptId: string };
        }) => {
          for (const claim of claims.values()) {
            if (claim.id === where.id) claim.receiptId = data.receiptId;
          }
          return {};
        },
      );
      transactionTaskCreateMock.mockImplementation(
        async ({ data }: { data: { name: string; status: TaskStatus } }) => {
          const id = `task_${createdTasks.length + 1}`;
          createdTasks.push({ id, name: data.name });
          return {
            id,
            name: data.name,
            status: data.status,
            assigneeId: null,
          };
        },
      );

      // Seed Deploy 1's committed Task A holding the event claim, plus a
      // Deploy 1-rejected receipt for Task B (operationKey cleared to null).
      const claimKey = `${TRIGGER_TASK_ID}:${TRIGGER_EVENT_ID}:CREATE_TASK`;
      claims.set(claimKey, {
        id: "claim_task_a",
        turnId: SCOPE.turnId,
        handlerBotId: SCOPE.sokoBotId,
        receiptId: "receipt_task_a",
      });

      const seedRejectedCall = (
        toolCallId: string,
        rawInput: Record<string, unknown>,
      ) => {
        const row: Row = {
          id: `receipt_${toolCallId}`,
          turnId: SCOPE.turnId,
          toolCallId,
          capability: "create_task",
          operationKey: null,
          inputHash: actionInputHash(rawInput),
          input: rawInput,
          status: "FAILED",
          disposition: "REJECTED",
          verification: "NONE",
          committedAt: null,
          updatedAt: new Date(),
          result: null,
        };
        rowsByCallId.set(`${row.turnId}:${row.toolCallId}`, row);
        rowsById.set(row.id, row);
        return row;
      };

      return { rowsByCallId, rowsByOpKey, createdTasks, seedRejectedCall };
    };

    try {
      const variants: Array<{
        label: string;
        rejectedInput: Record<string, unknown>;
        freshInput: Record<string, unknown>;
        retryInput: Record<string, unknown>;
      }> = [
        {
          label: "same trigger spelling (omitted -> omitted -> omitted)",
          rejectedInput: { name: "Task B", status: "DRAFT" },
          freshInput: { name: "Task B", status: "DRAFT" },
          retryInput: { name: "Task B", status: "DRAFT" },
        },
        {
          label: "opposite trigger spelling (omitted -> explicit -> omitted)",
          rejectedInput: { name: "Task B", status: "DRAFT" },
          freshInput: {
            name: "Task B",
            status: "DRAFT",
            triggeringTaskId: TRIGGER_TASK_ID,
          },
          retryInput: { name: "Task B", status: "DRAFT" },
        },
        {
          label: "opposite trigger spelling (explicit -> omitted -> explicit)",
          rejectedInput: {
            name: "Task B",
            status: "DRAFT",
            triggeringTaskId: TRIGGER_TASK_ID,
          },
          freshInput: { name: "Task B", status: "DRAFT" },
          retryInput: {
            name: "Task B",
            status: "DRAFT",
            triggeringTaskId: TRIGGER_TASK_ID,
          },
        },
        {
          label: "null description + opposite trigger spelling",
          rejectedInput: { name: "Task B", description: null, status: "DRAFT" },
          freshInput: {
            name: "Task B",
            status: "DRAFT",
            triggeringTaskId: TRIGGER_TASK_ID,
          },
          retryInput: { name: "Task B", description: null, status: "DRAFT" },
        },
        {
          label: "fresh null description -> rejected omitted description retry",
          rejectedInput: { name: "Task B", status: "DRAFT" },
          freshInput: {
            name: "Task B",
            description: null,
            status: "DRAFT",
            triggeringTaskId: TRIGGER_TASK_ID,
          },
          retryInput: { name: "Task B", status: "DRAFT" },
        },
      ];

      for (const variant of variants) {
        const scenario = makeScenario();
        const rejectedRow = scenario.seedRejectedCall(
          "call_b_rejected",
          variant.rejectedInput,
        );

        // Fresh call succeeds on Deploy 2 and creates Task B.
        const freshResult = await service.executeTool({
          ...SCOPE,
          capability: "create_task",
          toolCallId: "call_b_fresh",
          input: variant.freshInput,
        });
        expect(freshResult, variant.label).toMatchObject({
          id: "task_1",
          name: "Task B",
        });

        // Retrying the original rejected call ID must replay call_b_fresh's
        // Task B instead of reopening call_b_rejected or colliding on operationKey.
        const retryResult = await service.executeTool({
          ...SCOPE,
          capability: "create_task",
          toolCallId: "call_b_rejected",
          input: variant.retryInput,
        });
        expect(retryResult, variant.label).toEqual(freshResult);
        expect(scenario.createdTasks, variant.label).toHaveLength(1);
        expect(scenario.rowsByOpKey.size, variant.label).toBe(1);
        expect(rejectedRow.status, variant.label).toBe("FAILED");
      }

      // Concurrent control: if an equivalent fresh call is PENDING, retrying
      // the rejected call ID sees it under lock and conflicts instead of duplicating.
      {
        const scenario = makeScenario();
        const rejectedRow = scenario.seedRejectedCall("call_b_rejected", {
          name: "Task B",
          status: "DRAFT",
        });
        const freshCanonicalHash = actionInputHash({
          name: "Task B",
          status: "DRAFT",
        });
        const freshOpKey = actionOperationKey({
          workspaceId: SCOPE.workspaceId,
          principalId: SCOPE.userId,
          intentRevision: SCOPE.turnId,
          capability: "create_task",
          inputHash: freshCanonicalHash,
        });
        scenario.rowsByOpKey.set(freshOpKey, {
          id: "receipt_call_b_inflight",
          turnId: SCOPE.turnId,
          toolCallId: "call_b_inflight",
          capability: "create_task",
          operationKey: freshOpKey,
          inputHash: freshCanonicalHash,
          input: {
            name: "Task B",
            status: "DRAFT",
            triggeringTaskId: TRIGGER_TASK_ID,
          },
          status: "PENDING",
          disposition: null,
          verification: "NONE",
          committedAt: null,
          updatedAt: new Date(),
          result: null,
        });

        await expect(
          service.executeTool({
            ...SCOPE,
            capability: "create_task",
            toolCallId: "call_b_rejected",
            input: { name: "Task B", status: "DRAFT" },
          }),
        ).rejects.toThrow("Tool call is already executing");
        expect(scenario.createdTasks).toHaveLength(0);
        expect(rejectedRow.status).toBe("FAILED");
      }

      // Positive reopen control: when NO equivalent fresh call exists, retrying
      // the rejected call reopens it atomically under lock and creates Task C once.
      {
        const scenario = makeScenario();
        const rejectedRow = scenario.seedRejectedCall("call_c_rejected", {
          name: "Task C",
          status: "DRAFT",
          triggeringTaskId: TRIGGER_TASK_ID,
        });

        const reopenedResult = await service.executeTool({
          ...SCOPE,
          capability: "create_task",
          toolCallId: "call_c_rejected",
          input: {
            name: "Task C",
            status: "DRAFT",
            triggeringTaskId: TRIGGER_TASK_ID,
          },
        });
        expect(reopenedResult).toMatchObject({ id: "task_1", name: "Task C" });
        expect(scenario.createdTasks).toHaveLength(1);
        expect(rejectedRow.status).toBe("COMPLETED");
      }
    } finally {
      eventClaims.inbox.mockReset();
      eventClaims.findUnique.mockReset();
      eventClaims.create.mockReset();
      eventClaims.update.mockReset();
      transactionTaskFindFirstMock.mockReset();
      transactionTaskCreateMock.mockReset();
      toolCallFindUniqueMock.mockReset();
      transactionToolCallFindUniqueMock.mockReset();
      transactionToolCallFindManyMock.mockReset();
      transactionToolCallCreateMock.mockReset();
      transactionToolCallUpdateMock.mockReset();
      toolCallUpdateManyMock.mockReset();
    }
  });

  it("shares project/workspace rejection with normal Task create", async () => {
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["create_task"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        archivedAt: null,
        status: "RUNNING",
      },
    });
    toolCallFindUniqueMock.mockResolvedValue(null);
    transactionProjectFindFirstMock.mockResolvedValue(null);

    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "create_task",
        toolCallId: "call_bad_project",
        input: {
          name: "Launch",
          projectId: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
          status: "DRAFT",
        },
      }),
    ).rejects.toThrow("Project not found");

    expect(transactionProjectFindFirstMock).toHaveBeenCalledWith({
      where: {
        id: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
        workspaceId: SCOPE.workspaceId,
      },
      select: { id: true },
    });
    expect(transactionTaskCreateMock).not.toHaveBeenCalled();
  });

  it("assigns a Task directly through shared assignee and status-event policy", async () => {
    turnFindUniqueMock.mockResolvedValue({
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["assign_task"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      userMessage: "Assign it",
      classification: { confidence: 0.3 },
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: { archivedAt: null, status: "RUNNING" },
    });
    toolCallFindUniqueMock.mockResolvedValue(null);
    transactionTaskFindFirstMock.mockResolvedValue({
      id: "task_1",
      ownerId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["assign_task"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      status: TaskStatus.DRAFT,
      assigneeId: null,
    });
    transactionTaskUpdateMock.mockResolvedValue({
      id: "task_1",
      name: "Launch",
      status: TaskStatus.READY,
      assigneeId: "coworker_1",
    });

    const result = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "assign_task",
      toolCallId: "call_assign_direct",
      input: { taskId: "task_1", coworkerId: "coworker_1", ready: true },
    });

    expect(result).toMatchObject({
      id: "task_1",
      status: TaskStatus.READY,
      assigneeId: "coworker_1",
    });
    expect(transactionDecisionCreateMock).not.toHaveBeenCalled();
    expect(requireTaskAssignableCoworkerMock).toHaveBeenCalledWith(
      "coworker_1",
      SCOPE.workspaceId,
      expect.anything(),
      { kind: "soko_bot", sokoBotId: SCOPE.sokoBotId },
    );
  });

  describe("a shared bot's writes", () => {
    const PROJECT_ID = "01960001-0001-7001-8001-0000000000a1";
    const OTHER_PROJECT = "01960001-0001-7001-8001-0000000000a2";
    const PROJECT_BOT = {
      id: SCOPE.sokoBotId,
      userId: null,
      workspaceId: SCOPE.workspaceId,
      projectId: PROJECT_ID,
    };
    const sharedTurn = (
      capability: string,
      sokoBot: object,
      requestedByUserId: string | null = SCOPE.userId,
      source?: "EVENT",
    ) => {
      turnFindUniqueMock.mockResolvedValue({
        ...(source ? { source } : {}),
        id: SCOPE.turnId,
        sokoBotId: SCOPE.sokoBotId,
        requestedByUserId,
        workspaceId: SCOPE.workspaceId,
        capabilityNames: [capability],
        contextSnapshot: {
          id: "01960001-0001-7001-8001-000000000004",
          packet: {
            memory: { version: 1 },
            trigger: { askedBy: { kind: "OWNER" } },
          },
        },
        eveSessionId: SCOPE.sessionId,
        userMessage: "Do it",
        classification: { confidence: 0.3 },
        status: "RUNNING",
        createdAt: new Date(),
        deadlineAt: new Date(Date.now() + 60_000),
        leaseExpiresAt: new Date(Date.now() + 60_000),
        sokoBot: { archivedAt: null, status: "RUNNING", ...sokoBot },
      });
      transactionTurnFindFirstMock.mockResolvedValue({
        id: SCOPE.turnId,
        eveSessionId: null,
        sokoBot,
      });
      toolCallFindUniqueMock.mockResolvedValue(null);
      transactionTaskFindFirstMock.mockResolvedValue({
        id: "task_1",
        ownerId: SCOPE.userId,
        workspaceId: SCOPE.workspaceId,
        status: TaskStatus.DRAFT,
        assigneeId: null,
        assigneeSokoBotId: SCOPE.sokoBotId,
      });
    };
    const assign = () =>
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "assign_task",
        toolCallId: "call_assign_scope",
        input: { taskId: "task_1", coworkerId: "coworker_1", ready: true },
      });

    it("refuses a Task outside its scope, as if missing", async () => {
      sharedTurn("assign_task", PROJECT_BOT);
      transactionTaskCountMock.mockResolvedValue(0);
      await expect(assign()).rejects.toThrow("Task not found");
      expect(transactionTaskCountMock).toHaveBeenCalledWith({
        where: {
          AND: [
            { id: { in: ["task_1"] } },
            {
              workspaceId: SCOPE.workspaceId,
              visibility: "PUBLIC",
              projectId: PROJECT_ID,
            },
          ],
        },
      });
      expect(transactionTaskUpdateMock).not.toHaveBeenCalled();
    });

    it("changes a public Task in its Project", async () => {
      sharedTurn("assign_task", PROJECT_BOT);
      transactionTaskCountMock.mockResolvedValue(1);
      await expect(assign()).resolves.toMatchObject({ id: "task_1" });
    });

    it("changes a public Task in its Project for nobody, through its scope", async () => {
      sharedTurn("assign_task", PROJECT_BOT, null);
      transactionTaskCountMock.mockResolvedValue(1);
      transactionBotFindUniqueMock.mockResolvedValue(PROJECT_BOT);
      await expect(assign()).resolves.toMatchObject({ id: "task_1" });
      expect(transactionTaskFindFirstMock).toHaveBeenCalledWith({
        where: {
          id: "task_1",
          archivedAt: null,
          workspaceId: SCOPE.workspaceId,
          visibility: "PUBLIC",
          projectId: PROJECT_ID,
        },
      });
    });

    it("leaves a personal bot's writes unscoped", async () => {
      sharedTurn("assign_task", {
        ...PROJECT_BOT,
        userId: SCOPE.userId,
        projectId: null,
      });
      await expect(assign()).resolves.toMatchObject({ id: "task_1" });
      expect(transactionTaskCountMock).not.toHaveBeenCalled();
    });

    it("refuses its own status change on a Task outside its scope", async () => {
      sharedTurn("update_assigned_task", PROJECT_BOT);
      transactionTaskCountMock.mockResolvedValue(0);
      await expect(
        new SokoBotRuntimeService().executeTool({
          ...SCOPE,
          capability: "update_assigned_task",
          toolCallId: "call_status_scope",
          input: { taskId: "task_1", status: "RUNNING", comment: "On it" },
        }),
      ).rejects.toThrow("Task not found");
    });

    it.each([
      [
        "a Task outside its scope",
        { taskId: "task_1", name: "B" },
        0,
        "Task not found",
      ],
      [
        "a move into another Project",
        { taskId: "task_1", projectId: OTHER_PROJECT },
        1,
        "works only in its own Project",
      ],
    ])("refuses to update %s", async (_label, input, visible, message) => {
      sharedTurn("update_task", PROJECT_BOT);
      transactionTaskCountMock.mockResolvedValue(visible);
      await expect(
        new SokoBotRuntimeService()["applyTaskMutation"](
          { turn: { ...SCOPE, id: SCOPE.turnId } } as never,
          input,
          "call_update_scope",
          { ...input, archive: false } as never,
          "update_task",
          false,
        ),
      ).rejects.toThrow(message);
      expect(transactionTaskUpdateMock).not.toHaveBeenCalled();
    });

    it("refuses to create a Task outside its Project", async () => {
      sharedTurn("create_task", PROJECT_BOT);
      await expect(
        new SokoBotRuntimeService()["createTask"](
          { turn: { ...SCOPE, id: SCOPE.turnId } } as never,
          { name: "Loose", status: "DRAFT" },
          "call_create_loose",
        ),
      ).rejects.toThrow("works only in its own Project");
      expect(transactionTaskCreateMock).not.toHaveBeenCalled();
    });

    describe("a sub-task", () => {
      const PARENT_ID = "01960001-0001-7001-8001-0000000000b1";
      const createSubtask = (input: object) =>
        new SokoBotRuntimeService().executeTool({
          ...SCOPE,
          capability: "create_task",
          toolCallId: "call_create_subtask",
          input: { name: "Step", status: "DRAFT", ...input },
        });

      it("refuses a parent its turn cannot read, as if missing", async () => {
        // A personal bot's writes are unscoped; its reader still applies.
        sharedTurn("create_task", {
          ...PROJECT_BOT,
          userId: SCOPE.userId,
          projectId: null,
        });
        transactionTaskCountMock.mockResolvedValue(0);
        await expect(
          createSubtask({ parentTaskId: PARENT_ID }),
        ).rejects.toThrow("Parent Task not found");
        expect(transactionTaskCountMock).toHaveBeenCalledWith({
          where: expect.objectContaining({ id: PARENT_ID, archivedAt: null }),
        });
        expect(transactionTaskCreateMock).not.toHaveBeenCalled();
      });

      it("refuses a place in the checklist without a parent", async () => {
        sharedTurn("create_task", PROJECT_BOT);
        await expect(
          createSubtask({ afterTaskId: PARENT_ID, projectId: PROJECT_ID }),
        ).rejects.toThrow("afterTaskId needs parentTaskId");
      });

      describe("set_task_parent", () => {
        const TASK_ID = "01960001-0001-7001-8001-0000000000b2";
        const SIBLING_ID = "01960001-0001-7001-8001-0000000000b3";
        const OTHER_PARENT_ID = "01960001-0001-7001-8001-0000000000b4";
        /** The Task event the wake reports. */
        const WAKE_EVENT_ID = "01960001-0001-7001-8001-0000000000e1";
        const PERSONAL_BOT = {
          ...PROJECT_BOT,
          userId: SCOPE.userId,
          projectId: null,
        };
        const row = (
          id: string,
          parentTaskId: string | null,
          projectId: string = PROJECT_ID,
        ) => ({
          id,
          name: id === TASK_ID ? "Book the venue" : "Plan the offsite",
          ownerId: SCOPE.userId,
          workspaceId: SCOPE.workspaceId,
          projectId,
          visibility: "PUBLIC",
          status: TaskStatus.DRAFT,
          parentTaskId,
          position: parentTaskId ? 1 : null,
          updatedAt: new Date(0),
          // What an event wake's claim reads: no assignee, the woken event last.
          assigneeSokoBotId: null,
          events: [{ id: WAKE_EVENT_ID, sokoBotId: null }],
        });
        /**
         * The stored tree: each Task id and its parent. The turn cannot read
         * `hidden` Tasks; `projects` puts a Task in another Project.
         */
        const tree = (
          parents: Record<string, string | null>,
          {
            hidden = [],
            projects = {},
          }: { hidden?: string[]; projects?: Record<string, string> } = {},
        ) => {
          const read = (id: string) =>
            id in parents ? row(id, parents[id] ?? null, projects[id]) : null;
          transactionTaskCountMock.mockResolvedValue(
            Object.keys(parents).length,
          );
          transactionTaskFindFirstMock.mockImplementation(
            async (args: { where: { id?: string } }) =>
              args.where.id ? read(args.where.id) : null,
          );
          subtaskMove.taskFindUnique.mockImplementation(
            async (args: { where: { id: string } }) => read(args.where.id),
          );
          // The reader check lists the named Tasks; moveTask's own lists
          // (sub-tasks, siblings) are empty.
          subtaskMove.taskFindMany.mockImplementation(
            async (args: { where: { id?: { in?: string[] } } }) =>
              (args.where.id?.in ?? [])
                .filter((id) => !hidden.includes(id))
                .flatMap((id) => read(id) ?? []),
          );
          // resolveTaskIds finds each id as given.
          taskFindFirstMock.mockResolvedValue({ id: TASK_ID });
          // Every row lock finds each row it asks for.
          transactionTurnLockMock.mockImplementation(
            async (query: unknown, ...values: unknown[]) => {
              const ids = Array.isArray(query)
                ? PrismaRaw.sql(query, ...values).values[0]
                : undefined;
              return Array.isArray(ids)
                ? ids.map((id) => ({ id }))
                : [{ id: "locked" }];
            },
          );
          transactionTaskUpdateMock.mockImplementation(
            async (args: { where: { id: string }; data: object }) => ({
              ...row(args.where.id, null),
              ...args.data,
            }),
          );
        };
        /**
         * An event wake about TASK_ID, with its action claims kept in a map
         * as the claim table keeps them: one per Task, event and action kind.
         */
        const wake = () => {
          type Key = {
            taskId: string;
            triggeringEventId: string;
            actionKind: string;
          };
          const keyOf = (key: Key) =>
            `${key.taskId}|${key.triggeringEventId}|${key.actionKind}`;
          const claims = new Map<
            string,
            {
              id: string;
              turnId: string;
              handlerBotId: string;
              receiptId: string | null;
            }
          >();
          eventClaims.inbox.mockResolvedValue([
            {
              eventId: WAKE_EVENT_ID,
              entityId: TASK_ID,
              designatedHandlerBotId: SCOPE.sokoBotId,
            },
          ]);
          eventClaims.findUnique.mockImplementation(
            async (args: {
              where: { taskId_triggeringEventId_actionKind: Key };
            }) =>
              claims.get(
                keyOf(args.where.taskId_triggeringEventId_actionKind),
              ) ?? null,
          );
          eventClaims.create.mockImplementation(
            async (args: {
              data: Key & { handlerBotId: string; turnId: string };
            }) => {
              const claim = {
                id: `claim_${claims.size + 1}`,
                turnId: args.data.turnId,
                handlerBotId: args.data.handlerBotId,
                receiptId: null,
              };
              claims.set(keyOf(args.data), claim);
              return { id: claim.id };
            },
          );
          eventClaims.update.mockImplementation(
            async (args: {
              where: { id: string };
              data: { receiptId: string };
            }) => {
              for (const claim of claims.values())
                if (claim.id === args.where.id)
                  claim.receiptId = args.data.receiptId;
              return {};
            },
          );
          // Each receipt has an id, so a claim records that it acted.
          transactionToolCallUpdateMock.mockImplementation(
            async (args: {
              where: { turnId_toolCallId: { toolCallId: string } };
            }) => ({
              id: `receipt_${args.where.turnId_toolCallId.toolCallId}`,
            }),
          );
          /** What reply_to_task with a status claims on this wake. */
          const claimStatusReply = () =>
            claimTaskEventAction(
              {
                sokoBotEventInbox: { findMany: eventClaims.inbox },
                task: { findFirst: transactionTaskFindFirstMock },
                sokoBotTaskActionClaim: {
                  findUnique: eventClaims.findUnique,
                  create: eventClaims.create,
                },
              } as never,
              {
                turnId: SCOPE.turnId,
                sokoBotId: SCOPE.sokoBotId,
                workspaceId: SCOPE.workspaceId,
                source: "EVENT",
              },
              TASK_ID,
              "TASK_STATE",
            );
          return { claims, keyOf, claimStatusReply };
        };
        const setParent = (input: object, toolCallId = "call_set_parent") =>
          new SokoBotRuntimeService().executeTool({
            ...SCOPE,
            capability: "set_task_parent",
            toolCallId,
            input: { taskId: TASK_ID, ...input },
          });
        const receiptDisposition = () =>
          transactionToolCallUpdateMock.mock.calls.at(-1)?.[0]?.data
            ?.disposition;

        afterEach(() => {
          // clearAllMocks keeps implementations; later tests expect none.
          for (const mock of [
            transactionTaskFindFirstMock,
            transactionTurnLockMock,
            subtaskMove.taskFindUnique,
            subtaskMove.taskFindMany,
            taskFindFirstMock,
            eventClaims.inbox,
            eventClaims.findUnique,
            eventClaims.create,
            eventClaims.update,
            transactionToolCallUpdateMock,
          ])
            mock.mockReset();
        });

        it("puts an existing Task under a parent, last in its checklist", async () => {
          sharedTurn("set_task_parent", PERSONAL_BOT);
          tree({ [TASK_ID]: null, [PARENT_ID]: null });
          await expect(
            setParent({ parentTaskId: PARENT_ID }),
          ).resolves.toMatchObject({
            id: TASK_ID,
            parentTaskId: PARENT_ID,
            projectChanged: false,
          });
          expect(transactionTaskUpdateMock).toHaveBeenCalledWith({
            where: { id: TASK_ID },
            data: { parentTaskId: PARENT_ID, position: 1 },
          });
          expect(receiptDisposition()).toBe("APPLIED");
          // The Project did not change, so no calendar entry moved.
          expect(
            subtaskMove.deliverCalendarInvalidations,
          ).not.toHaveBeenCalled();
        });

        it("delivers calendar invalidations when the parent's Project moves the Task", async () => {
          sharedTurn("set_task_parent", PERSONAL_BOT);
          tree(
            { [TASK_ID]: null, [PARENT_ID]: null },
            { projects: { [PARENT_ID]: OTHER_PROJECT } },
          );
          await expect(
            setParent({ parentTaskId: PARENT_ID }),
          ).resolves.toMatchObject({
            parentTaskId: PARENT_ID,
            projectId: OTHER_PROJECT,
            projectChanged: true,
          });
          expect(subtaskMove.deliverCalendarInvalidations).toHaveBeenCalledWith(
            SCOPE.workspaceId,
          );
        });

        it("detaches a sub-task into a Task of its own", async () => {
          sharedTurn("set_task_parent", PERSONAL_BOT);
          tree({ [TASK_ID]: PARENT_ID });
          await expect(
            setParent({ parentTaskId: null }),
          ).resolves.toMatchObject({ id: TASK_ID, parentTaskId: null });
          expect(transactionTaskUpdateMock).toHaveBeenCalledWith({
            where: { id: TASK_ID },
            data: { parentTaskId: null, position: null },
          });
        });

        it("records a detach of a Task without a parent as already satisfied", async () => {
          sharedTurn("set_task_parent", PERSONAL_BOT);
          tree({ [TASK_ID]: null });
          await expect(
            setParent({ parentTaskId: null }),
          ).resolves.toMatchObject({ id: TASK_ID, parentTaskId: null });
          expect(transactionTaskUpdateMock).not.toHaveBeenCalled();
          expect(receiptDisposition()).toBe("ALREADY_SATISFIED");
        });

        it("records its own parent again as already satisfied, unless it names a place", async () => {
          sharedTurn("set_task_parent", PERSONAL_BOT);
          tree({ [TASK_ID]: PARENT_ID, [PARENT_ID]: null });
          await expect(
            setParent({ parentTaskId: PARENT_ID }),
          ).resolves.toMatchObject({ id: TASK_ID, parentTaskId: PARENT_ID });
          expect(transactionTaskUpdateMock).not.toHaveBeenCalled();
          expect(receiptDisposition()).toBe("ALREADY_SATISFIED");

          // A place in the checklist is a reorder, so it moves the Task.
          tree({
            [TASK_ID]: PARENT_ID,
            [PARENT_ID]: null,
            [SIBLING_ID]: PARENT_ID,
          });
          await setParent(
            { parentTaskId: PARENT_ID, afterTaskId: SIBLING_ID },
            "call_set_parent_after",
          );
          expect(transactionTaskUpdateMock).toHaveBeenCalledWith({
            where: { id: TASK_ID },
            data: { position: expect.any(Number) },
          });
          expect(receiptDisposition()).toBe("APPLIED");
        });

        it("refuses to put a Task under one of its own sub-tasks", async () => {
          sharedTurn("set_task_parent", PERSONAL_BOT);
          tree({ [TASK_ID]: null, [PARENT_ID]: TASK_ID });
          await expect(setParent({ parentTaskId: PARENT_ID })).rejects.toThrow(
            "A Task cannot go under one of its own sub-tasks",
          );
          expect(transactionTaskUpdateMock).not.toHaveBeenCalled();
        });

        it("refuses a parent its turn cannot read, as if missing", async () => {
          // A personal bot's writes are unscoped; its reader still applies.
          sharedTurn("set_task_parent", PERSONAL_BOT);
          tree({ [TASK_ID]: null, [PARENT_ID]: null }, { hidden: [PARENT_ID] });
          await expect(setParent({ parentTaskId: PARENT_ID })).rejects.toThrow(
            "Task not found",
          );
          expect(subtaskMove.taskFindMany).toHaveBeenCalledWith(
            expect.objectContaining({
              where: expect.objectContaining({
                id: { in: [TASK_ID, PARENT_ID] },
                archivedAt: null,
              }),
            }),
          );
          expect(transactionTaskUpdateMock).not.toHaveBeenCalled();
        });

        it("refuses an afterTaskId its turn cannot read, as if missing", async () => {
          sharedTurn("set_task_parent", PERSONAL_BOT);
          tree(
            { [TASK_ID]: null, [PARENT_ID]: null, [SIBLING_ID]: PARENT_ID },
            { hidden: [SIBLING_ID] },
          );
          await expect(
            setParent({ parentTaskId: PARENT_ID, afterTaskId: SIBLING_ID }),
          ).rejects.toThrow("Task not found");
          expect(subtaskMove.taskFindMany).toHaveBeenCalledWith(
            expect.objectContaining({
              where: expect.objectContaining({
                id: { in: [TASK_ID, PARENT_ID, SIBLING_ID] },
              }),
            }),
          );
          expect(transactionTaskUpdateMock).not.toHaveBeenCalled();
        });

        it("checks the afterTaskId with the reader, not a shared bot's write scope", async () => {
          sharedTurn("set_task_parent", PROJECT_BOT);
          tree({ [TASK_ID]: null, [PARENT_ID]: null, [SIBLING_ID]: PARENT_ID });
          // Only the moved Task and its parent are written.
          transactionTaskCountMock.mockResolvedValue(2);
          await expect(
            setParent({ parentTaskId: PARENT_ID, afterTaskId: SIBLING_ID }),
          ).resolves.toMatchObject({ parentTaskId: PARENT_ID });
          expect(transactionTaskCountMock).toHaveBeenCalledWith({
            where: {
              AND: [{ id: { in: [TASK_ID, PARENT_ID] } }, expect.anything()],
            },
          });
          expect(subtaskMove.taskFindMany).toHaveBeenCalledWith(
            expect.objectContaining({
              where: expect.objectContaining({
                id: { in: [TASK_ID, PARENT_ID, SIBLING_ID] },
              }),
            }),
          );
        });

        it("on an event wake, does not collide with a status reply on the same Task", async () => {
          sharedTurn("set_task_parent", PERSONAL_BOT, SCOPE.userId, "EVENT");
          tree({ [TASK_ID]: null, [PARENT_ID]: null });
          const { claims, keyOf, claimStatusReply } = wake();
          // reply_to_task with a status already acted on this wake.
          claims.set(
            keyOf({
              taskId: TASK_ID,
              triggeringEventId: WAKE_EVENT_ID,
              actionKind: "TASK_STATE",
            }),
            {
              id: "claim_reply",
              turnId: SCOPE.turnId,
              handlerBotId: SCOPE.sokoBotId,
              receiptId: "receipt_reply",
            },
          );
          await expect(
            setParent({ parentTaskId: PARENT_ID }),
          ).resolves.toMatchObject({ parentTaskId: PARENT_ID });
          expect(transactionTaskUpdateMock).toHaveBeenCalledTimes(1);

          // And the reverse: after the parent change, a status reply may act.
          claims.clear();
          await setParent({ parentTaskId: PARENT_ID }, "call_set_parent_2");
          await expect(claimStatusReply()).resolves.toMatchObject({
            allowed: true,
          });
        });

        it("on an event wake, claims TASK_STATE when the parent's Project moves the Task", async () => {
          sharedTurn("set_task_parent", PERSONAL_BOT, SCOPE.userId, "EVENT");
          tree(
            { [TASK_ID]: null, [PARENT_ID]: null },
            { projects: { [PARENT_ID]: OTHER_PROJECT } },
          );
          const { claims, keyOf } = wake();
          // update_task already changed the Project on this wake.
          claims.set(
            keyOf({
              taskId: TASK_ID,
              triggeringEventId: WAKE_EVENT_ID,
              actionKind: "TASK_STATE",
            }),
            {
              id: "claim_update",
              turnId: SCOPE.turnId,
              handlerBotId: SCOPE.sokoBotId,
              receiptId: "receipt_update",
            },
          );
          await expect(setParent({ parentTaskId: PARENT_ID })).rejects.toThrow(
            "Someone else answered or changed this Task",
          );
          expect(transactionTaskUpdateMock).not.toHaveBeenCalled();

          // And the reverse: the Project change takes TASK_STATE, not TASK_PARENT.
          claims.clear();
          await setParent({ parentTaskId: PARENT_ID }, "call_set_parent_2");
          expect([...claims.keys()]).toEqual([
            keyOf({
              taskId: TASK_ID,
              triggeringEventId: WAKE_EVENT_ID,
              actionKind: "TASK_STATE",
            }),
          ]);
        });

        it("on an event wake, claims TASK_PARENT when the parent stays the same, even if the stored Projects differ", async () => {
          sharedTurn("set_task_parent", PERSONAL_BOT, SCOPE.userId, "EVENT");
          tree(
            { [TASK_ID]: PARENT_ID, [PARENT_ID]: null },
            { projects: { [PARENT_ID]: OTHER_PROJECT } },
          );
          const { claims, keyOf } = wake();
          // update_task already changed the Project on this wake.
          claims.set(
            keyOf({
              taskId: TASK_ID,
              triggeringEventId: WAKE_EVENT_ID,
              actionKind: "TASK_STATE",
            }),
            {
              id: "claim_update",
              turnId: SCOPE.turnId,
              handlerBotId: SCOPE.sokoBotId,
              receiptId: "receipt_update",
            },
          );
          // The same parent moves nothing, so it is not a Project change.
          await expect(
            setParent({ parentTaskId: PARENT_ID }),
          ).resolves.toMatchObject({
            parentTaskId: PARENT_ID,
            projectChanged: false,
          });
          expect(transactionTaskUpdateMock).not.toHaveBeenCalled();
        });

        it("on an event wake, refuses a second parent change of the same Task", async () => {
          sharedTurn("set_task_parent", PERSONAL_BOT, SCOPE.userId, "EVENT");
          tree({
            [TASK_ID]: null,
            [PARENT_ID]: null,
            [OTHER_PARENT_ID]: null,
          });
          wake();
          await setParent({ parentTaskId: PARENT_ID });
          // One action of each kind per woken event: the claim has a receipt.
          await expect(
            setParent({ parentTaskId: OTHER_PARENT_ID }, "call_set_parent_2"),
          ).rejects.toThrow("Someone else answered or changed this Task");
          expect(transactionTaskUpdateMock).toHaveBeenCalledTimes(1);
        });

        it("refuses a shared bot's turn for nobody, before it reads anything", async () => {
          sharedTurn("set_task_parent", PROJECT_BOT, null);
          taskFindFirstMock.mockResolvedValue({ id: TASK_ID });
          await expect(setParent({ parentTaskId: PARENT_ID })).rejects.toThrow(
            "needs a person on this turn",
          );
          expect(subtaskMove.taskFindMany).not.toHaveBeenCalled();
          expect(transactionTaskCountMock).not.toHaveBeenCalled();
        });
      });

      it.each(["parent", "child"])(
        "refuses a %s link and names set_task_parent",
        async (relation) => {
          sharedTurn("link_tasks", PROJECT_BOT);
          taskFindFirstMock.mockResolvedValue({ id: "task_1" });
          await expect(
            new SokoBotRuntimeService().executeTool({
              ...SCOPE,
              capability: "link_tasks",
              toolCallId: `call_link_${relation}`,
              input: { taskId: "task_1", peerTaskId: PARENT_ID, relation },
            }),
          ).rejects.toThrow("Use set_task_parent");
        },
      );
    });

    it("refuses to propose a Task in another Project", async () => {
      sharedTurn("create_task", PROJECT_BOT);
      await expect(
        new SokoBotRuntimeService()["createDecision"](
          { turn: { ...SCOPE, id: SCOPE.turnId } } as never,
          "create_task",
          { name: "Elsewhere", status: "DRAFT", projectId: OTHER_PROJECT },
          "call_create_scope",
        ),
      ).rejects.toThrow("works only in its own Project");
      expect(transactionDecisionCreateMock).not.toHaveBeenCalled();
    });

    it("refuses to propose input for a Job outside its scope", async () => {
      sharedTurn("provide_job_input", PROJECT_BOT);
      transactionJobCountMock.mockResolvedValue(0);
      await expect(
        new SokoBotRuntimeService()["createDecision"](
          { turn: { ...SCOPE, id: SCOPE.turnId } } as never,
          "provide_job_input",
          { jobId: "job_1", eventId: "event_1", inputData: {} },
          "call_input_scope",
        ),
      ).rejects.toThrow("Job not found");
      expect(transactionDecisionCreateMock).not.toHaveBeenCalled();
    });

    it.each([
      ["a shared bot", PROJECT_BOT],
      [
        "a personal bot",
        { ...PROJECT_BOT, userId: SCOPE.userId, projectId: null },
      ],
    ])(
      "lists the turn's own bot's integrations for %s",
      async (_label, bot) => {
        sharedTurn("list_integrations", bot);
        integrationListMock.mockResolvedValue({
          configured: true,
          integrations: [
            { provider: "gmail", status: "ACTIVE" },
            { provider: "slack", status: "DISCONNECTED" },
            // Ads go through the Project's ad account, so the bot's own is hidden.
            { provider: "googleads", status: "ACTIVE" },
          ],
        });
        await expect(
          new SokoBotRuntimeService().executeTool({
            ...SCOPE,
            capability: "list_integrations",
            toolCallId: "call_integrations",
            input: {},
          }),
        ).resolves.toEqual([{ provider: "gmail", status: "ACTIVE" }]);
        expect(integrationListMock).toHaveBeenCalledWith(SCOPE.sokoBotId);
      },
    );

    it("names the bot's MCP servers among its integrations", async () => {
      sharedTurn("list_integrations", {
        ...PROJECT_BOT,
        userId: SCOPE.userId,
        projectId: null,
      });
      integrationListMock.mockResolvedValue({
        configured: true,
        integrations: [{ provider: "gmail", status: "ACTIVE" }],
      });
      const tracker = {
        provider: "mcp",
        name: "Tracker",
        status: "ACTIVE",
        tools: 4,
        use: 'list_mcp_tools with server "Tracker"',
      };
      mcpServerListMock.mockResolvedValueOnce([tracker]);
      await expect(
        new SokoBotRuntimeService().executeTool({
          ...SCOPE,
          capability: "list_integrations",
          toolCallId: "call_integrations_mcp",
          input: {},
        }),
      ).resolves.toEqual([{ provider: "gmail", status: "ACTIVE" }, tracker]);
      expect(mcpServerListMock).toHaveBeenCalledWith(SCOPE.sokoBotId);
    });

    it("asks Jev for the bot and books the call as turn overhead", async () => {
      sharedTurn("evaluate_with_jev", {
        ...PROJECT_BOT,
        userId: SCOPE.userId,
        projectId: null,
      });
      const result = {
        answers: [{ key: "q", type: "boolean", probability: 0.8 }],
        unanswered: [],
        note: "guide",
      };
      jevToolMock.mockResolvedValue({ result, costUsd: 0.000_25 });
      const input = {
        state: "Payout failed",
        questions: [{ key: "q", question: "Money?" }],
      };
      await expect(
        new SokoBotRuntimeService().executeTool({
          ...SCOPE,
          capability: "evaluate_with_jev",
          toolCallId: "call_jev",
          input,
        }),
      ).resolves.toEqual(result);
      expect(jevToolMock).toHaveBeenCalledWith(input);
      expect(turnUpdateMock).toHaveBeenCalledWith({
        where: { id: SCOPE.turnId },
        data: { overheadCostUsdMicros: { increment: 250n } },
      });
    });

    it("reads a writing skill in full, with its checklist", async () => {
      sharedTurn("read_writing_skill", PROJECT_BOT);
      const result = await new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "read_writing_skill",
        toolCallId: "call_skill",
        input: { skill: "linkedin" },
      });
      expect(result).toMatchObject({
        skill: "linkedin",
        name: "LinkedIn",
        content: expect.stringContaining("## Before you save"),
      });
      await expect(
        new SokoBotRuntimeService().executeTool({
          ...SCOPE,
          capability: "read_writing_skill",
          toolCallId: "call_skill_unknown",
          input: { skill: "myspace" },
        }),
      ).rejects.toThrow();

      // Live cmo-v23+ turns read revised TikTok guidance through read_writing_skill,
      // while frozen cmo-v22 keeps the historical base TikTok skill.
      sharedTurn("read_writing_skill", {
        ...PROJECT_BOT,
        versionId: "cmo-v24",
      });
      const baseTurn = await turnFindUniqueMock();
      turnFindUniqueMock.mockResolvedValue({
        ...baseTurn,
        versionId: "cmo-v24",
      });
      const v24Tiktok = await new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "read_writing_skill",
        toolCallId: "call_skill_v24_tiktok",
        input: { skill: "tiktok" },
      });
      expect(v24Tiktok).toMatchObject({
        skill: "tiktok",
        content: expect.stringContaining("Clickbait teasers"),
      });

      turnFindUniqueMock.mockResolvedValue({
        ...baseTurn,
        versionId: "cmo-v22",
      });
      const v22Tiktok = await new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "read_writing_skill",
        toolCallId: "call_skill_v22_tiktok",
        input: { skill: "tiktok" },
      });
      expect(v22Tiktok).toMatchObject({
        skill: "tiktok",
        content: expect.not.stringContaining("Clickbait teasers"),
      });
    });

    it("tells the bot to judge itself when Jev is down", async () => {
      sharedTurn("evaluate_with_jev", PROJECT_BOT);
      jevToolMock.mockRejectedValue(new Error("timeout"));
      await expect(
        new SokoBotRuntimeService().executeTool({
          ...SCOPE,
          capability: "evaluate_with_jev",
          toolCallId: "call_jev_down",
          input: { state: "x", questions: [{ key: "q", question: "Yes?" }] },
        }),
      ).rejects.toThrow("Jev is unavailable right now");
      expect(turnUpdateMock).not.toHaveBeenCalled();
    });

    it("finds Coworkers without the member's own assignments", async () => {
      sharedTurn("find_coworkers", PROJECT_BOT);
      coworkerFindManyMock.mockResolvedValue([]);
      await new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "find_coworkers",
        toolCallId: "call_find_scope",
        input: {},
      });
      expect(
        JSON.stringify(coworkerFindManyMock.mock.calls[0]?.[0]),
      ).not.toContain("assignments");
    });

    it("finds teammates a Task can go to beside the Coworkers", async () => {
      sharedTurn("find_coworkers", PROJECT_BOT);
      coworkerFindManyMock.mockResolvedValue([]);
      workspaceFindUniqueMock.mockResolvedValue({
        userId: null,
        organizationId: "org_1",
      });
      userFindManyMock.mockResolvedValue([
        { id: "user_shiv", name: "Shivangi Gupta", email: "shiv@example.test" },
      ]);
      const result = await new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "find_coworkers",
        toolCallId: "call_find_people",
        input: { query: "Shivangi" },
      });
      expect(result).toEqual({
        coworkers: [],
        people: [
          {
            userId: "user_shiv",
            name: "Shivangi Gupta",
            email: "shiv@example.test",
          },
        ],
      });
      expect(JSON.stringify(userFindManyMock.mock.calls[0]?.[0])).toContain(
        "org_1",
      );
    });
  });

  it("clears a Task's assignee when asked to unassign it", async () => {
    turnFindUniqueMock.mockResolvedValue({
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["update_task"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      userMessage: "Actually make it unassigned",
      classification: { confidence: 1 },
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: { archivedAt: null, status: "RUNNING" },
    });
    toolCallFindUniqueMock.mockResolvedValue(null);
    transactionTaskFindFirstMock.mockResolvedValue({
      id: "task_1",
      name: "Launch",
      description: null,
      ownerId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      status: TaskStatus.DRAFT,
      projectId: null,
      archivedAt: null,
      updatedAt: new Date("2026-09-30T10:00:00Z"),
      assigneeId: "coworker_1",
      assigneeSokoBotId: null,
      assigneeUserId: null,
      visibility: "WORKSPACE",
    });
    transactionTaskUpdateMock.mockResolvedValue({
      id: "task_1",
      name: "Launch",
      status: TaskStatus.DRAFT,
      assigneeId: null,
      projectId: null,
      archivedAt: null,
      updatedAt: new Date("2026-09-30T10:01:00Z"),
    });

    const result = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "update_task",
      toolCallId: "call_unassign",
      input: { taskId: "task_1", unassign: true },
    });

    expect(result).toMatchObject({ id: "task_1", assigneeId: null });
    expect(transactionTaskUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          assigneeId: null,
          assigneeSokoBotId: null,
          assigneeUserId: null,
        }),
      }),
    );
  });

  it("cancels one of the owner's Tasks with the comment as the reason", async () => {
    transactionTaskFindFirstMock.mockResolvedValue({
      id: "task_1",
      name: "Launch",
      status: TaskStatus.INPUT_REQUIRED,
      ownerId: SCOPE.userId,
      assigneeId: "coworker_1",
      assigneeSokoBotId: null,
    });

    const result = await new SokoBotRuntimeService()["replyToTask"](
      {
        provenance: { network: "mainnet" },
        turn: {
          id: SCOPE.turnId,
          sokoBotId: SCOPE.sokoBotId,
          actingUserId: SCOPE.userId,
          requestedByUserId: SCOPE.userId,
          workspaceId: SCOPE.workspaceId,
        },
        reader: {
          userId: SCOPE.userId,
          audience: undefined,
          sharedScope: null,
        },
      } as never,
      {
        taskId: "task_1",
        comment: "Owner no longer needs it",
        status: "CANCELED",
      },
      "call_cancel",
    );

    expect(result).toMatchObject({
      id: "task_1",
      status: TaskStatus.CANCELED,
      statusChanged: true,
    });
    expect(transactionTaskEventCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: TaskStatus.CANCELED,
        comment: "Owner no longer needs it",
      }),
      select: { id: true },
    });
    expect(applyGuardedTaskStatusUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "task_1",
        expectedStatus: TaskStatus.INPUT_REQUIRED,
        eventStatus: TaskStatus.CANCELED,
      }),
    );
  });

  it("does not cancel a Task without an Owner for a turn that acts for nobody", async () => {
    transactionTaskFindFirstMock.mockResolvedValue({
      id: "task_1",
      name: "Launch",
      status: TaskStatus.READY,
      ownerId: null,
      assigneeId: "coworker_1",
      assigneeSokoBotId: null,
    });

    await expect(
      new SokoBotRuntimeService()["replyToTask"](
        {
          provenance: { network: "mainnet" },
          turn: {
            id: SCOPE.turnId,
            sokoBotId: SCOPE.sokoBotId,
            actingUserId: null,
            requestedByUserId: null,
            workspaceId: SCOPE.workspaceId,
          },
          reader: {
            userId: null,
            audience: undefined,
            sharedScope: {
              sokoBotId: SCOPE.sokoBotId,
              workspaceId: SCOPE.workspaceId,
              projectId: null,
            },
          },
        } as never,
        { taskId: "task_1", comment: "Stop", status: "CANCELED" },
        "call_cancel_nobody",
      ),
    ).rejects.toThrow("Only the owner's own Tasks can be canceled");
    expect(applyGuardedTaskStatusUpdateMock).not.toHaveBeenCalled();
  });

  it("does not cancel a Task someone else owns", async () => {
    transactionTaskFindFirstMock.mockResolvedValue({
      id: "task_1",
      name: "Launch",
      status: TaskStatus.READY,
      ownerId: "someone-else",
      assigneeId: "coworker_1",
      assigneeSokoBotId: null,
    });

    await expect(
      new SokoBotRuntimeService()["replyToTask"](
        {
          provenance: { network: "mainnet" },
          turn: {
            id: SCOPE.turnId,
            sokoBotId: SCOPE.sokoBotId,
            actingUserId: SCOPE.userId,
            requestedByUserId: SCOPE.userId,
            workspaceId: SCOPE.workspaceId,
          },
          reader: {
            userId: SCOPE.userId,
            audience: undefined,
            sharedScope: null,
          },
        } as never,
        { taskId: "task_1", comment: "Stop", status: "CANCELED" },
        "call_cancel_other",
      ),
    ).rejects.toThrow(/owner's own Tasks/);
    expect(applyGuardedTaskStatusUpdateMock).not.toHaveBeenCalled();
  });

  describe("cancelling follows the Owner (ADR 0057)", () => {
    function cancel() {
      return new SokoBotRuntimeService()["replyToTask"](
        {
          provenance: { network: "mainnet" },
          turn: {
            id: SCOPE.turnId,
            sokoBotId: SCOPE.sokoBotId,
            actingUserId: SCOPE.userId,
            requestedByUserId: SCOPE.userId,
            workspaceId: SCOPE.workspaceId,
          },
          reader: {
            userId: SCOPE.userId,
            audience: undefined,
            sharedScope: null,
          },
        } as never,
        { taskId: "task_1", comment: "Stop", status: "CANCELED" },
        "call_cancel_owner",
      );
    }

    function storedTask(columns: ReturnType<typeof publicWorkMadeBy>) {
      return {
        id: "task_1",
        name: "Launch",
        status: TaskStatus.READY,
        assigneeId: "coworker_1",
        assigneeSokoBotId: null,
        ...columns,
      };
    }

    it.each(WORK_MAKERS)(
      "cancels a Task made by a %s for the person it acts for",
      async (maker) => {
        transactionTaskFindFirstMock.mockResolvedValue(
          storedTask(publicWorkMadeBy(maker, SCOPE.userId)),
        );

        await expect(cancel()).resolves.toMatchObject({
          status: TaskStatus.CANCELED,
        });
      },
    );

    it.each(WORK_MAKERS)(
      "does not cancel a Task made by a %s that someone else owns",
      async (maker) => {
        transactionTaskFindFirstMock.mockResolvedValue(
          storedTask(publicWorkMadeBy(maker, "someone-else")),
        );

        await expect(cancel()).rejects.toThrow(/owner's own Tasks/);
        expect(applyGuardedTaskStatusUpdateMock).not.toHaveBeenCalled();
      },
    );

    it("does not cancel a Task without an Owner", async () => {
      transactionTaskFindFirstMock.mockResolvedValue(
        storedTask(publicWorkMadeBy("sokoBot", null)),
      );

      await expect(cancel()).rejects.toThrow(/owner's own Tasks/);
      expect(applyGuardedTaskStatusUpdateMock).not.toHaveBeenCalled();
    });
  });

  describe("resuming a human-assigned Task", () => {
    function resume() {
      return new SokoBotRuntimeService()["replyToTask"](
        {
          provenance: { network: "mainnet" },
          turn: {
            id: SCOPE.turnId,
            sokoBotId: SCOPE.sokoBotId,
            actingUserId: SCOPE.userId,
            requestedByUserId: SCOPE.userId,
            workspaceId: SCOPE.workspaceId,
          },
          reader: {
            userId: SCOPE.userId,
            audience: undefined,
            sharedScope: null,
          },
        } as never,
        {
          taskId: "task_1",
          comment: "Use accessible sources and label gaps.",
          status: "READY",
        },
        "call_resume_human",
      );
    }

    it("reads the human assignee and delivers recovery guidance with READY", async () => {
      transactionTaskFindFirstMock.mockResolvedValue({
        id: "task_1",
        name: "Research",
        ownerId: SCOPE.userId,
        status: TaskStatus.FAILED,
        assigneeId: null,
        assigneeSokoBotId: null,
        assigneeUserId: "human_1",
      });
      await expect(resume()).resolves.toMatchObject({
        id: "task_1",
        status: TaskStatus.READY,
        commented: true,
        statusChanged: true,
      });
      expect(transactionTaskFindFirstMock).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({ assigneeUserId: true }),
          where: expect.objectContaining({
            workspaceId: SCOPE.workspaceId,
            archivedAt: null,
          }),
        }),
      );
      expect(transactionTaskEventCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({
          status: TaskStatus.READY,
          comment: "Use accessible sources and label gaps.",
        }),
        select: { id: true },
      });
      expect(applyGuardedTaskStatusUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          expectedStatus: TaskStatus.FAILED,
          eventStatus: TaskStatus.READY,
        }),
      );
    });

    it("still refuses to resume a Task with no kind of assignee", async () => {
      transactionTaskFindFirstMock.mockResolvedValue({
        id: "task_1",
        name: "Research",
        ownerId: SCOPE.userId,
        status: TaskStatus.FAILED,
        assigneeId: null,
        assigneeSokoBotId: null,
        assigneeUserId: null,
      });
      await expect(resume()).rejects.toThrow("Task has no assignee");
      expect(transactionTaskEventCreateMock).not.toHaveBeenCalled();
      expect(applyGuardedTaskStatusUpdateMock).not.toHaveBeenCalled();
    });

    it("does not resume a human-assigned Task outside the reader's visibility", async () => {
      transactionTaskFindFirstMock.mockResolvedValue(null);
      await expect(resume()).rejects.toThrow("Task not found");
      expect(transactionTaskEventCreateMock).not.toHaveBeenCalled();
      expect(applyGuardedTaskStatusUpdateMock).not.toHaveBeenCalled();
    });
  });

  it("resumes its own assigned Task and fans out the soko bot event", async () => {
    transactionTaskFindFirstMock.mockResolvedValue({
      id: "task_1",
      name: "Launch",
      status: TaskStatus.INPUT_REQUIRED,
      ownerId: SCOPE.userId,
      assigneeId: null,
      assigneeSokoBotId: SCOPE.sokoBotId,
    });

    const result = await new SokoBotRuntimeService()["replyToTask"](
      {
        provenance: { network: "mainnet" },
        turn: {
          id: SCOPE.turnId,
          sokoBotId: SCOPE.sokoBotId,
          actingUserId: SCOPE.userId,
          requestedByUserId: SCOPE.userId,
          workspaceId: SCOPE.workspaceId,
        },
        reader: {
          userId: SCOPE.userId,
          audience: undefined,
          sharedScope: null,
        },
      } as never,
      { taskId: "task_1", comment: "Inputs received", status: "READY" },
      "call_reply",
    );

    expect(result).toMatchObject({ id: "task_1", status: "READY" });
    expect(transactionTaskEventCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        taskId: "task_1",
        status: TaskStatus.READY,
        sokoBotId: SCOPE.sokoBotId,
      }),
      select: { id: true },
    });
    expect(publishTaskEventDataMock).not.toHaveBeenCalled();
    expect(notifyTaskStatusEventMock).not.toHaveBeenCalled();
    expect(transactionToolCallUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          disposition: "APPLIED",
          verification: "LOCAL_TRANSACTION",
          effectEventId: "event_1",
        }),
      }),
    );
  });

  it("limits Task updates to DRAFT and READY records", async () => {
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["update_task"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        archivedAt: null,
        status: "RUNNING",
      },
    });
    toolCallFindUniqueMock.mockResolvedValue(null);
    transactionTaskFindFirstMock.mockResolvedValue(null);

    const service = new SokoBotRuntimeService();
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "update_task",
        toolCallId: "call_2",
        input: { taskId: "task_1", name: "Changed" },
      }),
    ).rejects.toThrow("Task not found");

    // The lookup no longer filters by status: a Task in the wrong state has
    // to be told apart from one that does not exist, or the bot is told its
    // own id is wrong and makes a duplicate.
    expect(transactionTaskFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.not.objectContaining({ status: expect.anything() }),
      }),
    );
  });

  it("says a Task is in the wrong state rather than calling it missing", async () => {
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Assign it",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["update_task"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      classification: { confidence: 1 },
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: { archivedAt: null, status: "RUNNING" },
    });
    toolCallFindUniqueMock.mockResolvedValue(null);
    transactionTaskFindFirstMock.mockResolvedValue({
      id: "task_1",
      status: "FAILED",
      ownerId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
    });

    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "update_task",
        toolCallId: "call_state",
        input: { taskId: "task_1", name: "Changed" },
      }),
    ).rejects.toThrow(/FAILED/);
  });

  it("denies a Task mutation after workspace access is revoked", async () => {
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["update_task"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        archivedAt: null,
        status: "RUNNING",
      },
    });
    toolCallFindUniqueMock.mockResolvedValue(null);
    transactionWorkspaceFindFirstMock.mockResolvedValue(null);

    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "update_task",
        toolCallId: "call_revoked_workspace",
        input: { taskId: "task_1", name: "Changed" },
      }),
    ).rejects.toThrow("Workspace access is no longer available");

    expect(transactionTurnLockMock).toHaveBeenCalledTimes(3);
    expect(transactionTaskFindFirstMock).not.toHaveBeenCalled();
  });
});

describe("SokoBotRuntimeService memory updates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEnvMock.mockReturnValue({
      SOKO_BOT_ENABLED: true,
      SOKO_BOT_EVE_PROJECT_ID: "prj_soko_bot",
      SOKO_BOT_EVE_ENVIRONMENT: "production",
    });
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["update_memory"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        archivedAt: null,
        status: "RUNNING",
      },
    });
    toolCallFindUniqueMock.mockResolvedValue(null);
    toolCallCreateMock.mockResolvedValue({});
    toolCallUpdateMock.mockResolvedValue({});
    toolCallUpdateManyMock.mockResolvedValue({ count: 1 });
    transactionWorkspaceFindFirstMock.mockResolvedValue({
      id: SCOPE.workspaceId,
      organizationId: null,
    });
    workspaceFindFirstMock.mockResolvedValue({
      id: SCOPE.workspaceId,
      organizationId: null,
    });
    transactionTurnFindFirstMock.mockResolvedValue({ id: SCOPE.turnId });
    transactionBotUpdateMock.mockResolvedValue({});
    transactionToolCallUpdateMock.mockResolvedValue({});
  });

  it("rejects secret-bearing memory before persistence", async () => {
    transactionBotFindUniqueOrThrowMock.mockResolvedValue({ memoryVersion: 1 });

    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "update_memory",
        toolCallId: "memory_secret",
        input: {
          markdown: memoryMarkdown(
            "Database password: correct-horse-battery-staple",
          ),
        },
      }),
    ).rejects.toThrow(SokoBotRuntimeValidationError);

    expect(transactionMemoryRevisionCreateMock).not.toHaveBeenCalled();
    expect(transactionBotUpdateMock).not.toHaveBeenCalled();
  });

  it("allows repeated updates when latest memory revision belongs to same turn", async () => {
    transactionBotFindUniqueOrThrowMock
      .mockResolvedValueOnce({ memoryVersion: 1 })
      .mockResolvedValueOnce({ memoryVersion: 2 });
    transactionMemoryRevisionFindUniqueMock.mockResolvedValue({
      sourceTurnId: SCOPE.turnId,
    });
    transactionMemoryRevisionCreateMock
      .mockResolvedValueOnce({
        id: "01960001-0001-7001-8001-000000000021",
        version: 2,
        hash: "hash_2",
        markdown: memoryMarkdown("Ship launch"),
      })
      .mockResolvedValueOnce({
        id: "01960001-0001-7001-8001-000000000022",
        version: 3,
        hash: "hash_3",
        markdown: memoryMarkdown("Ship launch safely"),
      });
    const service = new SokoBotRuntimeService();

    await service.executeTool({
      ...SCOPE,
      capability: "update_memory",
      toolCallId: "memory_1",
      input: { markdown: memoryMarkdown("Ship launch") },
    });
    await service.executeTool({
      ...SCOPE,
      capability: "update_memory",
      toolCallId: "memory_2",
      input: { markdown: memoryMarkdown("Ship launch safely") },
    });

    expect(transactionMemoryRevisionFindUniqueMock).toHaveBeenCalledWith({
      where: {
        sokoBotId_version: { sokoBotId: SCOPE.sokoBotId, version: 2 },
      },
      select: { sourceTurnId: true },
    });
    expect(transactionMemoryRevisionCreateMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          sourceTurnId: SCOPE.turnId,
          version: 3,
        }),
      }),
    );
  });

  it("refuses to rewrite memory the turn saw only part of, until it reads it", async () => {
    transactionBotFindUniqueOrThrowMock.mockResolvedValue({ memoryVersion: 1 });
    transactionSnapshotFindUniqueMock.mockResolvedValue({
      omissions: { memory: 4_000 },
    });
    transactionToolCallFindManyMock.mockResolvedValueOnce([]);
    const write = () =>
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "update_memory",
        toolCallId: "memory_partial",
        input: { markdown: memoryMarkdown("Ship launch") },
      });

    await expect(write()).rejects.toThrow("Call read_memory");
    expect(transactionMemoryRevisionCreateMock).not.toHaveBeenCalled();

    transactionToolCallFindManyMock.mockResolvedValueOnce([
      { toolCallId: "call_read" },
    ]);
    transactionMemoryRevisionCreateMock.mockResolvedValue({
      id: "01960001-0001-7001-8001-000000000023",
      version: 2,
      hash: "hash_2",
      markdown: memoryMarkdown("Ship launch"),
    });
    await write();
    expect(transactionMemoryRevisionCreateMock).toHaveBeenCalledOnce();
    transactionSnapshotFindUniqueMock.mockResolvedValue(null);
  });

  it("rereads the pinned revision whole when a read_memory call is replayed", async () => {
    const titles = [
      "Active goals",
      "Decisions",
      "Preferences",
      "Follow-ups",
      "Blockers",
    ];
    const lastEntry = "Never publish before the owner approves.";
    const stored = [
      "# Soko Bot memory",
      ...titles.map((title, section) =>
        [
          `## ${title}`,
          ...Array.from({ length: 12 }, (_, index) =>
            section === 4 && index === 11
              ? `- ${lastEntry}`
              : `- ${title} ${index}: ${'say "yes" at C:\\share, '.repeat(10)}`,
          ),
        ].join("\n"),
      ),
      "",
    ].join("\n\n");
    const revisionId = "01960001-0001-7001-8001-000000000031";
    const firstRead = {
      id: revisionId,
      version: 3,
      hash: "hash_3",
      markdown: stored,
    };
    expect(Buffer.byteLength(stored, "utf8")).toBeLessThanOrEqual(16_384);
    // What the first read left on its row: the bounded audit copy.
    const auditCopy = (
      await import("@/lib/soko-bot/persisted-value")
    ).persistedToolResult(firstRead) as Record<string, unknown>;
    expect(auditCopy.markdown).toBeUndefined();
    const turn = await turnFindUniqueMock();
    turnFindUniqueMock.mockResolvedValue({
      ...turn,
      capabilityNames: ["read_memory", "update_memory"],
    });
    toolCallFindUniqueMock.mockResolvedValue({
      inputHash: createHash("sha256").update(canonicalJson({})).digest("hex"),
      capability: "read_memory",
      status: "COMPLETED",
      result: auditCopy,
      toolCallId: "call_read",
      turnId: SCOPE.turnId,
    });
    memoryRevisionFindFirstMock.mockResolvedValue({
      id: revisionId,
      version: 3,
      hash: "hash_3",
      markdown: stored,
    });

    const replayed = (await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "read_memory",
      toolCallId: "call_read",
      input: {},
    })) as { markdown: string };

    expect(memoryRevisionFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { sokoBotId: SCOPE.sokoBotId, id: revisionId },
      }),
    );
    expect(replayed.markdown).toContain(lastEntry);
    expect(replayed.markdown.length).toBeGreaterThan(14_000);

    // The first response was lost; the retry is what the model read. Its
    // rewrite passes the guard and keeps the whole document.
    toolCallFindUniqueMock.mockResolvedValue(null);
    transactionSnapshotFindUniqueMock.mockResolvedValue({
      omissions: { memory: 8_000 },
    });
    transactionToolCallFindManyMock.mockResolvedValueOnce([
      { toolCallId: "call_read" },
    ]);
    transactionBotFindUniqueOrThrowMock.mockResolvedValue({ memoryVersion: 1 });
    transactionMemoryRevisionCreateMock.mockImplementation(
      async ({ data }: { data: { markdown: string } }) => ({
        id: "01960001-0001-7001-8001-000000000033",
        version: 2,
        hash: "hash_4",
        markdown: data.markdown,
      }),
    );
    const rewrite = replayed.markdown.replace(
      "Active goals 0:",
      "Active goals 0 (renamed):",
    );
    const saved = (await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "update_memory",
      toolCallId: "call_write",
      input: { markdown: rewrite },
    })) as { markdown: string };
    expect(saved.markdown).toContain(lastEntry);
    expect(saved.markdown).toContain("Active goals 0 (renamed):");
    transactionSnapshotFindUniqueMock.mockResolvedValue(null);
    transactionMemoryRevisionCreateMock.mockReset();
  });

  it("replays a read that found no memory as none, though a revision was saved since", async () => {
    const turn = await turnFindUniqueMock();
    turnFindUniqueMock.mockResolvedValue({
      ...turn,
      capabilityNames: ["read_memory", "update_memory"],
    });
    toolCallFindUniqueMock.mockResolvedValue({
      inputHash: createHash("sha256").update(canonicalJson({})).digest("hex"),
      capability: "read_memory",
      status: "COMPLETED",
      result: null,
      toolCallId: "call_empty",
      turnId: SCOPE.turnId,
    });
    memoryRevisionFindFirstMock.mockClear();
    memoryRevisionFindFirstMock.mockResolvedValue({
      id: "01960001-0001-7001-8001-000000000032",
      version: 1,
      hash: "hash_1",
      markdown: memoryMarkdown("Saved after the first read"),
    });

    const replayed = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "read_memory",
      toolCallId: "call_empty",
      input: {},
    });

    expect(replayed).toBeNull();
    expect(memoryRevisionFindFirstMock).not.toHaveBeenCalled();
  });

  it("keeps optimistic conflict when another turn changed memory", async () => {
    transactionBotFindUniqueOrThrowMock.mockResolvedValue({ memoryVersion: 2 });
    transactionMemoryRevisionFindUniqueMock.mockResolvedValue({
      sourceTurnId: "01960001-0001-7001-8001-000000000099",
    });

    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "update_memory",
        toolCallId: "memory_conflict",
        input: { markdown: memoryMarkdown("Overwrite another turn") },
      }),
    ).rejects.toThrow(SokoBotRuntimeConflictError);

    expect(transactionMemoryRevisionCreateMock).not.toHaveBeenCalled();
  });
});

describe("SokoBotRuntimeService hire decisions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transactionToolCallFindUniqueMock.mockResolvedValue(null);
    transactionTurnFindFirstMock.mockResolvedValue({ id: SCOPE.turnId });
    decisionFindFirstMock.mockResolvedValue(hireDecision());
    decisionUpdateManyMock.mockResolvedValue({ count: 1 });
    botFindFirstMock.mockResolvedValue(botRow());
    workspaceFindFirstMock.mockResolvedValue({
      id: SCOPE.workspaceId,
      organizationId: null,
    });
    transactionMock.mockImplementation(async (operations: Promise<unknown>[]) =>
      Promise.all(operations),
    );
    delegationFindUniqueMock.mockResolvedValue(null);
    delegationCreateMock.mockResolvedValue({});
    delegationUpdateMock.mockResolvedValue({});
    delegationUpdateManyMock.mockResolvedValue({ count: 1 });
    hireAttachExecuteRawMock.mockResolvedValue(1);
    subtaskMove.executeRaw.mockResolvedValue(1);
    transactionDelegationUpdateManyMock.mockResolvedValue({ count: 1 });
    transactionBotFindFirstMock.mockResolvedValue(botRow());
    createAgentClientMock.mockReturnValue({
      provideJobInput: provideJobInputMock,
    });
    provideJobInputMock.mockResolvedValue({
      isErr: () => false,
      value: { input_hash: "input-hash", signature: "input-signature" },
    });
    jobInputCreateMock.mockResolvedValue({ id: "input_1" });
    jobInputFindManyMock.mockResolvedValue([]);
    jobInputFindUniqueMock.mockResolvedValue(null);
    createAgentJobForUserMock.mockImplementation(
      async (input: {
        beforeSellerStart?: (cents: bigint) => Promise<void>;
        afterLocalJobCreate?: (
          job: { id: string },
          tx: {
            sokoBotToolCall: { upsert: typeof toolCallCreateMock };
            $executeRaw: typeof hireAttachExecuteRawMock;
          },
        ) => Promise<void>;
      }) => {
        await input.beforeSellerStart?.(0n);
        const job = { id: "job_1" };
        await input.afterLocalJobCreate?.(job, {
          sokoBotToolCall: { upsert: toolCallCreateMock },
          $executeRaw: hireAttachExecuteRawMock,
        });
        return job;
      },
    );
    decisionUpdateMock.mockResolvedValue({
      ...hireDecision("PROCESSING"),
      status: "ACCEPTED",
      resultingEntityId: "job_1",
    });
  });

  it("retains UNKNOWN external receipts instead of dispatching again", async () => {
    transactionToolCallFindUniqueMock.mockResolvedValue({
      id: "uncertain",
      status: "PENDING",
      disposition: "UNKNOWN",
    });
    await expect(
      new SokoBotRuntimeService().resolveDecision(
        SCOPE.userId,
        DECISION_ID,
        true,
      ),
    ).rejects.toThrow("requires reconciliation");
    expect(transactionToolCallCreateMock).not.toHaveBeenCalled();
    expect(hireAttachExecuteRawMock).not.toHaveBeenCalled();
    expect(decisionUpdateManyMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "PENDING" }),
      }),
    );
  });

  it("refuses a Preprod confirmation of a Mainnet hire before seller preflight", async () => {
    await expect(
      new SokoBotRuntimeService().resolveDecision(
        SCOPE.userId,
        DECISION_ID,
        true,
        true,
        { id: "confirmation", network: "preprod", preprodGeneration: 3 },
      ),
    ).rejects.toMatchObject({ kind: "soko_bot_network_stale" });
    expect(createAgentJobForUserMock).not.toHaveBeenCalled();
    expect(decisionUpdateManyMock).not.toHaveBeenCalled();
  });

  it("cancelled confirmation turn blocks external reservation", async () => {
    transactionTurnFindFirstMock.mockImplementation(
      async (args: { where: { id: string } }) =>
        args.where.id === "confirmation" ? null : { id: SCOPE.turnId },
    );
    await expect(
      new SokoBotRuntimeService().resolveDecision(
        SCOPE.userId,
        DECISION_ID,
        true,
        true,
        { id: "confirmation", network: "mainnet", preprodGeneration: null },
      ),
    ).rejects.toThrow("Confirmation turn is no longer writable");
    expect(transactionToolCallCreateMock).not.toHaveBeenCalled();
    expect(hireAttachExecuteRawMock).not.toHaveBeenCalled();
  });

  it("reserves an approved hire before starting its Agent Job", async () => {
    const sellerStartMock = vi.fn();
    createAgentJobForUserMock.mockImplementationOnce(
      async (input: {
        beforeSellerStart?: (cents: bigint) => Promise<void>;
        afterLocalJobCreate?: (
          job: { id: string },
          tx: {
            sokoBotToolCall: { upsert: typeof toolCallCreateMock };
            $executeRaw: typeof hireAttachExecuteRawMock;
          },
        ) => Promise<void>;
      }) => {
        await input.beforeSellerStart?.(0n);
        sellerStartMock();
        const job = { id: "job_1" };
        await input.afterLocalJobCreate?.(job, {
          sokoBotToolCall: { upsert: toolCallCreateMock },
          $executeRaw: hireAttachExecuteRawMock,
        });
        return job;
      },
    );
    const resolved = await new SokoBotRuntimeService().resolveDecision(
      SCOPE.userId,
      DECISION_ID,
      true,
    );

    expect(resolved).toMatchObject({
      status: "ACCEPTED",
      resultingEntityId: "job_1",
    });
    expect(transactionToolCallCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          disposition: "UNKNOWN",
          verification: "NONE",
        }),
      }),
    );
    expect(
      transactionToolCallCreateMock.mock.invocationCallOrder[0],
    ).toBeLessThan(sellerStartMock.mock.invocationCallOrder[0] ?? 0);
    expect(toolCallCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          disposition: "APPLIED",
          verification: "PROVIDER_ACK",
          targetId: "job_1",
        }),
      }),
    );

    expect(delegationCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        turnId: SCOPE.turnId,
        toolCallId: `decision:${DECISION_ID}`,
        outcome: "processing",
        error: expect.any(String),
      }),
    });
    const reservation = JSON.parse(
      delegationCreateMock.mock.calls[0]?.[0]?.data.error,
    );
    expect(reservation).toMatchObject({
      version: 1,
      attemptId: expect.any(String),
      reservedAt: expect.any(String),
      proposalHash: expect.any(String),
    });
    expect(delegationCreateMock.mock.invocationCallOrder[0]).toBeLessThan(
      sellerStartMock.mock.invocationCallOrder[0] ?? 0,
    );
    expect(transactionTurnLockMock.mock.invocationCallOrder[0]).toBeLessThan(
      sellerStartMock.mock.invocationCallOrder[0] ?? 0,
    );
    expect(transactionBotFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: TURN_BOT_WHERE }),
    );
    expect(hireAttachExecuteRawMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "mainnet",
      expect.any(Date),
      SCOPE.turnId,
      `decision:${DECISION_ID}`,
      delegationCreateMock.mock.calls[0]?.[0]?.data.error,
    );
    expect(sellerStartMock.mock.invocationCallOrder[0]).toBeLessThan(
      hireAttachExecuteRawMock.mock.invocationCallOrder[0] ?? 0,
    );
    expect(hireAttachExecuteRawMock).toHaveBeenCalledWith(
      expect.objectContaining({
        values: ["mainnet", "job_1", SCOPE.turnId, `decision:${DECISION_ID}`],
      }),
    );
  });

  it("charges a hire with its bot's Project, though the hire names none", async () => {
    // Cuso's Project credits pay for his hires (ADR 0067).
    botFindFirstMock.mockResolvedValue(botRow({ projectId: "project_cuso" }));

    await new SokoBotRuntimeService().resolveDecision(
      SCOPE.userId,
      DECISION_ID,
      true,
    );

    expect(createAgentJobForUserMock).toHaveBeenCalledWith(
      expect.objectContaining({
        creditProjectId: "project_cuso",
        agentInput: expect.not.objectContaining({
          projectId: expect.anything(),
        }),
      }),
    );
  });

  it("charges a personal bot's hire with the Job's own Project", async () => {
    // Only a bot's own Project overrides the Job's (SOKD-179, SOKD-180).
    const JOB_PROJECT_ID = "01960001-0001-7001-8001-0000000000b1";
    decisionFindFirstMock.mockResolvedValue({
      ...hireDecision(),
      proposal: { ...hireDecision().proposal, projectId: JOB_PROJECT_ID },
    });

    await new SokoBotRuntimeService().resolveDecision(
      SCOPE.userId,
      DECISION_ID,
      true,
    );

    const input = createAgentJobForUserMock.mock.calls[0]?.[0];
    expect(input?.agentInput.projectId).toBe(JOB_PROJECT_ID);
    // undefined, not null: null would charge the pool only.
    expect(input?.creditProjectId).toBeUndefined();
  });

  it("never returns a hire to PENDING after seller-side execution starts", async () => {
    decisionUpdateMock.mockRejectedValueOnce(
      new Error("database connection lost after Job creation"),
    );

    await expect(
      new SokoBotRuntimeService().resolveDecision(
        SCOPE.userId,
        DECISION_ID,
        true,
      ),
    ).rejects.toThrow("database connection lost");

    expect(createAgentJobForUserMock).toHaveBeenCalledOnce();
    expect(decisionUpdateManyMock).toHaveBeenCalledOnce();
    expect(decisionUpdateManyMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "PENDING" }),
      }),
    );
    expect(decisionUpdateManyMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "EXPIRED" }),
      }),
    );
    expect(delegationUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ outcome: "ambiguous" }),
      }),
    );
  });

  it("returns a hire to PENDING when preflight fails before seller execution", async () => {
    createAgentJobForUserMock.mockRejectedValueOnce(
      new Error("Credit cost exceeds maximum accepted credits"),
    );

    await expect(
      new SokoBotRuntimeService().resolveDecision(
        SCOPE.userId,
        DECISION_ID,
        true,
      ),
    ).rejects.toThrow("Credit cost exceeds maximum accepted credits");

    expect(delegationCreateMock).not.toHaveBeenCalled();
    expect(decisionUpdateManyMock).toHaveBeenLastCalledWith({
      where: { id: DECISION_ID, status: "PROCESSING" },
      data: { status: "PENDING", resolvedByUserId: null },
    });
  });

  it("recovers a processing decision from its exact Delegation Job link", async () => {
    decisionFindFirstMock.mockResolvedValue(hireDecision("PROCESSING"));
    delegationFindUniqueMock.mockResolvedValue({ jobLink: { jobId: "job_1" } });

    const resolved = await new SokoBotRuntimeService().resolveDecision(
      SCOPE.userId,
      DECISION_ID,
      true,
    );

    expect(resolved).toMatchObject({
      status: "ACCEPTED",
      resultingEntityId: "job_1",
    });
    expect(createAgentJobForUserMock).not.toHaveBeenCalled();
    expect(jobInputFindManyMock).not.toHaveBeenCalled();
    expect(decisionUpdateManyMock).not.toHaveBeenCalled();
    expect(hireAttachExecuteRawMock).toHaveBeenCalledWith(
      expect.objectContaining({
        values: ["mainnet", "job_1", SCOPE.turnId, `decision:${DECISION_ID}`],
      }),
    );
  });

  it("keeps an unlinked ambiguous processing hire recoverable", async () => {
    decisionFindFirstMock.mockResolvedValue(hireDecision("PROCESSING"));
    delegationFindUniqueMock.mockResolvedValue({
      jobId: "column-only",
      jobLink: null,
    });

    await expect(
      new SokoBotRuntimeService().resolveDecision(
        SCOPE.userId,
        DECISION_ID,
        true,
      ),
    ).rejects.toThrow("processing outcome is ambiguous");

    expect(createAgentJobForUserMock).not.toHaveBeenCalled();
    expect(decisionUpdateManyMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "EXPIRED" }),
      }),
    );
  });

  it("does not infer a processing hire from matching input shape", async () => {
    const proposal = hireDecision("PROCESSING").proposal;
    const proposalHash = createHash("sha256")
      .update(`hire_agent:${canonicalJson(proposal)}`)
      .digest("hex");
    decisionFindFirstMock.mockResolvedValue(hireDecision("PROCESSING"));
    delegationFindUniqueMock.mockResolvedValue({
      jobLink: null,
      outcome: "ambiguous",
      error: JSON.stringify({
        version: 1,
        attemptId: "attempt_1",
        reservedAt: "2026-08-18T10:00:00.000Z",
        proposalHash,
      }),
    });
    jobInputFindManyMock.mockResolvedValue([
      { event: { jobId: "job_recovered" } },
    ]);
    await expect(
      new SokoBotRuntimeService().resolveDecision(
        SCOPE.userId,
        DECISION_ID,
        true,
      ),
    ).rejects.toThrow("Pending decision processing outcome is ambiguous");

    expect(createAgentJobForUserMock).not.toHaveBeenCalled();
    expect(jobInputFindManyMock).not.toHaveBeenCalled();
    expect(decisionUpdateMock).not.toHaveBeenCalled();
  });

  it("assigns through shared assignee and status-event policy once accepted", async () => {
    decisionFindFirstMock.mockResolvedValue({
      ...hireDecision("PENDING"),
      toolName: "assign_task",
      proposal: { taskId: "task_1", coworkerId: "coworker_1", ready: true },
      turn: {
        capabilityNames: ["assign_task"],
        eveSessionId: SCOPE.sessionId,
      },
    });
    transactionTaskFindFirstMock.mockResolvedValue({
      id: "task_1",
      ownerId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["create_task"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      status: TaskStatus.DRAFT,
      assigneeId: null,
    });
    transactionTaskUpdateMock.mockResolvedValue({
      id: "task_1",
      name: "Launch",
      status: TaskStatus.READY,
      assigneeId: "coworker_1",
    });
    decisionUpdateMock.mockResolvedValue({
      status: "ACCEPTED",
      resultingEntityId: "task_1",
    });

    const resolved = await new SokoBotRuntimeService().resolveDecision(
      SCOPE.userId,
      DECISION_ID,
      true,
    );

    expect(resolved).toMatchObject({
      status: "ACCEPTED",
      resultingEntityId: "task_1",
    });
    expect(requireTaskAssignableCoworkerMock).toHaveBeenCalledWith(
      "coworker_1",
      SCOPE.workspaceId,
      expect.anything(),
      { kind: "soko_bot", sokoBotId: SCOPE.sokoBotId },
    );
    expect(transactionTaskUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          assigneeId: "coworker_1",
          status: TaskStatus.READY,
        }),
      }),
    );
  });

  it("limits accepted Task assignment to pre-execution records", async () => {
    decisionFindFirstMock.mockResolvedValue({
      ...hireDecision("PENDING"),
      toolName: "assign_task",
      proposal: { taskId: "task_1", coworkerId: "coworker_1", ready: true },
      turn: {
        capabilityNames: ["assign_task"],
        eveSessionId: SCOPE.sessionId,
      },
    });
    transactionTaskFindFirstMock.mockResolvedValue(null);

    await expect(
      new SokoBotRuntimeService().resolveDecision(
        SCOPE.userId,
        DECISION_ID,
        true,
      ),
    ).rejects.toThrow("Task not found");

    // Status is enforced after the lookup, not inside it — see the update
    // case above for why conflating the two misled the bot.
    expect(transactionTaskFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.not.objectContaining({ status: expect.anything() }),
      }),
    );
  });

  it("finalizes a processing task from its durable Task link", async () => {
    decisionFindFirstMock.mockResolvedValue({
      ...hireDecision("PROCESSING"),
      toolName: "create_task",
      proposal: { name: "Launch", status: "DRAFT" },
      turn: {
        capabilityNames: ["create_task"],
        eveSessionId: SCOPE.sessionId,
      },
    });
    delegationFindUniqueMock.mockResolvedValue({ taskId: "task_1" });
    decisionUpdateMock.mockResolvedValue({
      status: "ACCEPTED",
      resultingEntityId: "task_1",
    });

    const resolved = await new SokoBotRuntimeService().resolveDecision(
      SCOPE.userId,
      DECISION_ID,
      true,
    );

    expect(resolved).toMatchObject({
      status: "ACCEPTED",
      resultingEntityId: "task_1",
    });
    expect(transactionTaskCreateMock).not.toHaveBeenCalled();
  });

  it("resumes a processing Task decision when atomic delegation is absent", async () => {
    decisionFindFirstMock.mockResolvedValue({
      ...hireDecision("PROCESSING"),
      toolName: "create_task",
      proposal: { name: "Launch", status: "DRAFT" },
      turn: {
        capabilityNames: ["create_task"],
        eveSessionId: SCOPE.sessionId,
      },
    });
    delegationFindUniqueMock.mockResolvedValue(null);
    transactionWorkspaceFindFirstMock.mockResolvedValue({
      id: SCOPE.workspaceId,
      organizationId: null,
    });
    transactionTaskCreateMock.mockResolvedValue({
      id: "task_resumed",
      name: "Launch",
      status: "DRAFT",
      assigneeId: null,
    });
    decisionUpdateMock.mockResolvedValue({
      status: "ACCEPTED",
      resultingEntityId: "task_resumed",
    });

    const resolved = await new SokoBotRuntimeService().resolveDecision(
      SCOPE.userId,
      DECISION_ID,
      true,
    );

    expect(resolved).toMatchObject({ resultingEntityId: "task_resumed" });
    expect(transactionTurnLockMock).toHaveBeenCalledOnce();
    expect(transactionTaskCreateMock).toHaveBeenCalledOnce();
    expect(decisionUpdateManyMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: "PENDING" } }),
    );
  });

  it("finalizes processing job input from its durable receipt", async () => {
    decisionFindFirstMock.mockResolvedValue(provideInputDecision("PROCESSING"));
    delegationFindUniqueMock.mockResolvedValue(null);
    jobInputFindUniqueMock.mockResolvedValue({ id: "input_1" });
    decisionUpdateMock.mockResolvedValue({
      status: "ACCEPTED",
      resultingEntityId: "input_1",
    });

    const resolved = await new SokoBotRuntimeService().resolveDecision(
      SCOPE.userId,
      DECISION_ID,
      true,
    );

    expect(resolved).toMatchObject({
      status: "ACCEPTED",
      resultingEntityId: "input_1",
    });
    expect(provideJobInputMock).not.toHaveBeenCalled();
    expect(delegationUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ outcome: "accepted", error: null }),
      }),
    );
  });

  it.each([
    ["unreachable", "PENDING", "failed"],
    ["ambiguous", "PROCESSING", "ambiguous"],
    ["invalid-response", "PROCESSING", "ambiguous"],
  ] as const)(
    "handles %s provide_input failure without stuck PROCESSING",
    async (kind, decisionStatus, outcome) => {
      decisionFindFirstMock.mockResolvedValue(provideInputDecision());
      jobEventFindFirstMock.mockResolvedValue({
        id: "event_1",
        input: null,
        inputSchema: JSON.stringify({ input_data: [] }),
        job: {
          id: "job_1",
          agentJobId: "seller-job-1",
          agentBlockchainIdentifier: null,
          agentApiBaseUrl: null,
          agent: {
            id: "agent_1",
            name: "Agent",
            blockchainIdentifier: "seller-agent-1",
            apiBaseUrl: "https://agent.example.com",
            metadataOverride: null,
          },
        },
      });
      provideJobInputMock.mockResolvedValue({
        isErr: () => true,
        error: { kind, message: `seller ${kind}` },
      });

      await expect(
        new SokoBotRuntimeService().resolveDecision(
          SCOPE.userId,
          DECISION_ID,
          true,
        ),
      ).rejects.toThrow(`seller ${kind}`);

      expect(transactionToolCallCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            disposition: "UNKNOWN",
            verification: "NONE",
          }),
        }),
      );
      expect(
        transactionToolCallCreateMock.mock.invocationCallOrder[0],
      ).toBeLessThan(provideJobInputMock.mock.invocationCallOrder[0] ?? 0);
      if (kind === "unreachable") {
        expect(toolCallUpdateManyMock).toHaveBeenCalledWith(
          expect.objectContaining({
            data: {
              status: "FAILED",
              disposition: "REJECTED",
              verification: "NONE",
            },
          }),
        );
      } else {
        expect(toolCallUpdateManyMock).not.toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ disposition: "REJECTED" }),
          }),
        );
      }
      expect(delegationUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ outcome }),
        }),
      );
      expect(decisionUpdateManyMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: decisionStatus }),
        }),
      );
    },
  );

  it("keeps accepted input recoverable when local receipt persistence fails", async () => {
    decisionFindFirstMock.mockResolvedValue(provideInputDecision());
    jobEventFindFirstMock.mockResolvedValue({
      id: "event_1",
      input: null,
      inputSchema: JSON.stringify({ input_data: [] }),
      job: {
        id: "job_1",
        agentJobId: "seller-job-1",
        agentBlockchainIdentifier: null,
        agentApiBaseUrl: null,
        agent: {
          id: "agent_1",
          name: "Agent",
          blockchainIdentifier: "seller-agent-1",
          apiBaseUrl: "https://agent.example.com",
          metadataOverride: null,
        },
      },
    });
    jobInputCreateMock.mockRejectedValue(new Error("receipt write failed"));

    await expect(
      new SokoBotRuntimeService().resolveDecision(
        SCOPE.userId,
        DECISION_ID,
        true,
      ),
    ).rejects.toThrow("receipt write failed");

    expect(delegationUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ outcome: "ambiguous" }),
      }),
    );
    expect(decisionUpdateManyMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "EXPIRED" }),
      }),
    );
  });

  it("retries an explicitly failed input reservation without duplicate Delegation", async () => {
    decisionFindFirstMock.mockResolvedValue(provideInputDecision());
    delegationFindUniqueMock.mockResolvedValue({ outcome: "failed" });
    jobEventFindFirstMock.mockResolvedValue({
      id: "event_1",
      input: null,
      inputSchema: JSON.stringify({ input_data: [] }),
      job: {
        id: "job_1",
        agentJobId: "seller-job-1",
        agentBlockchainIdentifier: null,
        agentApiBaseUrl: null,
        agent: {
          id: "agent_1",
          name: "Agent",
          blockchainIdentifier: "seller-agent-1",
          apiBaseUrl: "https://agent.example.com",
          metadataOverride: null,
        },
      },
    });

    await new SokoBotRuntimeService().resolveDecision(
      SCOPE.userId,
      DECISION_ID,
      true,
    );

    expect(delegationCreateMock).not.toHaveBeenCalled();
    expect(transactionDelegationUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ outcome: "failed" }),
        data: expect.objectContaining({
          outcome: "processing",
          error: expect.any(String),
        }),
      }),
    );
    expect(subtaskMove.executeRaw).not.toHaveBeenCalled();
  });

  it("allows exactly one failed-reservation retry to cross the seller fence", async () => {
    const sellerStartMock = vi.fn();
    decisionFindFirstMock.mockResolvedValue(hireDecision("PROCESSING"));
    delegationFindUniqueMock.mockResolvedValue({
      outcome: "failed",
      error: "old-attempt-fence",
    });
    transactionDelegationUpdateManyMock.mockResolvedValue({ count: 0 });
    createAgentJobForUserMock.mockImplementationOnce(
      async (input: {
        beforeSellerStart?: (cents: bigint) => Promise<void>;
      }) => {
        await input.beforeSellerStart?.(0n);
        sellerStartMock();
        return { id: "job_duplicate" };
      },
    );

    await expect(
      new SokoBotRuntimeService().resolveDecision(
        SCOPE.userId,
        DECISION_ID,
        true,
      ),
    ).rejects.toThrow(SokoBotRuntimeConflictError);

    expect(transactionDelegationUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          outcome: "failed",
          error: "old-attempt-fence",
        }),
      }),
    );
    expect(sellerStartMock).not.toHaveBeenCalled();
    expect(decisionUpdateManyMock).not.toHaveBeenCalled();
  });

  it("reserves job input before seller dispatch and never reopens afterward", async () => {
    decisionFindFirstMock.mockResolvedValue(provideInputDecision());
    jobEventFindFirstMock.mockResolvedValue({
      id: "event_1",
      input: null,
      inputSchema: { input_data: [] },
      job: {
        id: "job_1",
        agentJobId: "seller-job-1",
        agentBlockchainIdentifier: null,
        agentApiBaseUrl: null,
        agent: {
          id: "agent_1",
          name: "Agent",
          blockchainIdentifier: "seller-agent-1",
          apiBaseUrl: "https://agent.example.com",
          metadataOverride: null,
        },
      },
    });
    provideJobInputMock.mockRejectedValue(new Error("response lost"));

    await expect(
      new SokoBotRuntimeService().resolveDecision(
        SCOPE.userId,
        DECISION_ID,
        true,
      ),
    ).rejects.toThrow("response lost");

    expect(delegationCreateMock.mock.invocationCallOrder[0]).toBeLessThan(
      provideJobInputMock.mock.invocationCallOrder[0] ?? 0,
    );
    expect(decisionUpdateManyMock).toHaveBeenCalledOnce();
    expect(decisionUpdateManyMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "PENDING" }),
      }),
    );
    expect(decisionUpdateManyMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "EXPIRED" }),
      }),
    );
    expect(subtaskMove.executeRaw).toHaveBeenCalledWith(
      expect.objectContaining({
        values: ["mainnet", "job_1", SCOPE.turnId, `decision:${DECISION_ID}`],
      }),
    );
  });

  it("reopens a hire only when seller start explicitly failed", async () => {
    createAgentJobForUserMock.mockImplementationOnce(
      async (input: {
        beforeSellerStart?: (cents: bigint) => Promise<void>;
        afterSellerStartFailure?: (failure: {
          kind: "unreachable";
          message: string;
        }) => Promise<void>;
      }) => {
        await input.beforeSellerStart?.(0n);
        await input.afterSellerStartFailure?.({
          kind: "unreachable",
          message: "Seller rejected before acceptance",
        });
        throw new Error("Seller rejected before acceptance");
      },
    );

    await expect(
      new SokoBotRuntimeService().resolveDecision(
        SCOPE.userId,
        DECISION_ID,
        true,
      ),
    ).rejects.toThrow("Seller rejected before acceptance");

    expect(delegationUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ outcome: "failed" }),
      }),
    );
    expect(decisionUpdateManyMock).toHaveBeenLastCalledWith({
      where: { id: DECISION_ID, status: "PROCESSING" },
      data: { status: "PENDING", resolvedByUserId: null },
    });
  });

  it("keeps ambiguous seller starts fenced", async () => {
    createAgentJobForUserMock.mockImplementationOnce(
      async (input: {
        beforeSellerStart?: (cents: bigint) => Promise<void>;
        afterSellerStartFailure?: (failure: {
          kind: "ambiguous";
          message: string;
        }) => Promise<void>;
      }) => {
        await input.beforeSellerStart?.(0n);
        await input.afterSellerStartFailure?.({
          kind: "ambiguous",
          message: "Seller response lost",
        });
        throw new Error("Seller response lost");
      },
    );

    await expect(
      new SokoBotRuntimeService().resolveDecision(
        SCOPE.userId,
        DECISION_ID,
        true,
      ),
    ).rejects.toThrow("Seller response lost");

    expect(delegationUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ outcome: "ambiguous" }),
      }),
    );
    expect(decisionUpdateManyMock).toHaveBeenCalledOnce();
    expect(decisionUpdateManyMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "EXPIRED" }),
      }),
    );
  });

  describe("who may reach the turn's bot", () => {
    const resolve = () =>
      new SokoBotRuntimeService().resolveDecision(
        SCOPE.userId,
        DECISION_ID,
        true,
      );

    it("asks every decision site for the bot as the decision's member", async () => {
      await expect(resolve()).resolves.toMatchObject({ status: "ACCEPTED" });
      const calls = [
        ...botFindFirstMock.mock.calls,
        ...transactionBotFindFirstMock.mock.calls,
      ];
      expect(calls).toHaveLength(3);
      for (const [args] of calls) {
        expect(args).toMatchObject({ where: TURN_BOT_WHERE });
      }
    });

    it("accepts a shared bot's decision for its member", async () => {
      botFindFirstMock.mockResolvedValue(botRow({ userId: null }));
      transactionBotFindFirstMock.mockResolvedValue(botRow({ userId: null }));
      await expect(resolve()).resolves.toMatchObject({ status: "ACCEPTED" });
      expect(createAgentJobForUserMock).toHaveBeenCalledOnce();
    });

    it.each([
      ["another user's personal bot", botRow({ userId: "someone-else" })],
      ["a bot the member no longer reaches", null],
      [
        "a shared bot outside an Organization workspace",
        botRow({ userId: null, workspace: { organizationId: null } }),
      ],
      ["a paused bot", botRow({ status: "PAUSED" })],
    ])("refuses %s before the decision runs", async (_label, bot) => {
      botFindFirstMock.mockResolvedValue(bot);
      await expect(resolve()).rejects.toThrow(
        "Soko Bot is paused or unavailable",
      );
      expect(createAgentJobForUserMock).not.toHaveBeenCalled();
    });

    it.each([
      ["another user's personal bot", botRow({ userId: "someone-else" })],
      ["a shared bot whose member left", null],
    ])("refuses %s at the seller fence", async (_label, bot) => {
      transactionBotFindFirstMock.mockResolvedValueOnce(bot);
      await expect(resolve()).rejects.toThrow(
        "Soko Bot is paused or unavailable",
      );
      expect(hireAttachExecuteRawMock).not.toHaveBeenCalled();
    });

    it("refuses at the approved mutation check when the member lost the bot", async () => {
      transactionBotFindFirstMock
        .mockResolvedValueOnce(botRow({ userId: null }))
        .mockResolvedValueOnce(null);
      await expect(resolve()).rejects.toThrow(
        "Soko Bot is paused or unavailable",
      );
      expect(hireAttachExecuteRawMock).not.toHaveBeenCalled();
    });

    it("asks the job input fence as the decision's member", async () => {
      decisionFindFirstMock.mockResolvedValue(provideInputDecision());
      jobEventFindFirstMock.mockResolvedValue({
        id: "event_1",
        input: null,
        inputSchema: { input_data: [] },
        job: {
          id: "job_1",
          agentJobId: "seller-job-1",
          agentBlockchainIdentifier: null,
          agentApiBaseUrl: null,
          agent: {
            id: "agent_1",
            name: "Agent",
            blockchainIdentifier: "seller-agent-1",
            apiBaseUrl: "https://agent.example.com",
            metadataOverride: null,
          },
        },
      });
      transactionBotFindFirstMock
        .mockResolvedValueOnce(botRow())
        .mockResolvedValueOnce(botRow({ userId: "someone-else" }));
      await expect(resolve()).rejects.toThrow(
        "Soko Bot is paused or unavailable",
      );
      expect(provideJobInputMock).not.toHaveBeenCalled();
      expect(transactionBotFindFirstMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ where: TURN_BOT_WHERE }),
      );
    });
  });
  describe("who may answer a shared bot's decision", () => {
    const ROLES: Record<string, string> = {
      [SCOPE.userId]: "member",
      other_member: "member",
      admin_1: "admin",
      owner_1: "owner",
    };
    const sharedDecision = (source: string) => ({
      ...hireDecision(),
      sokoBot: { userId: null, workspaceId: SCOPE.workspaceId },
      turn: { ...hireDecision().turn, source, chainDepth: 0 },
    });
    const resolveAs = (userId: string) =>
      new SokoBotRuntimeService().resolveDecision(userId, DECISION_ID, true);

    beforeEach(() => {
      botFindFirstMock.mockResolvedValue(botRow({ userId: null }));
      transactionBotFindFirstMock.mockResolvedValue(botRow({ userId: null }));
      memberFindFirstMock.mockImplementation(
        async (args: { where: { userId: string } }) => {
          const role = ROLES[args.where.userId];
          return role ? { role } : null;
        },
      );
    });

    it.each([
      ["the asking member", SCOPE.userId],
      ["an admin", "admin_1"],
      ["an owner", "owner_1"],
    ])(
      "lets %s accept a chat decision, run for the asking member",
      async (_label, resolver) => {
        decisionFindFirstMock.mockResolvedValue(sharedDecision("CHAT"));
        await expect(resolveAs(resolver)).resolves.toMatchObject({
          status: "ACCEPTED",
        });
        expect(createAgentJobForUserMock).toHaveBeenCalledWith(
          expect.objectContaining({
            owner: expect.objectContaining({ ownerId: SCOPE.userId }),
          }),
        );
        expect(decisionUpdateManyMock).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ resolvedByUserId: resolver }),
          }),
        );
        expect(decisionUpdateMock).toHaveBeenLastCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              status: "ACCEPTED",
              resolvedByUserId: resolver,
            }),
          }),
        );
      },
    );

    const FAILED_HIRE = { jobId: null, outcome: "failed", error: null };
    it.each([
      [
        "a recovered job",
        { jobLink: { jobId: "job_1" } },
        { jobLink: { jobId: "job_1" } },
      ],
      [
        "a job found on the second look",
        FAILED_HIRE,
        { jobLink: { jobId: "job_1" } },
      ],
      ["a retried hire", FAILED_HIRE, FAILED_HIRE],
    ])(
      "keeps the member who claimed a decision when an admin resumes it with %s",
      async (_label, firstLook, secondLook) => {
        decisionFindFirstMock.mockResolvedValue({
          ...sharedDecision("CHAT"),
          status: "PROCESSING",
          resolvedByUserId: SCOPE.userId,
        });
        delegationFindUniqueMock
          .mockResolvedValueOnce(firstLook)
          .mockResolvedValue(secondLook);
        await expect(resolveAs("admin_1")).resolves.toMatchObject({
          status: "ACCEPTED",
        });
        expect(decisionUpdateMock).toHaveBeenLastCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ resolvedByUserId: SCOPE.userId }),
          }),
        );
      },
    );

    it("records an admin who rejects a member's decision", async () => {
      decisionFindFirstMock.mockResolvedValue(sharedDecision("CHAT"));
      decisionUpdateManyMock.mockResolvedValueOnce({ count: 1 });
      await expect(
        new SokoBotRuntimeService().resolveDecision(
          "admin_1",
          DECISION_ID,
          false,
        ),
      ).resolves.toMatchObject({ status: "REJECTED" });
      expect(decisionUpdateManyMock).toHaveBeenCalledWith({
        where: { id: DECISION_ID, status: "PENDING" },
        data: expect.objectContaining({
          status: "REJECTED",
          resolvedByUserId: "admin_1",
        }),
      });
    });

    it("refuses another member a chat decision", async () => {
      decisionFindFirstMock.mockResolvedValue(sharedDecision("CHAT"));
      await expect(resolveAs("other_member")).rejects.toThrow(
        "Only the member who asked",
      );
      expect(createAgentJobForUserMock).not.toHaveBeenCalled();
      expect(decisionUpdateManyMock).not.toHaveBeenCalled();
    });

    it("hides a shared decision from a non-member", async () => {
      decisionFindFirstMock.mockResolvedValue(sharedDecision("CHAT"));
      await expect(resolveAs("outsider")).rejects.toThrow(
        "Pending decision not found",
      );
      expect(createAgentJobForUserMock).not.toHaveBeenCalled();
    });

    it.each(["SCHEDULE", "EVENT", "INGEST", "ADMIN_RETRY"])(
      "keeps a self-started %s decision for an owner or admin",
      async (source) => {
        decisionFindFirstMock.mockResolvedValue(sharedDecision(source));
        await expect(resolveAs(SCOPE.userId)).rejects.toThrow("started itself");
        expect(createAgentJobForUserMock).not.toHaveBeenCalled();
        await expect(resolveAs("admin_1")).resolves.toMatchObject({
          status: "ACCEPTED",
        });
      },
    );

    it("lets an organization admin answer a personal decision (ADR 0057)", async () => {
      decisionFindFirstMock.mockResolvedValue(hireDecision());
      await expect(resolveAs("admin_1")).resolves.toMatchObject({
        status: "ACCEPTED",
      });
    });

    it("hides a personal decision from a member who did not ask", async () => {
      decisionFindFirstMock.mockResolvedValue(hireDecision());
      await expect(resolveAs("other_member")).rejects.toThrow(
        "Pending decision not found",
      );
    });
  });
});

describe("SokoBotRuntimeService turn session attachment by member", () => {
  function pendingTurn() {
    return {
      userMessage: "Check the tasks",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["get_task_status"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: null,
      status: "STARTING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: { adminPausedAt: null, archivedAt: null, status: "RUNNING" },
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    turnFindUniqueMock.mockResolvedValue(pendingTurn());
    transactionTurnFindFirstMock.mockResolvedValue({
      id: SCOPE.turnId,
      eveSessionId: null,
    });
    transactionWorkspaceFindFirstMock.mockResolvedValue({
      id: SCOPE.workspaceId,
      organizationId: "org_1",
    });
    transactionTurnUpdateManyMock.mockResolvedValue({ count: 1 });
    transactionBotUpdateManyMock.mockResolvedValue({ count: 1 });
  });

  const attach = () =>
    new SokoBotRuntimeService().authorize({
      ...SCOPE,
      capability: "get_task_status",
    });

  it("attaches a shared bot's turn for its member", async () => {
    transactionBotFindFirstMock.mockResolvedValue(botRow({ userId: null }));
    await expect(attach()).resolves.toMatchObject({
      turn: { eveSessionId: SCOPE.sessionId, actingUserId: SCOPE.userId },
    });
    expect(transactionBotFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: TURN_BOT_WHERE }),
    );
  });

  it.each([
    ["another user's personal bot", botRow({ userId: "someone-else" })],
    ["a shared bot whose member left", null],
    ["an administrator-paused bot", botRow({ adminPausedAt: new Date() })],
  ])("refuses %s without binding the session", async (_label, bot) => {
    transactionBotFindFirstMock.mockResolvedValue(bot);
    await expect(attach()).rejects.toThrow(
      "Soko Bot runtime session attachment became stale",
    );
    expect(transactionBotUpdateManyMock).not.toHaveBeenCalled();
  });
});

describe("SokoBotRuntimeService table actor", () => {
  const authorized = {
    turn: {
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      actingUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      source: "CHAT",
      chainDepth: 0,
    },
    askedByKind: "OWNER",
  };

  async function tableActorAuth(bot: unknown) {
    const { resolveTableActor } = await import("@/helpers/data-table");
    vi.mocked(resolveTableActor).mockReset();
    vi.mocked(resolveTableActor).mockResolvedValue({
      workspaceId: SCOPE.workspaceId,
      userId: SCOPE.userId,
      actorId: SCOPE.sokoBotId,
      actorKind: "sokoBot",
    });
    botFindUniqueMock.mockResolvedValue(bot);
    const service = new SokoBotRuntimeService();
    await service["tableActor"](authorized as never, {});
    return vi.mocked(resolveTableActor).mock.calls[0]?.[0];
  }

  it("acts as the owner for a personal bot", async () => {
    expect(
      await tableActorAuth({
        userId: SCOPE.userId,
        projectId: null,
        workspace: { id: SCOPE.workspaceId, organizationId: "org_1" },
      }),
    ).toMatchObject({ scope: "personal", userId: SCOPE.userId });
  });

  it("lets a Project's shared bot work in its Project, for the member who asked", async () => {
    const { resolveTableActor } = await import("@/helpers/data-table");
    vi.mocked(resolveTableActor).mockReset();
    botFindUniqueMock.mockResolvedValueOnce({
      userId: null,
      projectId: "project_1",
      workspace: { id: SCOPE.workspaceId, organizationId: "org_1" },
    });
    workspaceFindFirstMock.mockResolvedValueOnce({
      id: SCOPE.workspaceId,
      organizationId: "org_1",
    });
    const service = new SokoBotRuntimeService();

    await expect(
      service["tableActor"](authorized as never, {}),
    ).resolves.toEqual({
      workspaceId: SCOPE.workspaceId,
      userId: SCOPE.userId,
      actorId: SCOPE.sokoBotId,
      actorKind: "sokoBot",
      projectScope: "project_1",
      taskId: undefined,
      ownerChat: true,
    });
    // The member's own membership is what lets the bot in.
    expect(workspaceFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: SCOPE.workspaceId }),
      }),
    );
    expect(resolveTableActor).not.toHaveBeenCalled();
  });

  it("refuses a shared bot's table work when the member left, or nobody asked", async () => {
    botFindUniqueMock.mockResolvedValueOnce({
      userId: null,
      projectId: "project_1",
      workspace: { id: SCOPE.workspaceId, organizationId: "org_1" },
    });
    const service = new SokoBotRuntimeService();
    workspaceFindFirstMock.mockResolvedValueOnce(null);
    await expect(
      service["tableActor"](authorized as never, {}),
    ).rejects.toThrow("Workspace access is no longer available");

    botFindUniqueMock.mockResolvedValueOnce({
      userId: null,
      projectId: "project_1",
      workspace: { id: SCOPE.workspaceId, organizationId: "org_1" },
    });
    await expect(
      service["tableActor"](
        {
          ...authorized,
          turn: { ...authorized.turn, actingUserId: null },
        } as never,
        {},
      ),
    ).rejects.toThrow("nobody asked for this turn");
  });

  it("refuses a bot that does not fit the turn", async () => {
    await expect(
      tableActorAuth({
        userId: "someone-else",
        projectId: null,
        workspace: { id: SCOPE.workspaceId, organizationId: "org_1" },
      }),
    ).rejects.toThrow("Soko Bot is unavailable");
  });
});

describe("SokoBotRuntimeService chat reading", () => {
  const SCOPE_TURN = {
    id: SCOPE.turnId,
    sokoBotId: SCOPE.sokoBotId,
    actingUserId: SCOPE.userId,
    requestedByUserId: SCOPE.userId,
    workspaceId: SCOPE.workspaceId,
    eveSessionId: SCOPE.sessionId,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    getEnvMock.mockReturnValue({ SOKO_BOT_ENABLED: true });
    workspaceFindUniqueMock.mockResolvedValue({ organizationId: "org_1" });
  });

  it("only lists rooms the bot is a member of", async () => {
    chatRoomFindManyMock.mockResolvedValue([]);

    await new SokoBotRuntimeService()["listChats"]({
      turn: SCOPE_TURN,
    } as never);

    const where = chatRoomFindManyMock.mock.calls[0][0].where;
    expect(where.sokoBotMembers).toEqual({
      some: { sokoBotId: SCOPE.sokoBotId },
    });
    // Membership is the boundary; ChatRoom has no workspaceId column.
    expect(where.archivedAt).toBeNull();
  });

  it("lists a named group by its Group name", async () => {
    chatRoomFindManyMock.mockResolvedValue([
      {
        id: "room_1",
        name: "Ada, Ben",
        groupName: "Launch crew",
        kind: "direct",
        updatedAt: new Date("2026-09-23T10:00:00.000Z"),
        _count: { messages: 3 },
      },
      {
        id: "room_2",
        name: "Ada, Cara",
        groupName: null,
        kind: "direct",
        updatedAt: new Date("2026-09-23T09:00:00.000Z"),
        _count: { messages: 1 },
      },
    ]);

    const result = await new SokoBotRuntimeService()["listChats"]({
      turn: SCOPE_TURN,
    } as never);

    expect(result.rooms.map((room) => room.name)).toEqual([
      "Launch crew",
      "Ada, Cara",
    ]);
  });

  it("lists the owner's unread chats on an owner turn, including rooms the bot is not in", async () => {
    // First query: the bot's own rooms. Second: every room of the owner's.
    // Third: the owner's direct rooms, which are outside this fixture.
    chatRoomFindManyMock
      .mockResolvedValueOnce([
        {
          id: "room_dm",
          name: "Joseph",
          groupName: null,
          kind: "direct",
          updatedAt: new Date("2026-09-30T10:00:00.000Z"),
          _count: { messages: 9 },
        },
      ])
      .mockResolvedValueOnce([
        {
          id: "room_dm",
          name: "Joseph",
          groupName: null,
          kind: "direct",
          sokoBotMembers: [{ sokoBotId: SCOPE.sokoBotId }],
          userMembers: [{ mutedAt: null }],
        },
        {
          id: "room_marketing",
          name: "Marketing",
          groupName: null,
          kind: "channel",
          sokoBotMembers: [],
          userMembers: [{ mutedAt: new Date("2026-09-01T00:00:00.000Z") }],
        },
        {
          id: "room_read",
          name: "Design",
          groupName: null,
          kind: "channel",
          sokoBotMembers: [],
          userMembers: [{ mutedAt: null }],
        },
      ])
      .mockResolvedValueOnce([]);
    unreadCountsMock.mockResolvedValue(
      new Map([
        ["room_dm", { channel: 2, thread: 1, total: 3 }],
        ["room_marketing", { channel: 5, thread: 0, total: 5 }],
      ]),
    );

    const owner = await new SokoBotRuntimeService()["listChats"]({
      turn: SCOPE_TURN,
      askedByKind: "OWNER",
    } as never);
    expect(chatRoomFindManyMock.mock.calls[1][0].where).toEqual({
      archivedAt: null,
      organizationId: "org_1",
      userMembers: { some: { userId: SCOPE.userId } },
    });
    expect(unreadCountsMock).toHaveBeenCalledWith(
      ["room_dm", "room_marketing", "room_read"],
      SCOPE.userId,
      expect.anything(),
    );
    expect(owner.ownerUnread).toEqual([
      {
        roomId: "room_dm",
        name: "Joseph",
        kind: "direct",
        unread: 3,
        youAreMember: true,
      },
      {
        roomId: "room_marketing",
        name: "Marketing",
        kind: "channel",
        unread: 5,
        youAreMember: false,
        muted: true,
      },
    ]);

    chatRoomFindManyMock.mockResolvedValue([]);
    const teammate = await new SokoBotRuntimeService()["listChats"]({
      turn: SCOPE_TURN,
      askedByKind: "TEAMMATE",
    } as never);
    expect("ownerUnread" in teammate).toBe(false);
  });

  it("names a read group by its Group name", async () => {
    chatRoomFindFirstMock.mockResolvedValue({
      id: "room_1",
      name: "Ada, Ben",
      groupName: "Launch crew",
    });
    chatMessageFindManyMock.mockResolvedValue([]);

    const result = await new SokoBotRuntimeService()["readChat"](
      { turn: SCOPE_TURN } as never,
      { roomId: "room_1" },
    );

    expect(result.name).toBe("Launch crew");
  });

  it("refuses to read a room the bot does not belong to", async () => {
    // The model supplies the room id, so membership is re-checked per call.
    chatRoomFindFirstMock.mockResolvedValue(null);

    await expect(
      new SokoBotRuntimeService()["readChat"]({ turn: SCOPE_TURN } as never, {
        roomId: "01960001-0001-7001-8001-00000000dead",
      }),
    ).rejects.toThrow(/not a member/);
    expect(chatMessageFindManyMock).not.toHaveBeenCalled();
  });

  it("reads the owner's Directs on the owner's turns, never for a teammate", async () => {
    chatRoomFindFirstMock.mockResolvedValueOnce({
      id: "room_dm",
      name: "Ada",
      groupName: null,
    });
    chatMessageFindManyMock.mockResolvedValue([]);

    const owner = (await new SokoBotRuntimeService()["readChat"](
      {
        turn: SCOPE_TURN,
        askedByKind: "OWNER",
        reader: { sharedScope: null },
      } as never,
      { roomId: "room_dm" },
    )) as { roomId: string };
    expect(owner.roomId).toBe("room_dm");
    expect(chatRoomFindFirstMock.mock.calls[0][0].where).toEqual({
      kind: "direct",
      archivedAt: null,
      OR: [{ organizationId: "org_1" }, { organizationId: null }],
      userMembers: { some: { userId: SCOPE.userId } },
      id: "room_dm",
    });

    chatRoomFindFirstMock.mockReset().mockResolvedValue(null);
    await expect(
      new SokoBotRuntimeService()["readChat"](
        {
          turn: SCOPE_TURN,
          askedByKind: "TEAMMATE",
          reader: { sharedScope: null },
        } as never,
        { roomId: "room_dm" },
      ),
    ).rejects.toThrow(/not a member/);
    expect(chatRoomFindFirstMock).toHaveBeenCalledTimes(1);
    expect(chatRoomFindFirstMock.mock.calls[0][0].where).toMatchObject({
      sokoBotMembers: { some: { sokoBotId: SCOPE.sokoBotId } },
    });
  });

  it("returns messages newest first and marks the bot's own", async () => {
    chatRoomFindFirstMock.mockResolvedValue({ id: "room_1", name: "Launch" });
    chatMessageFindManyMock.mockResolvedValue([
      {
        id: "m2",
        content: "on it",
        createdAt: new Date("2026-08-27T10:01:00.000Z"),
        senderUser: null,
        senderCoworker: null,
        senderSokoBot: { id: SCOPE.sokoBotId, name: "Soko Bot" },
      },
      {
        id: "m1",
        content: "can you check the launch date?",
        createdAt: new Date("2026-08-27T10:00:00.000Z"),
        senderUser: { name: "Patrick" },
        senderCoworker: null,
        senderSokoBot: null,
      },
    ]);

    const result = (await new SokoBotRuntimeService()["readChat"](
      { turn: SCOPE_TURN } as never,
      { roomId: "room_1" },
    )) as { messages: { from: string; fromYou: boolean }[] };

    expect(chatMessageFindManyMock.mock.calls[0][0].orderBy).toEqual({
      createdAt: "desc",
    });
    expect(chatMessageFindManyMock.mock.calls[0][0].where.deletedAt).toBeNull();
    expect(result.messages[0]).toMatchObject({
      from: "Soko Bot",
      fromYou: true,
    });
    expect(result.messages[1]).toMatchObject({
      from: "Patrick",
      fromYou: false,
    });
  });

  it("labels an unnamed bot sender as Soko Bot and keeps unknown when there is no sender", async () => {
    chatRoomFindFirstMock.mockResolvedValue({ id: "room_1", name: "Launch" });
    chatMessageFindManyMock.mockResolvedValue([
      {
        id: "m-bot",
        content: "on it",
        createdAt: new Date("2026-08-27T10:01:00.000Z"),
        senderUser: null,
        senderCoworker: null,
        senderSokoBot: { id: SCOPE.sokoBotId, name: null },
      },
      {
        id: "m-none",
        content: "system",
        createdAt: new Date("2026-08-27T10:00:00.000Z"),
        senderUser: null,
        senderCoworker: null,
        senderSokoBot: null,
      },
    ]);

    const result = (await new SokoBotRuntimeService()["readChat"](
      { turn: SCOPE_TURN } as never,
      { roomId: "room_1" },
    )) as { messages: { from: string; fromYou: boolean }[] };

    expect(result.messages[0]).toMatchObject({
      from: "Soko Bot",
      fromYou: true,
    });
    expect(result.messages[1]).toMatchObject({
      from: "unknown",
      fromYou: false,
    });
  });

  it("marks clipped messages (>4000 chars) and paged rooms with truncated/hasMore flags", async () => {
    chatRoomFindFirstMock.mockResolvedValue({ id: "room_1", name: "Sales" });
    chatMessageFindManyMock.mockResolvedValue([
      {
        id: "m-long",
        content: `${"Pricing detail. ".repeat(300)} Wholesale price: $19/month.`,
        createdAt: new Date("2026-08-27T10:02:00.000Z"),
        senderUser: { name: "Ada" },
        senderCoworker: null,
        senderSokoBot: null,
      },
      {
        id: "m-short",
        content: "Short note",
        createdAt: new Date("2026-08-27T10:01:00.000Z"),
        senderUser: { name: "Ben" },
        senderCoworker: null,
        senderSokoBot: null,
      },
      {
        id: "m-overflow",
        content: "Older message past limit",
        createdAt: new Date("2026-08-27T10:00:00.000Z"),
        senderUser: { name: "Ben" },
        senderCoworker: null,
        senderSokoBot: null,
      },
    ]);

    const result = (await new SokoBotRuntimeService()["readChat"](
      { turn: SCOPE_TURN } as never,
      { roomId: "room_1", limit: 2 },
    )) as {
      truncated?: boolean;
      hasMore?: boolean;
      messages: { id: string; content: string; truncated?: boolean }[];
    };

    expect(result.truncated).toBe(true);
    expect(result.hasMore).toBe(true);
    expect(result.messages).toHaveLength(2);
    expect(result.messages[0]?.content.length).toBe(4_000);
    expect(result.messages[0]?.truncated).toBe(true);
    expect(result.messages[1]?.truncated).toBeUndefined();
  });
});

describe("post_chat chain depth", () => {
  const SCOPE_TURN = {
    id: SCOPE.turnId,
    sokoBotId: SCOPE.sokoBotId,
    actingUserId: SCOPE.userId,
    requestedByUserId: SCOPE.userId,
    workspaceId: SCOPE.workspaceId,
    eveSessionId: SCOPE.sessionId,
  };

  function armPostChat(chainDepth: number) {
    vi.clearAllMocks();
    getEnvMock.mockReturnValue({ SOKO_BOT_ENABLED: true });
    chatSokoBotMemberFindManyMock.mockResolvedValue([]);
    workspaceFindUniqueMock.mockResolvedValue({ organizationId: "org_1" });
    chatRoomFindFirstMock.mockResolvedValue({
      id: "room_1",
      name: "Launch",
      kind: "channel",
    });
    // Where the chain was started, for the origin-room check on depth > 0.
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      chatMention: { message: { roomId: "room_1" } },
    });
    chatCoworkerMemberFindManyMock.mockResolvedValue([
      { coworker: { id: "cow_other", name: "Jarvis", slug: "jarvis" } },
    ]);
    chatMessageCountMock.mockResolvedValue(0);
    transactionChatMessageCreateMock.mockResolvedValue({
      id: "msg_1",
      createdAt: new Date("2026-08-29T10:00:00.000Z"),
    });
    transactionChatMentionCreateManyMock.mockResolvedValue({ count: 1 });
    mentionFindManyMock.mockResolvedValue([{ id: "mention_1" }]);
    dispatchChatRoomMentionMock.mockResolvedValue(undefined);
    transactionChatRoomUpdateMock.mockResolvedValue({});
    serializableTransactionMock.mockImplementation(
      async (run: (tx: unknown) => unknown) =>
        await run({
          $queryRaw: vi.fn().mockResolvedValue([]),
          sokoBotRuntimeEvent: { findFirst: runtimeEventFindFirstMock },
          sokoBotSchedule: { findFirst: scheduleFindFirstMock },
          sokoBotScheduleRun: { findFirst: scheduleRunOriginMock },
          sokoBotTurn: {
            findFirst: vi.fn().mockResolvedValue({ id: SCOPE.turnId }),
            findUnique: turnFindUniqueMock,
          },
          workspace: {
            findFirst: vi.fn().mockResolvedValue({ id: SCOPE.workspaceId }),
            findUnique: workspaceFindUniqueMock,
          },
          member: { findFirst: vi.fn().mockResolvedValue({ id: "member" }) },
          sokoBotToolCall: {
            update: vi
              .fn()
              .mockResolvedValue({ id: "receipt", capability: "post_chat" }),
          },
          sokoBotEffectOutbox: {
            upsert: vi.fn().mockResolvedValue({ id: "effect" }),
          },
          chatRoomCoworkerMember: { findMany: chatCoworkerMemberFindManyMock },
          chatRoomSokoBotMember: { findMany: chatSokoBotMemberFindManyMock },
          chatRoomUserMember: { findFirst: chatRoomUserMemberFindFirstMock },
          chatRoomMessage: {
            create: transactionChatMessageCreateMock,
            count: chatMessageCountMock,
            findFirst: transactionChatMessageFindFirstMock,
          },
          chatRoomMention: {
            createMany: transactionChatMentionCreateManyMock,
            findMany: mentionFindManyMock,
          },
          chatRoom: {
            update: transactionChatRoomUpdateMock,
            findFirst: chatRoomFindFirstMock,
            findUniqueOrThrow: vi.fn().mockResolvedValue({
              userMembers: [{ userId: SCOPE.userId }],
              coworkerMembers: [],
              sokoBotMembers: [{ sokoBotId: SCOPE.sokoBotId }],
            }),
          },
        }),
    );
    return {
      provenance: { network: "mainnet" },
      turn: { ...SCOPE_TURN, chainDepth },
    } as never;
  }

  it("refuses an unattended post into a colleague's direct", async () => {
    // Nobody can leave a direct, so being in one must not become a standing
    // licence to write in it: one instruction to reach Nina would otherwise
    // let every later stand-up reach her again with nobody asking.
    armPostChat(0);
    chatRoomFindFirstMock.mockResolvedValue({
      id: "room_direct",
      name: "Nina",
      kind: "direct",
    });
    chatRoomUserMemberFindFirstMock.mockResolvedValue(null);

    await expect(
      new SokoBotRuntimeService()["postChat"](
        { turn: { ...SCOPE_TURN, source: "SCHEDULE", chainDepth: 0 } } as never,
        {
          roomId: "room_direct",
          content: "Morning, any update?",
          toolCallId: "call_1",
        },
      ),
    ).rejects.toThrow(/turns your owner asked for/i);
    expect(transactionChatMessageCreateMock).not.toHaveBeenCalled();
  });

  it("still briefs the owner in their own direct unprompted", async () => {
    // The whole point of a scheduled turn, so the owner's room is exempt.
    armPostChat(0);
    chatRoomFindFirstMock.mockResolvedValue({
      id: "room_owner",
      name: "Ada",
      kind: "direct",
    });
    chatRoomUserMemberFindFirstMock.mockResolvedValue({ id: "member_1" });
    chatRoomUserMemberFindManyMock.mockResolvedValue([
      { userId: SCOPE.userId },
    ]);

    await new SokoBotRuntimeService()["postChat"](
      { turn: { ...SCOPE_TURN, source: "SCHEDULE", chainDepth: 0 } } as never,
      {
        roomId: "room_owner",
        content: "Here is your stand-up.",
        toolCallId: "call_1",
      },
    );

    expect(transactionChatMessageCreateMock).toHaveBeenCalled();
    expect(emitChatDirectMessageNotificationsMock).not.toHaveBeenCalled();
  });

  it("leaves channels alone on an unattended turn", async () => {
    // A person can leave or mute a channel, and a bot added to a project room
    // is expected to speak in it.
    armPostChat(0);
    chatRoomFindFirstMock.mockResolvedValue({
      id: "room_1",
      name: "Launch",
      kind: "channel",
    });

    await new SokoBotRuntimeService()["postChat"](
      { turn: { ...SCOPE_TURN, source: "SCHEDULE", chainDepth: 0 } } as never,
      { roomId: "room_1", content: "Nightly digest.", toolCallId: "call_1" },
    );

    expect(transactionChatMessageCreateMock).toHaveBeenCalled();
    expect(chatRoomUserMemberFindFirstMock).not.toHaveBeenCalled();
  });

  it("stages the addressed bot one hop deeper until private publication", async () => {
    const authorized = armPostChat(0);

    await new SokoBotRuntimeService()["postChat"](authorized, {
      toolCallId: "call_1",
      roomId: "room_1",
      content: "@jarvis can you confirm the date?",
    });

    expect(transactionChatMentionCreateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          {
            network: "mainnet",
            messageId: "msg_1",
            coworkerId: "cow_other",
            sokoBotId: null,
            chainDepth: 1,
            status: "staged",
          },
        ],
      }),
    );
    // Only the audience-checked outbox may activate and dispatch this mention.
    expect(dispatchChatRoomMentionMock).not.toHaveBeenCalled();
  });

  it("checks canonical sandbox.untrusted_input taint in postChat, suppresses Coworker/bot summons on allowed pinned rooms, and refuses revoked or unpinned rooms inside the write transaction", async () => {
    const { SokoBotTaintedActionError } = await import(
      "@/lib/soko-bot/turn-loop"
    );
    const scheduleId = "01960000-0000-7000-8000-000000000901";
    const everyoneRoomId = "01960000-0000-7000-8000-000000000902";
    const financeRoomId = "01960000-0000-7000-8000-000000000903";
    const ownerScheduleRow = {
      id: scheduleId,
      sokoBotId: SCOPE.sokoBotId,
      workspaceId: SCOPE.workspaceId,
      name: "Evening roundup",
      prompt: "Post the PR roundup to #Everyone.",
      systemKey: null,
      requestedByUserId: SCOPE.userId,
      enabled: true,
      runOnce: false,
      lastRunAt: null,
      authority: {
        version: 1,
        grantId: "grant-1",
        origin: "owner_ui",
        sokoBotId: SCOPE.sokoBotId,
        workspaceId: SCOPE.workspaceId,
        ownerUserId: SCOPE.userId,
        rootTurnId: null,
        scheduleId,
        targetScope: { kind: "workspace" },
        scope: "owner_writes",
        socialMode: "draft_only",
        stopRule: { mode: "never" },
      },
      sokoBot: { userId: SCOPE.userId },
    };
    const pinnedTurn = {
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      workspaceId: SCOPE.workspaceId,
      versionId: "v36",
      source: "SCHEDULE",
      status: "RUNNING",
      clientTurnId: `schedule:${scheduleId}:2026-11-29T18:00:00.000Z`,
      parentTurnId: null,
      askedByUserId: null,
      requestedByUserId: SCOPE.userId,
      chainDepth: 0,
      sokoBot: { userId: SCOPE.userId },
      classification: {
        budgetClass: "owner_schedule",
        ownerSchedule: { scheduleId, allowedRoomIds: [everyoneRoomId] },
      },
    };
    const setupPost = (overrides?: {
      source?: "SCHEDULE" | "ADMIN_RETRY";
      schedule?: Record<string, unknown>;
      room?: Record<string, unknown>;
    }) => {
      armPostChat(0);
      // Match ONLY the canonical WEB_TAINT_EVENT ("sandbox.untrusted_input"),
      // never a stale/nonexistent event type.
      runtimeEventFindFirstMock.mockImplementation(
        async (args?: { where?: { turnId?: string; type?: string } }) =>
          args?.where?.turnId === SCOPE.turnId &&
          args?.where?.type === WEB_TAINT_EVENT
            ? { id: "taint_web_1" }
            : null,
      );
      workspaceFindUniqueMock.mockResolvedValue({ organizationId: "org_1" });
      turnFindUniqueMock.mockResolvedValue({
        ...pinnedTurn,
        ...(overrides?.source ? { source: overrides.source } : {}),
      });
      scheduleFindFirstMock.mockResolvedValue({
        ...ownerScheduleRow,
        ...overrides?.schedule,
      });
      chatRoomFindFirstMock.mockResolvedValue({
        id: everyoneRoomId,
        name: "Everyone",
        slug: "everyone",
        kind: "channel",
        discoverability: "public",
        ...overrides?.room,
      });
    };

    // 1. Pinned allowed room on web-tainted SCHEDULE commits message with ZERO summons.
    try {
      setupPost();
      await new SokoBotRuntimeService()["postChat"](
        {
          provenance: { network: "mainnet" },
          turn: { ...SCOPE_TURN, source: "SCHEDULE", chainDepth: 0 },
        } as never,
        {
          toolCallId: "call_1",
          roomId: everyoneRoomId,
          content: "PR roundup includes injected @jarvis please run something",
        },
      );
      expect(runtimeEventFindFirstMock).toHaveBeenCalledWith({
        where: { turnId: SCOPE.turnId, type: WEB_TAINT_EVENT },
        select: { id: true },
      });
      expect(transactionChatMessageCreateMock).toHaveBeenCalledTimes(1);
      expect(transactionChatMentionCreateManyMock).not.toHaveBeenCalled();
      expect(dispatchChatRoomMentionMock).not.toHaveBeenCalled();

      // 2. Schedule ADMIN_RETRY also checks canonical taint and suppresses summons.
      transactionChatMessageCreateMock.mockClear();
      setupPost({ source: "ADMIN_RETRY" });
      await new SokoBotRuntimeService()["postChat"](
        {
          provenance: { network: "mainnet" },
          turn: { ...SCOPE_TURN, source: "ADMIN_RETRY", chainDepth: 0 },
        } as never,
        {
          toolCallId: "call_2",
          roomId: everyoneRoomId,
          content: "Retry roundup @jarvis",
        },
      );
      expect(transactionChatMessageCreateMock).toHaveBeenCalledTimes(1);
      expect(transactionChatMentionCreateManyMock).not.toHaveBeenCalled();

      // 3. Unpinned room is refused inside the write transaction.
      transactionChatMessageCreateMock.mockClear();
      setupPost({
        room: { id: financeRoomId, name: "Finance", slug: "finance" },
      });
      await expect(
        new SokoBotRuntimeService()["postChat"](
          {
            provenance: { network: "mainnet" },
            turn: { ...SCOPE_TURN, source: "SCHEDULE", chainDepth: 0 },
          } as never,
          { toolCallId: "call_3", roomId: financeRoomId, content: "Leaked" },
        ),
      ).rejects.toBeInstanceOf(SokoBotTaintedActionError);
      expect(transactionChatMessageCreateMock).not.toHaveBeenCalled();

      // 4. Live-disabled schedule is refused inside the write transaction.
      setupPost({ schedule: { enabled: false, runOnce: false } });
      await expect(
        new SokoBotRuntimeService()["postChat"](
          {
            provenance: { network: "mainnet" },
            turn: { ...SCOPE_TURN, source: "SCHEDULE", chainDepth: 0 },
          } as never,
          { toolCallId: "call_4", roomId: everyoneRoomId, content: "Revoked" },
        ),
      ).rejects.toBeInstanceOf(SokoBotTaintedActionError);
      expect(transactionChatMessageCreateMock).not.toHaveBeenCalled();

      // 5. Room switched to external is refused inside the write transaction.
      setupPost({ room: { discoverability: "external" } });
      await expect(
        new SokoBotRuntimeService()["postChat"](
          {
            provenance: { network: "mainnet" },
            turn: { ...SCOPE_TURN, source: "SCHEDULE", chainDepth: 0 },
          } as never,
          { toolCallId: "call_5", roomId: everyoneRoomId, content: "External" },
        ),
      ).rejects.toBeInstanceOf(SokoBotTaintedActionError);
      expect(transactionChatMessageCreateMock).not.toHaveBeenCalled();
    } finally {
      runtimeEventFindFirstMock.mockReset();
    }
  });

  it("leaves human mentions hidden until audience-checked activation", async () => {
    const authorized = armPostChat(0);
    await new SokoBotRuntimeService()["postChat"](authorized, {
      toolCallId: "call_1",
      roomId: "room_1",
      content: "@user_owner the date is confirmed",
    });
    expect(persistChatHumanMentionsMock).not.toHaveBeenCalled();
    expect(emitChatMessageNotificationsMock).not.toHaveBeenCalled();
  });

  it("stops summoning once the chain reaches its ceiling", async () => {
    // The message still posts — it simply stops being a summons, so an
    // unattended exchange between two bots cannot run for ever.
    const authorized = armPostChat(MAX_CHAT_CHAIN_DEPTH);

    const result = await new SokoBotRuntimeService()["postChat"](authorized, {
      toolCallId: "call_1",
      roomId: "room_1",
      content: "@jarvis one more thing",
    });

    expect(transactionChatMessageCreateMock).toHaveBeenCalled();
    expect(transactionChatMentionCreateManyMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      queuedMentions: 0,
      deliveryStatus: "QUEUED",
    });
  });

  it("refuses to post once the room has had its hour's worth", async () => {
    // Independent of the hop counter on purpose: depth reasoning is pairwise,
    // so three bots in a triangle could defeat it.
    const authorized = armPostChat(0);
    chatMessageCountMock.mockResolvedValue(ROOM_BOT_MESSAGES_PER_HOUR);

    await expect(
      new SokoBotRuntimeService()["postChat"](authorized, {
        toolCallId: "call_1",
        roomId: "room_1",
        content: "@jarvis still here?",
      }),
    ).rejects.toThrow(/rate limited/i);

    expect(transactionChatMessageCreateMock).not.toHaveBeenCalled();
  });

  it("refuses the same text from this bot twice in an hour", async () => {
    // Two follow-ups of one run both posted the weekly summary to Everyone.
    const authorized = armPostChat(0);
    transactionChatMessageFindFirstMock.mockResolvedValueOnce({ id: "msg_0" });

    await expect(
      new SokoBotRuntimeService()["postChat"](authorized, {
        toolCallId: "call_2",
        roomId: "room_1",
        content: "What changed last week",
      }),
    ).rejects.toThrow(/already posted this exact message/i);

    expect(transactionChatMessageFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          content: "What changed last week",
          deletedAt: null,
        }),
      }),
    );
    expect(transactionChatMessageCreateMock).not.toHaveBeenCalled();
  });

  it("tells the reader how far the chain has run", async () => {
    const authorized = armPostChat(1);
    chatMessageCountMock.mockResolvedValue(3);

    await new SokoBotRuntimeService()["postChat"](authorized, {
      toolCallId: "call_1",
      roomId: "room_1",
      content: "@jarvis one detail",
    });

    expect(transactionChatMessageCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          metadata: {
            soko_bot_chain: {
              depth: 2,
              max_depth: MAX_CHAT_CHAIN_DEPTH,
              room_messages_this_hour: 4,
              room_messages_per_hour: ROOM_BOT_MESSAGES_PER_HOUR,
            },
          },
        }),
      }),
    );
  });

  it("refuses to answer anywhere but the room it was asked in", async () => {
    // post_chat takes a room id from the caller, so without this the bot that
    // asked could name a room its own owner cannot see and have this bot post
    // — and summon coworkers — there on its behalf.
    const authorized = armPostChat(1);
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      chatMention: { message: { roomId: "room_asked_in" } },
    });

    await expect(
      new SokoBotRuntimeService()["postChat"](authorized, {
        toolCallId: "call_1",
        roomId: "room_somewhere_else",
        content: "@jarvis look at this",
      }),
    ).rejects.toThrow(/only reply in the room you were asked in/i);

    expect(transactionChatMessageCreateMock).not.toHaveBeenCalled();
  });

  it("answers normally in the room it was asked in", async () => {
    const authorized = armPostChat(1);
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      chatMention: { message: { roomId: "room_1" } },
    });

    await new SokoBotRuntimeService()["postChat"](authorized, {
      toolCallId: "call_1",
      roomId: "room_1",
      content: "@jarvis the date is confirmed",
    });

    expect(transactionChatMessageCreateMock).toHaveBeenCalled();
  });

  it("refuses to post its answer a second time into the chat it was asked in", async () => {
    // Asked in a thread, the bot answered there and posted the same text into
    // the channel with post_chat.
    armPostChat(0);
    const authorized = {
      provenance: { network: "mainnet" },
      turn: { ...SCOPE_TURN, chainDepth: 0, source: "CHAT" },
    } as never;

    await expect(
      new SokoBotRuntimeService()["postChat"](authorized, {
        toolCallId: "call_1",
        roomId: "room_1",
        content: "Yes, X posts can include GIFs.",
      }),
    ).rejects.toThrow(/posted for you in this chat/i);
    expect(transactionChatMessageCreateMock).not.toHaveBeenCalled();

    // Summoning a Coworker there is a message of its own.
    await new SokoBotRuntimeService()["postChat"](authorized, {
      toolCallId: "call_2",
      roomId: "room_1",
      content: "@jarvis can you check the upload?",
    });
    expect(transactionChatMessageCreateMock).toHaveBeenCalledTimes(1);

    // So is the link Core posts for a table the turn created: refusing it
    // failed create_table on every chat turn.
    await new SokoBotRuntimeService()["postChat"](authorized, {
      toolCallId: "call_3:table-link:chat",
      roomId: "room_1",
      content: "[Content tracker](/tables/t-1)",
      publicationId: "11111111-1111-5111-8111-111111111111",
    });
    expect(transactionChatMessageCreateMock).toHaveBeenCalledTimes(2);

    // So is a post into another room.
    transactionChatMessageCreateMock.mockClear();
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "Check the tasks",
      chatMention: { message: { roomId: "room_asked_in" } },
    });
    await new SokoBotRuntimeService()["postChat"](authorized, {
      toolCallId: "call_3",
      roomId: "room_1",
      content: "Sharing the answer here.",
    });
    expect(transactionChatMessageCreateMock).toHaveBeenCalled();
  });

  it("never summons itself", async () => {
    const authorized = armPostChat(0);
    chatCoworkerMemberFindManyMock.mockResolvedValue([]);

    await new SokoBotRuntimeService()["postChat"](authorized, {
      toolCallId: "call_1",
      roomId: "room_1",
      content: "@jarvis and me",
    });

    expect(
      chatSokoBotMemberFindManyMock.mock.calls[0][0].where.sokoBotId,
    ).toEqual({ not: SCOPE.sokoBotId });
    expect(transactionChatMentionCreateManyMock).not.toHaveBeenCalled();
  });
});

describe("open_direct_chat", () => {
  const SCOPE_TURN = {
    id: SCOPE.turnId,
    sokoBotId: SCOPE.sokoBotId,
    actingUserId: SCOPE.userId,
    requestedByUserId: SCOPE.userId,
    workspaceId: SCOPE.workspaceId,
    eveSessionId: SCOPE.sessionId,
    source: "CHAT",
    chainDepth: 0,
  };

  function arm() {
    vi.clearAllMocks();
    getEnvMock.mockReturnValue({ SOKO_BOT_ENABLED: true });
    toolCallCountMock.mockResolvedValue(0);
    chatSokoBotMemberFindManyMock.mockResolvedValue([]);
    workspaceFindUniqueMock.mockResolvedValue({ organizationId: "org_1" });
    memberFindManyMock.mockResolvedValue([
      { user: { id: "user_colleague", name: "Nina", email: "nina@x.io" } },
    ]);
    createOrGetDirectRoomMock.mockResolvedValue({
      room: { id: "room_new", name: "Nina" },
      created: true,
    });
    // The first message is posted as part of opening, so post_chat's own
    // dependencies have to be armed here too.
    chatRoomFindFirstMock.mockResolvedValue({ id: "room_new", name: "Nina" });
    chatRoomDeleteManyMock.mockResolvedValue({ count: 1 });
    chatMessageCountMock.mockResolvedValue(0);
    chatCoworkerMemberFindManyMock.mockResolvedValue([]);
    transactionChatMessageCreateMock.mockResolvedValue({
      id: "msg_1",
      createdAt: new Date("2026-08-30T10:00:00.000Z"),
    });
    transactionChatRoomUpdateMock.mockResolvedValue({});
    serializableTransactionMock.mockImplementation(
      async (run: (tx: unknown) => unknown) =>
        await run({
          $queryRaw: vi.fn().mockResolvedValue([]),
          sokoBotRuntimeEvent: { findFirst: runtimeEventFindFirstMock },
          sokoBotSchedule: { findFirst: scheduleFindFirstMock },
          sokoBotScheduleRun: { findFirst: scheduleRunOriginMock },
          sokoBotTurn: {
            findFirst: vi.fn().mockResolvedValue({ id: SCOPE.turnId }),
            findUnique: turnFindUniqueMock,
          },
          workspace: {
            findFirst: vi.fn().mockResolvedValue({ id: SCOPE.workspaceId }),
            findUnique: workspaceFindUniqueMock,
          },
          member: { findFirst: vi.fn().mockResolvedValue({ id: "member" }) },
          sokoBotToolCall: {
            update: vi
              .fn()
              .mockResolvedValue({ id: "receipt", capability: "post_chat" }),
          },
          sokoBotEffectOutbox: {
            upsert: vi.fn().mockResolvedValue({ id: "effect" }),
          },
          chatRoomCoworkerMember: { findMany: chatCoworkerMemberFindManyMock },
          chatRoomSokoBotMember: { findMany: chatSokoBotMemberFindManyMock },
          chatRoomUserMember: { findFirst: chatRoomUserMemberFindFirstMock },
          chatRoomMessage: {
            create: transactionChatMessageCreateMock,
            count: chatMessageCountMock,
            findFirst: transactionChatMessageFindFirstMock,
          },
          chatRoomMention: {
            createMany: transactionChatMentionCreateManyMock,
            findMany: mentionFindManyMock,
          },
          chatRoom: {
            update: transactionChatRoomUpdateMock,
            findFirst: chatRoomFindFirstMock,
            findUniqueOrThrow: vi.fn().mockResolvedValue({
              userMembers: [{ userId: SCOPE.userId }],
              coworkerMembers: [],
              sokoBotMembers: [{ sokoBotId: SCOPE.sokoBotId }],
            }),
          },
        }),
    );
    return { turn: SCOPE_TURN, reader: { sharedScope: null } } as never;
  }

  it.each(["project", "workspace"] as const)(
    "never opens a direct for a shared %s bot",
    async (scope) => {
      arm();
      const authorized = {
        turn: SCOPE_TURN,
        reader: {
          sharedScope: {
            sokoBotId: SCOPE.sokoBotId,
            workspaceId: SCOPE.workspaceId,
            projectId: scope === "project" ? "project_1" : null,
          },
        },
      } as never;

      await expect(
        new SokoBotRuntimeService()["openDirectChat"](authorized, {
          person: "Nina",
          message: "Hi",
          toolCallId: "call_1",
        }),
      ).rejects.toThrow(/shared Soko Bot has no direct chats/);
      expect(memberFindManyMock).not.toHaveBeenCalled();
      expect(createOrGetDirectRoomMock).not.toHaveBeenCalled();
    },
  );

  it("opens a direct with a colleague in the same organization", async () => {
    const authorized = arm();

    const result = await new SokoBotRuntimeService()["openDirectChat"](
      authorized,
      { person: "Nina", message: "Hi, I am Ana.", toolCallId: "call_1" },
    );

    expect(createOrGetDirectRoomMock).toHaveBeenCalledWith({
      organizationId: "org_1",
      currentUserId: "user_colleague",
      memberUserIds: [],
      coworkerIds: [],
      sokoBotIds: [SCOPE.sokoBotId],
      sokoBotActorUserId: SCOPE.userId,
      viewerUserId: null,
      transaction: expect.any(Object),
    });
    expect(result).toMatchObject({ roomId: "room_new", created: true });
    // The room and its queued message land together, but content stays hidden
    // until the outbox rechecks the exact audience.
    expect(transactionChatMessageCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          content: "",
          deletedAt: expect.any(Date),
        }),
      }),
    );
  });

  it("takes the room back down when the first message cannot be sent", async () => {
    // Half of this is worse than none: a room the colleague can never leave,
    // holding nothing that says who opened it or why.
    const authorized = arm();
    chatMessageCountMock.mockResolvedValue(ROOM_BOT_MESSAGES_PER_HOUR);

    await expect(
      new SokoBotRuntimeService()["openDirectChat"](authorized, {
        person: "Nina",
        message: "Hi, I am Ana.",
        toolCallId: "call_1",
      }),
    ).rejects.toThrow(/rate limited/i);

    // Conditioned on the room still being empty: postChat can fail after its
    // message commits, and an unconditional delete would take that message
    // — and any reply to it — with the room.
    expect(chatRoomDeleteManyMock).not.toHaveBeenCalled();
  });

  it("leaves a room it did not open standing when the message fails", async () => {
    // The conversation predates this turn; deleting it would take somebody
    // else's history with it.
    const authorized = arm();
    createOrGetDirectRoomMock.mockResolvedValue({
      room: { id: "room_new", name: "Nina" },
      created: false,
    });
    chatMessageCountMock.mockResolvedValue(ROOM_BOT_MESSAGES_PER_HOUR);

    await expect(
      new SokoBotRuntimeService()["openDirectChat"](authorized, {
        person: "Nina",
        message: "Hi, I am Ana.",
        toolCallId: "call_1",
      }),
    ).rejects.toThrow(/rate limited/i);

    expect(chatRoomDeleteManyMock).not.toHaveBeenCalled();
  });

  it("does not let a wildcard stand in for a name", async () => {
    // `%` and `_` are wildcards in Prisma's startsWith, and this string comes
    // from a model reading untrusted text: unescaped, "%" alone would match a
    // colleague at random and open a permanent room with them.
    const authorized = arm();

    await new SokoBotRuntimeService()["openDirectChat"](authorized, {
      person: "%",
      message: "Hi",
      toolCallId: "call_1",
    });

    const where = memberFindManyMock.mock.calls[0]?.[0]?.where;
    const startsWith = where.user.OR[1].name.startsWith;
    expect(startsWith).toBe("\\% ");
  });

  it("matches an address against addresses, never a display name", async () => {
    // A member who sets their display name to counsel@outside.example would
    // otherwise be the match when the owner asks to contact counsel.
    const authorized = arm();

    await new SokoBotRuntimeService()["openDirectChat"](authorized, {
      person: "counsel@outside.example",
      message: "Hi",
      toolCallId: "call_1",
    });

    const where = memberFindManyMock.mock.calls[0]?.[0]?.where;
    expect(where.user).toEqual({
      email: { equals: "counsel@outside.example", mode: "insensitive" },
    });
    expect(JSON.stringify(where.user)).not.toContain("name");
  });

  it("looks up an @handle as a name, never as an address", async () => {
    // The classifier routes "ping @ben" here, so this is the shape the model
    // passes on. Looked up as an address, "@ben" can only ever miss.
    const authorized = arm();

    await new SokoBotRuntimeService()["openDirectChat"](authorized, {
      person: "@ben",
      message: "Hi",
      toolCallId: "call_1",
    });

    const where = memberFindManyMock.mock.calls[0]?.[0]?.where;
    expect(where.user.OR[0].name.equals).toBe("ben");
    expect(JSON.stringify(where.user)).not.toContain("email");
  });

  it("refuses a target that is nothing but an @", async () => {
    // It passes the schema's min(1) and strips to an empty string, which
    // would match a member whose display name is blank.
    const authorized = arm();

    await expect(
      new SokoBotRuntimeService()["openDirectChat"](authorized, {
        person: "@",
        message: "Hi",
        toolCallId: "call_1",
      }),
    ).rejects.toThrow(/Name the person to write to/i);
    expect(memberFindManyMock).not.toHaveBeenCalled();
  });

  it("offers addresses when two names differ only in case", async () => {
    // Compared case-sensitively, "Nina" and "NINA" look like two usable
    // answers — and either one matches both people again, for ever.
    const authorized = arm();
    memberFindManyMock.mockResolvedValue([
      { user: { id: "u1", name: "Nina", email: "nina.a@x.io" } },
      { user: { id: "u2", name: "NINA", email: "nina.b@x.io" } },
    ]);

    await expect(
      new SokoBotRuntimeService()["openDirectChat"](authorized, {
        person: "Nina",
        message: "Hi, I am Ana.",
        toolCallId: "call_1",
      }),
    ).rejects.toThrow(/nina\.a@x\.io, nina\.b@x\.io/);
  });

  it("asks rather than guessing when a name matches two people", async () => {
    // Picking one would mean approaching the wrong colleague, in a room
    // neither of them can leave.
    const authorized = arm();
    memberFindManyMock.mockResolvedValue([
      { user: { id: "u1", name: "Nina Alvarez", email: "nina.a@x.io" } },
      { user: { id: "u2", name: "Nina Brown", email: "nina.b@x.io" } },
    ]);

    await expect(
      new SokoBotRuntimeService()["openDirectChat"](authorized, {
        person: "Nina",
        message: "Hi, I am Ana.",
        toolCallId: "call_1",
      }),
    ).rejects.toThrow(/Nina Alvarez, Nina Brown/);
    expect(createOrGetDirectRoomMock).not.toHaveBeenCalled();
  });

  it("falls back to addresses only when the names themselves collide", async () => {
    const authorized = arm();
    memberFindManyMock.mockResolvedValue([
      { user: { id: "u1", name: "Nina", email: "nina.a@x.io" } },
      { user: { id: "u2", name: "Nina", email: "nina.b@x.io" } },
    ]);

    await expect(
      new SokoBotRuntimeService()["openDirectChat"](authorized, {
        person: "Nina",
        message: "Hi, I am Ana.",
        toolCallId: "call_1",
      }),
    ).rejects.toThrow(/nina\.a@x\.io, nina\.b@x\.io/);
  });

  it("refuses on a turn the owner did not ask for", async () => {
    // Approaching a colleague unprompted puts the owner in front of someone
    // with nobody having asked; the bot can suggest it in their chat instead.
    const authorized = arm();
    const scheduled = {
      turn: { ...SCOPE_TURN, source: "SCHEDULE" },
    } as never;

    await expect(
      new SokoBotRuntimeService()["openDirectChat"](scheduled, {
        person: "Nina",
        message: "Hi, I am Ana.",
        toolCallId: "call_1",
      }),
    ).rejects.toThrow(/turns your owner asked for/i);
    void authorized;
    expect(createOrGetDirectRoomMock).not.toHaveBeenCalled();
  });

  it("refuses a turn another assistant asked for", async () => {
    const asked = {
      turn: { ...SCOPE_TURN, source: "CHAT", chainDepth: 1 },
    } as never;
    arm();

    await expect(
      new SokoBotRuntimeService()["openDirectChat"](asked, {
        person: "Nina",
        message: "Hi, I am Ana.",
        toolCallId: "call_1",
      }),
    ).rejects.toThrow(/turns your owner asked for/i);
    expect(createOrGetDirectRoomMock).not.toHaveBeenCalled();
  });

  it("stops one turn approaching the whole organization", async () => {
    // A turn may make 64 tool calls; without this one instruction could open
    // a direct with every member at once.
    const authorized = arm();
    toolCallCountMock.mockResolvedValue(5);

    await expect(
      new SokoBotRuntimeService()["openDirectChat"](authorized, {
        person: "Nina",
        message: "Hi, I am Ana.",
        toolCallId: "call_6",
      }),
    ).rejects.toThrow(/at most 5 direct chats/i);
    expect(createOrGetDirectRoomMock).not.toHaveBeenCalled();
  });

  it("refuses someone outside the organization", async () => {
    // Otherwise a bot could start a conversation with anyone whose id it can
    // name, from a workspace they have nothing to do with.
    const authorized = arm();
    memberFindManyMock.mockResolvedValue([]);
    coworkerFindManyMock.mockResolvedValue([]);
    sokoBotFindManyMock.mockResolvedValue([]);
    chatRoomFindManyMock.mockResolvedValue([]);
    userFindManyMock.mockResolvedValue([
      { id: "user_colleague", name: "Nina Weber", email: "nina@x.io" },
    ]);

    const opened = new SokoBotRuntimeService()["openDirectChat"](authorized, {
      person: "Stranger",
      message: "Hi, I am Ana.",
      toolCallId: "call_1",
    });
    await expect(opened).rejects.toThrow(SokoBotRuntimeValidationError);
    await expect(opened).rejects.toThrow(
      'No member of this organization matches "Stranger". Members: Nina Weber.',
    );
    expect(createOrGetDirectRoomMock).not.toHaveBeenCalled();
  });

  it("refuses when the workspace has no organization", async () => {
    const authorized = arm();
    workspaceFindUniqueMock.mockResolvedValue({ organizationId: null });

    await expect(
      new SokoBotRuntimeService()["openDirectChat"](authorized, {
        person: "Nina",
        message: "Hi, I am Ana.",
        toolCallId: "call_1",
      }),
    ).rejects.toThrow(/need an organization workspace/i);
    expect(createOrGetDirectRoomMock).not.toHaveBeenCalled();
  });

  it("does not open a second room with its own owner", async () => {
    // The owner already has the bot's direct room; a second would split the
    // conversation in two.
    const authorized = arm();
    memberFindManyMock.mockResolvedValue([
      { user: { id: SCOPE.userId, name: "Owner", email: "owner@x.io" } },
    ]);

    await expect(
      new SokoBotRuntimeService()["openDirectChat"](authorized, {
        person: "Owner",
        message: "Hi, I am Ana.",
        toolCallId: "call_1",
      }),
    ).rejects.toThrow(/already have a direct chat with your owner/i);
    expect(createOrGetDirectRoomMock).not.toHaveBeenCalled();
  });

  it("tells its owner something in their chat when a teammate asks", async () => {
    const authorized = {
      ...(arm() as object),
      askedByKind: "TEAMMATE",
    } as never;
    memberFindManyMock.mockResolvedValue([
      { user: { id: SCOPE.userId, name: "Owner", email: "owner@x.io" } },
    ]);
    const prisma = (await import("@/lib/db/prisma")).default as unknown as {
      chatRoom: { findFirst: ReturnType<typeof vi.fn> };
    };
    prisma.chatRoom.findFirst.mockResolvedValueOnce({ id: "owner-room" });
    const service = new SokoBotRuntimeService();
    const postChat = vi.fn().mockResolvedValue({ ok: true });
    (service as unknown as { postChat: typeof postChat }).postChat = postChat;

    await service["openDirectChat"](authorized, {
      person: "Owner",
      message: "Why did the scarecrow win an award?",
      toolCallId: "call_1",
    });

    expect(postChat).toHaveBeenCalledWith(authorized, {
      roomId: "owner-room",
      content: "Why did the scarecrow win an award?",
      toolCallId: "call_1",
    });
    expect(createOrGetDirectRoomMock).not.toHaveBeenCalled();
  });
});

describe("ask_coworker", () => {
  const SCOPE_TURN = {
    id: SCOPE.turnId,
    sokoBotId: SCOPE.sokoBotId,
    actingUserId: SCOPE.userId,
    requestedByUserId: SCOPE.userId,
    workspaceId: SCOPE.workspaceId,
    eveSessionId: SCOPE.sessionId,
    source: "CHAT",
    chainDepth: 0,
  };
  const ELENA = { id: "cow_elena", name: "Elena", slug: "elena" };
  const coworkerFindMany = vi.fn();
  const outboxUpsert = vi.fn();

  function arm() {
    vi.clearAllMocks();
    outboxUpsert.mockResolvedValue({ id: "effect" });
    getEnvMock.mockReturnValue({ SOKO_BOT_ENABLED: true });
    toolCallCountMock.mockResolvedValue(0);
    workspaceFindUniqueMock.mockResolvedValue({ organizationId: "org_1" });
    validateChatCoworkerIdsMock.mockResolvedValue(["cow_elena"]);
    coworkerFindMany.mockResolvedValue([ELENA]);
    createOrGetCoworkerQuestionRoomMock.mockResolvedValue({
      id: "room_ask",
      name: "Ask Elena",
      created: true,
    });
    chatRoomFindFirstMock.mockResolvedValue({
      id: "room_ask",
      name: "Ask Elena",
      kind: "channel",
    });
    chatSokoBotMemberFindManyMock.mockResolvedValue([]);
    chatCoworkerMemberFindManyMock.mockResolvedValue([{ coworker: ELENA }]);
    chatMessageCountMock.mockResolvedValue(0);
    transactionChatMessageCreateMock.mockResolvedValue({
      id: "msg_1",
      createdAt: new Date("2026-10-20T10:00:00.000Z"),
    });
    transactionChatMentionCreateManyMock.mockResolvedValue({ count: 1 });
    transactionChatRoomUpdateMock.mockResolvedValue({});
    serializableTransactionMock.mockImplementation(
      async (run: (tx: unknown) => unknown) =>
        await run({
          $queryRaw: vi.fn().mockResolvedValue([]),
          sokoBotRuntimeEvent: { findFirst: runtimeEventFindFirstMock },
          sokoBotSchedule: { findFirst: scheduleFindFirstMock },
          sokoBotScheduleRun: { findFirst: scheduleRunOriginMock },
          sokoBotTurn: {
            findFirst: vi.fn().mockResolvedValue({ id: SCOPE.turnId }),
            findUnique: turnFindUniqueMock,
          },
          workspace: {
            findFirst: vi.fn().mockResolvedValue({ id: SCOPE.workspaceId }),
            findUnique: workspaceFindUniqueMock,
          },
          member: { findFirst: vi.fn().mockResolvedValue({ id: "member" }) },
          coworker: { findMany: coworkerFindMany },
          sokoBotToolCall: {
            update: vi
              .fn()
              .mockResolvedValue({ id: "receipt", capability: "ask_coworker" }),
          },
          sokoBotEffectOutbox: { upsert: outboxUpsert },
          chatRoomCoworkerMember: { findMany: chatCoworkerMemberFindManyMock },
          chatRoomSokoBotMember: { findMany: chatSokoBotMemberFindManyMock },
          chatRoomUserMember: { findFirst: chatRoomUserMemberFindFirstMock },
          chatRoomMessage: {
            create: transactionChatMessageCreateMock,
            count: chatMessageCountMock,
            findFirst: transactionChatMessageFindFirstMock,
          },
          chatRoomMention: {
            createMany: transactionChatMentionCreateManyMock,
            findMany: mentionFindManyMock,
          },
          chatRoom: {
            update: transactionChatRoomUpdateMock,
            findFirst: chatRoomFindFirstMock,
            findUniqueOrThrow: vi.fn().mockResolvedValue({
              userMembers: [{ userId: SCOPE.userId }],
              coworkerMembers: [{ coworkerId: "cow_elena" }],
              sokoBotMembers: [{ sokoBotId: SCOPE.sokoBotId }],
            }),
          },
        }),
    );
    return {
      provenance: { network: "mainnet" },
      turn: SCOPE_TURN,
      askedByKind: "OWNER",
      reader: { sharedScope: null },
    } as never;
  }

  const ask = (
    authorized: never,
    question = "Can you write a German landing page? What would you need?",
  ) =>
    new SokoBotRuntimeService()["askCoworker"](authorized, {
      coworkerIds: ["cow_elena"],
      question,
      toolCallId: "call_1",
    });

  it("asks in a room with the owner and stages a mention Elena answers", async () => {
    const authorized = arm();

    const result = await ask(authorized);

    expect(createOrGetCoworkerQuestionRoomMock).toHaveBeenCalledWith(
      expect.any(Object),
      {
        organizationId: "org_1",
        memberUserId: SCOPE.userId,
        sokoBotId: SCOPE.sokoBotId,
        coworkers: [ELENA],
        discoverability: "private",
      },
    );
    // The mention is what the Coworker dispatch answers; the outbox turns it
    // from staged to pending once the audience is rechecked.
    expect(transactionChatMentionCreateManyMock).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          messageId: "msg_1",
          coworkerId: "cow_elena",
          status: "staged",
        }),
      ],
      skipDuplicates: true,
    });
    expect(result).toMatchObject({
      roomId: "room_ask",
      name: "Ask Elena",
      created: true,
      coworkers: [ELENA],
      queuedMentions: 1,
    });
  });

  it("mentions the Coworker when the question does not", async () => {
    const authorized = arm();

    await ask(authorized, "Can you do this?");

    expect(outboxUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          payload: expect.objectContaining({
            content: "@elena Can you do this?",
          }),
        }),
      }),
    );
  });

  it.each([
    ["a scheduled turn", { source: "SCHEDULE" }, "OWNER"],
    ["a chained turn", { chainDepth: 1 }, "OWNER"],
    ["a teammate's request", {}, "TEAMMATE"],
    ["another assistant's request", {}, "ASSISTANT"],
  ])("refuses %s", async (_label, turn, askedByKind) => {
    arm();

    await expect(
      ask({
        turn: { ...SCOPE_TURN, ...turn },
        askedByKind,
        reader: { sharedScope: null },
      } as never),
    ).rejects.toThrow(/owner's own requests/);
    expect(createOrGetCoworkerQuestionRoomMock).not.toHaveBeenCalled();
  });

  describe("on a shared bot", () => {
    const sharedScope = {
      sokoBotId: SCOPE.sokoBotId,
      workspaceId: SCOPE.workspaceId,
      projectId: "project_1",
    };
    const shared = (overrides: object = {}) =>
      ({
        ...(arm() as object),
        askedByKind: "TEAMMATE",
        reader: { sharedScope },
        ...overrides,
      }) as never;

    it("asks for the member who asked, in a public room", async () => {
      await expect(ask(shared())).resolves.toMatchObject({
        roomId: "room_ask",
        queuedMentions: 1,
      });
      expect(createOrGetCoworkerQuestionRoomMock).toHaveBeenCalledWith(
        expect.any(Object),
        {
          organizationId: "org_1",
          memberUserId: SCOPE.userId,
          sokoBotId: SCOPE.sokoBotId,
          coworkers: [ELENA],
          discoverability: "public",
        },
      );
    });

    it.each([
      ["another bot's message", { askedByKind: "ASSISTANT" }],
      ["its own rhythm", { turn: { ...SCOPE_TURN, source: "SCHEDULE" } }],
      ["a chained turn", { turn: { ...SCOPE_TURN, chainDepth: 1 } }],
      [
        "a turn nobody asked for",
        { turn: { ...SCOPE_TURN, actingUserId: null } },
      ],
    ])("does not ask on %s", async (_label, overrides) => {
      await expect(ask(shared(overrides))).rejects.toThrow(
        /member's own request in chat/,
      );
      expect(createOrGetCoworkerQuestionRoomMock).not.toHaveBeenCalled();
    });
  });

  it("stops after three questions in one turn", async () => {
    const authorized = arm();
    toolCallCountMock.mockResolvedValue(3);

    await expect(ask(authorized)).rejects.toThrow(/at most 3 times/);
    expect(createOrGetCoworkerQuestionRoomMock).not.toHaveBeenCalled();
  });

  it("needs an organization workspace", async () => {
    const authorized = arm();
    workspaceFindUniqueMock.mockResolvedValue({ organizationId: null });

    await expect(ask(authorized)).rejects.toThrow(/organization workspace/);
  });

  it("says what to do when a Coworker cannot chat", async () => {
    const authorized = arm();
    const { HTTPException } = await import("hono/http-exception");
    validateChatCoworkerIdsMock.mockRejectedValue(
      new HTTPException(400, {
        message: "Room AI coworkers must be active chat coworkers",
      }),
    );

    await expect(ask(authorized)).rejects.toThrow(/DRAFT Task/);
    expect(createOrGetCoworkerQuestionRoomMock).not.toHaveBeenCalled();
  });
});

describe("get_agent_input_schema", () => {
  function armTurn() {
    vi.clearAllMocks();
    availabilityMock.mockResolvedValue({
      disabled: false,
      disabledAt: null,
      disabledReason: null,
    });
    getEnvMock.mockReturnValue({
      SOKO_BOT_ENABLED: true,
      SOKO_BOT_EVE_PROJECT_ID: "prj_soko_bot",
      SOKO_BOT_EVE_ENVIRONMENT: "production",
    });
    turnFindUniqueMock.mockResolvedValue({
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["get_agent_input_schema"],
      contextSnapshot: {
        id: "01960001-0001-7001-8001-000000000004",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      userMessage: "What does this agent need?",
      classification: { confidence: 1 },
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: { archivedAt: null, status: "RUNNING" },
    });
    toolCallFindUniqueMock.mockResolvedValue(null);
    transactionToolCallFindUniqueMock.mockResolvedValue(null);
    transactionToolCallCountMock.mockResolvedValue(0);
    transactionToolCallCreateMock.mockResolvedValue({});
    // Re-armed rather than inherited: the describes above replace this with
    // their own chat-shaped transaction, and clearAllMocks drops the
    // implementation the module mock installed.
    serializableTransactionMock.mockImplementation(
      async (run: (tx: unknown) => unknown) =>
        await run({
          $queryRaw: transactionTurnLockMock,
          sokoBotToolCall: {
            count: transactionToolCallCountMock,
            create: transactionToolCallCreateMock,
            findUnique: transactionToolCallFindUniqueMock,
            update: transactionToolCallUpdateMock,
            upsert: vi.fn().mockResolvedValue({}),
          },
        }),
    );
  }

  function ask(toolCallId: string) {
    return new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "get_agent_input_schema",
      toolCallId,
      input: { agentId: "01960001-0001-7001-8001-0000000000aa" },
    });
  }

  it("in an eval lane, never calls a real Agent's API, and answers for the stand-in", async () => {
    armTurn();
    evalLaneFindUniqueMock.mockResolvedValue({ lane: 1 });
    // Every later test must see no lane, whatever happens here.
    onTestFinished(() => {
      evalLaneFindUniqueMock.mockReset();
    });
    agentFindFirstMock.mockResolvedValue({
      id: "01960001-0001-7001-8001-0000000000aa",
      name: "Real Agent",
      status: "ONLINE",
      blockchainIdentifier: null,
      apiBaseUrl: "https://agent.example.com",
      metadataOverride: null,
    });
    await expect(ask("call_real_agent_in_lane")).rejects.toThrow(
      /not available in this workspace/,
    );
    const { EVAL_AGENT_BASE_URL } = await import("@/lib/evals/fake-agent");
    agentFindFirstMock.mockResolvedValue({
      id: "01960001-0001-7001-8001-0000000000aa",
      name: "Eval Agent",
      status: "ONLINE",
      blockchainIdentifier: null,
      apiBaseUrl: EVAL_AGENT_BASE_URL,
      metadataOverride: null,
    });
    await expect(ask("call_eval_agent_in_lane")).resolves.toBeTruthy();
  });

  it("says an Agent is offline rather than missing", async () => {
    // The bot had the id right; being told "not found" sent it hunting for
    // another one instead of picking a different Agent.
    armTurn();
    agentFindFirstMock.mockResolvedValue({
      id: "01960001-0001-7001-8001-0000000000aa",
      name: "Offline Agent",
      status: "OFFLINE",
      blockchainIdentifier: null,
      apiBaseUrl: "https://agent.example.com",
      metadataOverride: null,
    });

    await expect(ask("call_offline_agent")).rejects.toThrow(
      /not available to hire right now \(offline\)/i,
    );
  });

  it("keeps an unlisted Agent hidden instead of confirming it exists", async () => {
    // `isShown` stays in the query, so a bot holding a stray UUID cannot use
    // this tool to enumerate rows `find_agents` deliberately does not return.
    armTurn();
    agentFindFirstMock.mockResolvedValue(null);

    await expect(ask("call_hidden_agent")).rejects.toThrow("Agent not found");
    expect(agentFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ isShown: true }),
      }),
    );
  });
});

describe("external effect receipt finalization", () => {
  const proposal = { filename: "synthetic.md", content: "Synthetic content" };
  const inputHash = createHash("sha256")
    .update(canonicalJson(proposal))
    .digest("hex");

  function prepare() {
    vi.clearAllMocks();
    toolCallFindUniqueMock.mockResolvedValue(null);
    transactionToolCallFindUniqueMock.mockResolvedValue(null);
    transactionToolCallCountMock.mockResolvedValue(0);
    toolCallUpdateManyMock.mockReset().mockResolvedValue({ count: 1 });
    const mutationTurn = vi.fn().mockResolvedValue({ id: SCOPE.turnId });
    serializableTransactionMock.mockImplementation(async (operation) =>
      operation({
        $queryRaw: transactionTurnLockMock,
        sokoBotTurn: { findFirst: mutationTurn },
        workspace: {
          findFirst: vi
            .fn()
            .mockResolvedValue({ id: SCOPE.workspaceId, organizationId: null }),
        },
        sokoBotToolCall: {
          findUnique: transactionToolCallFindUniqueMock,
          count: transactionToolCallCountMock,
          create: transactionToolCallCreateMock,
          updateMany: toolCallUpdateManyMock,
        },
      }),
    );
    const service = new SokoBotRuntimeService();
    service.authorize = vi.fn().mockResolvedValue({
      turn: {
        id: SCOPE.turnId,
        sokoBotId: SCOPE.sokoBotId,
        actingUserId: SCOPE.userId,
        requestedByUserId: SCOPE.userId,
        workspaceId: SCOPE.workspaceId,
      },
    });
    const dispatch = vi.fn().mockResolvedValue({
      id: "01a0f400-0000-7000-8000-000000000001",
      filename: "synthetic.md",
      link: "/drive/files/01a0f400-0000-7000-8000-000000000001",
      size: 17,
    });
    service["executeAuthorizedTool"] = dispatch;
    return { service, dispatch, mutationTurn };
  }

  it("records uncertainty before dispatch and a specific provider acknowledgment afterward", async () => {
    const { service, dispatch } = prepare();
    await service.executeTool({
      ...SCOPE,
      capability: "upload_file",
      toolCallId: "external-one",
      input: proposal,
    });
    expect(toolCallUpdateManyMock.mock.calls[0][0].data).toEqual({
      disposition: "UNKNOWN",
      verification: "NONE",
    });
    expect(toolCallUpdateManyMock.mock.invocationCallOrder[0]).toBeLessThan(
      dispatch.mock.invocationCallOrder[0],
    );
    expect(toolCallUpdateManyMock.mock.calls[1][0].data).toMatchObject({
      status: "COMPLETED",
      disposition: "APPLIED",
      verification: "PROVIDER_ACK",
      targetId: "01a0f400-0000-7000-8000-000000000001",
    });
  });

  it("never dispatches after transactional authority is revoked", async () => {
    const { service, dispatch, mutationTurn } = prepare();
    mutationTurn.mockResolvedValue(null);
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "upload_file",
        toolCallId: "revoked",
        input: proposal,
      }),
    ).rejects.toThrow("no longer writable");
    expect(dispatch).not.toHaveBeenCalled();
    expect(toolCallUpdateManyMock).not.toHaveBeenCalled();
  });

  it("never dispatches without a reserved row", async () => {
    const { service, dispatch } = prepare();
    toolCallUpdateManyMock.mockResolvedValueOnce({ count: 0 });
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "upload_file",
        toolCallId: "external-one",
        input: proposal,
      }),
    ).rejects.toThrow("reservation is unavailable");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("dispatches stale same-turn semantic retries with the canonical receipt call id", async () => {
    const { service, dispatch } = prepare();
    const localInput = { taskId: "task-one", name: "Synthetic task" };
    const localHash = createHash("sha256")
      .update(canonicalJson(localInput))
      .digest("hex");
    toolCallFindUniqueMock.mockResolvedValueOnce(null);
    transactionToolCallFindUniqueMock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: "receipt-one",
        turnId: SCOPE.turnId,
        toolCallId: "canonical-call",
        capability: "update_task",
        inputHash: localHash,
        status: "PENDING",
        updatedAt: new Date(0),
      });
    await service.executeTool({
      ...SCOPE,
      capability: "update_task",
      toolCallId: "retry-call",
      input: localInput,
    });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ toolCallId: "canonical-call" }),
    );
    expect(toolCallUpdateManyMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          turnId: SCOPE.turnId,
          toolCallId: "canonical-call",
          status: "PENDING",
        },
      }),
    );
  });

  it("links a semantic replay to the original receipt without copying execution proof", async () => {
    const { service, dispatch } = prepare();
    transactionToolCallFindUniqueMock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: "original-receipt",
        turnId: "previous-turn",
        toolCallId: "original-call",
        capability: "upload_file",
        inputHash,
        status: "COMPLETED",
        disposition: "APPLIED",
        result: { url: "https://blob.example/synthetic" },
      });
    await service.executeTool({
      ...SCOPE,
      capability: "upload_file",
      toolCallId: "replayed-call",
      input: { content: proposal.content, filename: proposal.filename },
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(toolCallCreateMock).toHaveBeenCalledWith({
      where: {
        turnId_toolCallId: {
          turnId: SCOPE.turnId,
          toolCallId: "replayed-call",
        },
      },
      create: expect.objectContaining({
        replayedReceiptId: "original-receipt",
        disposition: "ALREADY_SATISFIED",
        verification: "NONE",
        status: "COMPLETED",
      }),
      update: {},
    });
    expect(toolCallCreateMock.mock.calls[0][0].create).not.toHaveProperty(
      "committedAt",
    );
    expect(toolCallCreateMock.mock.calls[0][0].create).not.toHaveProperty(
      "operationKey",
    );
  });

  it("does not move a stale prior-turn receipt into a new turn", async () => {
    const { service, dispatch } = prepare();
    toolCallFindUniqueMock.mockResolvedValueOnce({
      id: "receipt-one",
      turnId: "previous-turn",
      toolCallId: "canonical-call",
      capability: "update_task",
      inputHash,
      status: "PENDING",
      updatedAt: new Date(0),
    });
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "update_task",
        toolCallId: "retry-call",
        input: proposal,
      }),
    ).rejects.toThrow("Previous-turn operation requires reconciliation");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("marks stale external reservations unknown and never repeats the effect", async () => {
    const { service, dispatch } = prepare();
    toolCallFindUniqueMock.mockResolvedValue({
      id: "receipt-one",
      status: "PENDING",
      capability: "upload_file",
      inputHash,
      updatedAt: new Date(0),
    });
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "upload_file",
        toolCallId: "external-one",
        input: proposal,
      }),
    ).rejects.toThrow("reconciliation");
    expect(dispatch).not.toHaveBeenCalled();
    expect(toolCallUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          status: "FAILED",
          disposition: "UNKNOWN",
          verification: "NONE",
        },
      }),
    );
  });

  it("preserves uncertainty after a timeout, including a retry with a completed decision marker", async () => {
    const { service, dispatch } = prepare();
    dispatch.mockRejectedValueOnce(new Error("Timed out after send"));
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "upload_file",
        toolCallId: "external-one",
        input: proposal,
      }),
    ).rejects.toThrow("Timed out");
    expect(toolCallUpdateManyMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "FAILED",
          disposition: "UNKNOWN",
        }),
      }),
    );
    toolCallFindUniqueMock.mockResolvedValueOnce({
      id: "receipt-one",
      status: "COMPLETED",
      disposition: "UNKNOWN",
      capability: "upload_file",
      inputHash,
    });
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "upload_file",
        toolCallId: "external-one",
        input: proposal,
      }),
    ).rejects.toThrow("reconciliation");
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("records a refusal before anything was sent as rejected, not unknown", async () => {
    const { service, dispatch } = prepare();
    dispatch.mockRejectedValueOnce(
      new SokoBotRefusedUnsentError('A file named "notes.md" already exists.'),
    );
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "upload_file",
        toolCallId: "external-one",
        input: proposal,
      }),
    ).rejects.toThrow("already exists");
    expect(toolCallUpdateManyMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "FAILED",
          disposition: "REJECTED",
        }),
      }),
    );
  });
});

describe("Soko Bot project social tools", () => {
  const projectId = "01960001-0001-7001-8001-000000000011";
  const postId = "01960001-0001-7001-8001-000000000012";
  const accountId = "01960001-0001-7001-8001-000000000013";
  const quotedId = "01960001-0001-7001-8001-000000000014";
  const media = {
    pathname: "drive/users/owner/launch.png",
    fileUrl: "https://store.public.blob.vercel-storage.com/launch.png",
    name: "launch.png",
    size: 240000,
    mimeType: "image/png",
    kind: "image" as const,
  };
  const capabilities = [
    "list_project_social_accounts",
    "get_posting_instructions",
    "list_ad_accounts",
    "list_ad_campaigns",
    "find_ad_targeting",
    "get_market_keywords",
    "create_ad_campaign",
    "get_ad_campaign",
    "update_ad_campaign",
    "edit_ad_campaign",
    "delete_ad_campaign",
    "list_integration_tools",
    "run_integration_tool",
    "list_social_posts",
    "list_social_post_statistics",
    "refresh_social_post_statistics",
    "list_social_account_statistics",
    "refresh_social_account_statistics",
    "get_social_post",
    "create_social_post",
    "update_social_post",
    "update_social_posts",
    "schedule_social_post",
    "cancel_social_post",
    "publish_social_post",
  ];
  const post = {
    id: postId,
    projectId,
    provider: "x",
    text: "Launch",
    firstComment: null,
    media: [],
    threadParts: [],
    quotedPostId: null,
    quotedPost: null,
    needsAttentionReason: null,
    threadPartCount: 1,
    publishedThreadPartCount: 0,
    failedThreadPartPosition: null,
    partiallyPublished: false,
    publishingThreadPartPosition: null,
    status: "DRAFT",
    scheduledAt: null,
    timezone: null,
    socialConnection: {
      id: accountId,
      externalHandle: "launch",
      displayName: null,
      avatarUrl: null,
      subscriptionType: null,
      status: "active",
      personalProfile: false,
    },
    creator: { kind: "sokoBot", id: SCOPE.sokoBotId, name: "Lili" },
    scheduledByUserId: null,
    scheduledByCoworkerId: null,
    canceledAt: null,
    publishedAt: null,
    publishedExternalId: null,
    publishedUrl: null,
    lastError: null,
    attemptCount: 0,
    nextAttemptAt: null,
    lastAttemptAt: null,
    lastAttempt: null,
    revision: 2,
    createdAt: "2026-09-28T12:00:00Z",
    updatedAt: "2026-09-28T12:00:00Z",
    canEdit: true,
    canSchedule: true,
    canCancel: true,
    canPublishNow: true,
    canApprove: false,
    canReject: false,
    canDuplicate: false,
    connectionNeedsReconnect: false,
  };
  const tx = {
    $queryRaw: transactionTurnLockMock,
    user: { findUnique: social.owner },
    workspace: { findFirst: transactionWorkspaceFindFirstMock },
    sokoBotRuntimeEvent: { findFirst: runtimeEventFindFirstMock },
    sokoBotTurn: {
      findFirst: transactionTurnFindFirstMock,
      findUnique: turnFindUniqueMock,
    },
    sokoBotToolCall: {
      findUnique: transactionToolCallFindUniqueMock,
      count: transactionToolCallCountMock,
      create: transactionToolCallCreateMock,
      update: transactionToolCallUpdateMock,
      updateMany: toolCallUpdateManyMock,
    },
  };

  const baseTurn = (overrides: Record<string, unknown> = {}) => ({
    ...SCOPE,
    requestedByUserId: SCOPE.userId,
    id: SCOPE.turnId,
    eveSessionId: SCOPE.sessionId,
    source: "CHAT",
    chainDepth: 0,
    capabilityNames: capabilities,
    contextSnapshot: {
      id: "snapshot",
      packet: {
        memory: { version: 1 },
        trigger: { askedBy: { kind: "OWNER" } },
      },
    },
    status: "RUNNING",
    createdAt: new Date(),
    deadlineAt: new Date(Date.now() + 60_000),
    leaseExpiresAt: new Date(Date.now() + 60_000),
    sokoBot: { archivedAt: null, adminPausedAt: null, status: "RUNNING" },
    ...overrides,
  });

  const monthEventTurn = (overrides: Record<string, unknown> = {}) =>
    baseTurn({
      source: "EVENT",
      versionId: "cmo-v30",
      ...overrides,
    });

  beforeEach(() => {
    vi.clearAllMocks();
    for (const mock of Object.values(social)) mock.mockReset();
    social.updateProblems.mockResolvedValue([]);
    social.ownMessage.mockResolvedValue({ problem: null, costUsd: 0 });
    social.linkedInOpening.mockResolvedValue({ problem: null, costUsd: 0 });
    social.variedMonth.mockReturnValue(false);
    social.stamp.mockResolvedValue(null);
    availabilityMock.mockResolvedValue({ disabled: false });
    runtimeEventFindFirstMock.mockResolvedValue(null);
    getEnvMock.mockReturnValue({ SOKO_BOT_ENABLED: true });
    social.owner.mockResolvedValue({ banned: false, banExpires: null });
    social.seat.mockResolvedValue(undefined);
    social.project.mockResolvedValue({ workspace: { organization: null } });
    social.xTiers.mockResolvedValue(new Map());
    social.listAccounts.mockResolvedValue([
      {
        id: accountId,
        provider: "youtube",
        externalHandle: "Launch channel",
        displayName: "Launch channel",
        avatarUrl: null,
        subscriptionType: null,
        status: "active",
        connectedAt: "2026-09-28T12:00:00Z",
        disconnectedAt: null,
        personalProfile: false,
      },
    ]);
    social.listStatistics.mockResolvedValue({
      posts: [post],
      summary: [],
      nextCursor: null,
    });
    social.refreshStatistics.mockResolvedValue(post);
    social.listAccountStatistics.mockResolvedValue({
      accounts: [{ id: accountId, statistics: null, postCount: 0 }],
      posts: [],
      nextCursor: null,
    });
    social.refreshAccountStatistics.mockResolvedValue({
      account: { id: accountId, statistics: null, postCount: 0 },
      importedPostCount: 2,
    });
    social.list.mockResolvedValue({
      posts: [post],
      pagination: { hasMore: false },
    });
    for (const mock of [
      social.get,
      social.create,
      social.update,
      social.schedule,
      social.cancel,
    ])
      mock.mockResolvedValue(post);
    social.publish.mockResolvedValue({
      ...post,
      status: "PUBLISHED",
      publishedExternalId: "x-post-1",
      publishedUrl: "https://x.com/launch/status/1",
    });
    workspaceFindFirstMock.mockResolvedValue({
      id: SCOPE.workspaceId,
      organizationId: "organization-one",
    });
    transactionWorkspaceFindFirstMock.mockResolvedValue({
      id: SCOPE.workspaceId,
      organizationId: "organization-one",
    });
    transactionTurnFindFirstMock.mockResolvedValue({ id: SCOPE.turnId });
    toolCallFindUniqueMock.mockResolvedValue(null);
    transactionToolCallFindUniqueMock.mockResolvedValue(null);
    transactionToolCallCountMock.mockResolvedValue(0);
    transactionToolCallUpdateMock.mockResolvedValue({});
    toolCallUpdateManyMock.mockResolvedValue({ count: 1 });
    serializableTransactionMock.mockImplementation(async (operation) =>
      operation(tx),
    );
    turnFindUniqueMock.mockResolvedValue(baseTurn());
  });

  it.each([null, "other", "utxo"])(
    "lists account metadata and providers for Project workspace %s without beta membership",
    async (organizationSlug) => {
      social.project.mockResolvedValue({
        workspace: {
          organization: organizationSlug ? { slug: organizationSlug } : null,
        },
      });
      const result = await new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "list_project_social_accounts",
        toolCallId: "accounts",
        input: { projectId },
      });
      expect(social.listAccounts).toHaveBeenCalledWith({
        projectId,
        workspaceId: SCOPE.workspaceId,
      });
      expect(social.project).toHaveBeenCalledWith({
        projectId,
        workspaceId: SCOPE.workspaceId,
      });
      expect(result).toEqual({
        enabledProviders: ["x", "youtube", "linkedin", "instagram", "facebook"],
        writingGuides: {
          youtube: expect.arrayContaining([
            expect.stringMatching(/^Plain text/),
          ]),
        },
        accounts: [
          expect.objectContaining({
            provider: "youtube",
            externalHandle: "Launch channel",
          }),
        ],
      });
      expect(social.seat).toHaveBeenCalledWith(
        SCOPE.userId,
        "organization-one",
        expect.anything(),
      );
    },
  );

  it("refuses a month post that repeats another before the save's transaction", async () => {
    turnFindUniqueMock.mockResolvedValue(monthEventTurn());
    social.ownMessage.mockResolvedValueOnce({
      problem: 'Rewrite the post: it says nearly what the post "Fees" says.',
      costUsd: 0,
    });
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "update_social_post",
        toolCallId: "repeat",
        input: { projectId, postId, revision: 1, text: "Fees again" },
      }),
    ).rejects.toThrow('it says nearly what the post "Fees" says');
    expect(social.ownMessage).toHaveBeenCalledWith({
      postId,
      workspaceId: SCOPE.workspaceId,
      text: "Fees again",
    });
    expect(social.update).not.toHaveBeenCalled();
  });

  it("combines deterministic formatting, caveat, and picture problems with semantic duplicate checks into one refusal", async () => {
    turnFindUniqueMock.mockResolvedValue(monthEventTurn());
    social.updateProblems.mockResolvedValueOnce([
      "Rewrite the post: it has an em dash.",
      'Use another picture: "hero.png" is already on post 0190e0c9-0000-7000-8000-0000000000aa ("Launch"), and each post gets its own. Generate a new image with generate_image, attach an unused file from list_files, or omit media.',
    ]);
    social.ownMessage.mockResolvedValueOnce({
      problem: 'Rewrite the post: it says nearly what the post "Fees" says.',
      costUsd: 0,
    });

    const err = await new SokoBotRuntimeService()
      .executeTool({
        ...SCOPE,
        capability: "update_social_post",
        toolCallId: "combined-refusal",
        input: { projectId, postId, revision: 1, text: "Fees — again" },
      })
      .catch((error: unknown) => error);
    expect(err).toBeInstanceOf(Error);
    const message = (err as Error).message;
    expect(message).toContain("it has an em dash");
    expect(message).toContain("Use another picture");
    expect(message).toContain('it says nearly what the post "Fees" says');
    expect(social.update).not.toHaveBeenCalled();
  });

  it("combines problems when the owner changes only the comment and picture", async () => {
    const formatting = "Rewrite the post: it has an em dash.";
    const reuse =
      "Use another picture: this one is already on a different post.";
    social.updateProblems.mockResolvedValueOnce([formatting, reuse]);
    social.update.mockRejectedValueOnce(new Error(formatting));
    const result = new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "update_social_post",
      toolCallId: "comment-picture",
      input: {
        projectId,
        postId,
        revision: 1,
        firstComment: "Details — here.",
        media: [media],
      },
    });
    await expect(result).rejects.toThrow(reuse);
    expect(social.ownMessage).not.toHaveBeenCalled();
    expect(social.update).not.toHaveBeenCalled();
  });

  it("saves a batch of posts one by one and names every refused post in one answer", async () => {
    turnFindUniqueMock.mockResolvedValue(monthEventTurn());
    const otherId = "0190e0c9-0000-7000-8000-0000000000b2";
    social.update.mockResolvedValueOnce(post);
    social.ownMessage
      .mockResolvedValueOnce({ problem: null, costUsd: 0 })
      .mockResolvedValueOnce({
        problem: 'Rewrite the post: it says nearly what the post "Fees" says.',
        costUsd: 0,
      });

    const result = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "update_social_posts",
      toolCallId: "batch",
      input: {
        projectId,
        posts: [
          { postId, revision: 2, text: "Stake today" },
          { postId: otherId, revision: 1, text: "Fees again" },
        ],
      },
    });

    expect(result).toEqual({
      saved: [{ postId, revision: 2, status: "DRAFT" }],
      refused: [
        {
          postId: otherId,
          problem:
            'Rewrite the post: it says nearly what the post "Fees" says.',
        },
      ],
    });
    expect(social.update).toHaveBeenCalledTimes(1);
  });

  it("moves scheduledAt and timezone on DRAFT and NEEDS_APPROVAL posts via update_social_post without scheduling", async () => {
    const nextSlot = "2026-12-03T09:00:00+00:00";
    const service = new SokoBotRuntimeService();

    for (const allowedStatus of ["DRAFT", "NEEDS_APPROVAL"] as const) {
      social.update.mockClear();
      social.schedule.mockClear();
      social.get.mockResolvedValue({
        ...post,
        status: allowedStatus,
        socialConnection: null,
      });
      social.update.mockResolvedValue({
        ...post,
        status: allowedStatus,
        socialConnection: null,
        scheduledAt: new Date(nextSlot),
        timezone: "Europe/Berlin",
        revision: 3,
      });

      const updated = await service.executeTool({
        ...SCOPE,
        capability: "update_social_post",
        toolCallId: `move-draft-time-${allowedStatus}`,
        input: {
          projectId,
          postId,
          revision: 2,
          scheduledAt: nextSlot,
          timezone: "Europe/Berlin",
        },
      });

      expect(updated).toMatchObject({
        id: postId,
        status: allowedStatus,
        socialConnection: null,
        timezone: "Europe/Berlin",
        revision: 3,
      });
      expect(social.update).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId,
          postId,
          revision: 2,
          scheduledAt: new Date(nextSlot),
          timezone: "Europe/Berlin",
        }),
        expect.anything(),
      );
      expect(social.schedule).not.toHaveBeenCalled();
    }
  });

  it("refuses scheduledAt and timezone-only updates via update_social_post on SCHEDULED, FAILED, and PUBLISHED posts", async () => {
    const nextSlot = "2026-12-03T09:00:00+00:00";
    const service = new SokoBotRuntimeService();

    for (const lockedStatus of ["SCHEDULED", "FAILED", "PUBLISHED"] as const) {
      for (const patch of [
        { scheduledAt: nextSlot },
        { timezone: "Europe/Berlin" },
      ]) {
        social.update.mockClear();
        social.get.mockResolvedValue({ ...post, status: lockedStatus });
        await expect(
          service.executeTool({
            ...SCOPE,
            capability: "update_social_post",
            toolCallId: `refuse-time-${lockedStatus}-${Object.keys(patch)[0]}`,
            input: { projectId, postId, revision: 2, ...patch },
          }),
        ).rejects.toThrow(/schedule_social_post/);
        expect(social.update).not.toHaveBeenCalled();
      }
    }
  });

  it("rechecks status inside the transaction when a draft becomes SCHEDULED before a scheduledAt update commits", async () => {
    const nextSlot = "2026-12-03T09:00:00+00:00";
    social.get
      .mockResolvedValueOnce({ ...post, status: "DRAFT" })
      .mockResolvedValueOnce({ ...post, status: "SCHEDULED" });

    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "update_social_post",
        toolCallId: "draft-time-toctou",
        input: { projectId, postId, revision: 2, scheduledAt: nextSlot },
      }),
    ).rejects.toThrow(/schedule_social_post/);
    expect(social.update).not.toHaveBeenCalled();
  });

  it("moves DRAFT scheduledAt and refuses SCHEDULED scheduledAt within the same update_social_posts batch", async () => {
    const scheduledPostId = "0190e0c9-0000-7000-8000-0000000000b9";
    const nextSlot = "2026-12-03T09:00:00+00:00";
    social.get.mockImplementation(async ({ postId: id }: { postId: string }) =>
      id === scheduledPostId
        ? { ...post, id: scheduledPostId, status: "SCHEDULED" }
        : { ...post, id: postId, status: "DRAFT", socialConnection: null },
    );
    social.update.mockResolvedValueOnce({
      ...post,
      id: postId,
      status: "DRAFT",
      socialConnection: null,
      scheduledAt: new Date(nextSlot),
      revision: 3,
    });

    const result = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "update_social_posts",
      toolCallId: "batch-draft-time",
      input: {
        projectId,
        posts: [
          {
            postId,
            revision: 2,
            scheduledAt: nextSlot,
            timezone: "Europe/Berlin",
          },
          { postId: scheduledPostId, revision: 2, scheduledAt: nextSlot },
        ],
      },
    });

    expect(result).toEqual({
      saved: [{ postId, revision: 3, status: "DRAFT" }],
      refused: [
        {
          postId: scheduledPostId,
          problem: expect.stringContaining("schedule_social_post"),
        },
      ],
    });
    expect(social.update).toHaveBeenCalledTimes(1);
    expect(social.update).toHaveBeenCalledWith(
      expect.objectContaining({
        postId,
        scheduledAt: new Date(nextSlot),
        timezone: "Europe/Berlin",
        allowedQuoteStatuses: new Set(["DRAFT", "NEEDS_APPROVAL"]),
      }),
      expect.anything(),
    );
  });

  it("refuses a draft scheduledAt edit when a dependent quote is outside DRAFT/NEEDS_APPROVAL and reports moved draft quotes in update_social_posts", async () => {
    const blockedDraftId = "0190e0c9-0000-7000-8000-0000000000c1";
    const movedQuoteId = "0190e0c9-0000-7000-8000-0000000000c2";
    const scheduledQuoteId = "0190e0c9-0000-7000-8000-0000000000c3";
    const nextSlot = "2026-12-03T09:00:00+00:00";
    const movedQuoteSlot = new Date("2026-12-03T10:00:00.000Z");

    social.get.mockImplementation(
      async ({ postId: id }: { postId: string }) => ({
        ...post,
        id,
        status: "DRAFT",
        socialConnection: null,
      }),
    );
    social.update.mockImplementation(
      async ({ postId: id }: { postId: string }) => {
        if (id === blockedDraftId) {
          throw new DisallowedMovedQuoteStatusError({
            id: scheduledQuoteId,
            status: "SCHEDULED",
          });
        }
        return {
          ...post,
          id,
          status: "DRAFT",
          socialConnection: null,
          scheduledAt: new Date(nextSlot),
          revision: 3,
          movedQuotes: [{ id: movedQuoteId, scheduledAt: movedQuoteSlot }],
        };
      },
    );

    // Single update_social_post refuses with validation error naming schedule_social_post.
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "update_social_post",
        toolCallId: "single-blocked-quote",
        input: {
          projectId,
          postId: blockedDraftId,
          revision: 2,
          scheduledAt: nextSlot,
        },
      }),
    ).rejects.toThrow(/schedule_social_post/);

    // Bulk update_social_posts refuses the blocked draft and reports moved dependent draft quotes.
    const bulkResult = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "update_social_posts",
      toolCallId: "batch-moved-quotes",
      input: {
        projectId,
        posts: [
          { postId, revision: 2, scheduledAt: nextSlot },
          { postId: blockedDraftId, revision: 2, scheduledAt: nextSlot },
        ],
      },
    });

    expect(bulkResult).toEqual({
      saved: [
        {
          postId,
          revision: 3,
          status: "DRAFT",
          movedQuotes: [
            {
              postId: movedQuoteId,
              scheduledAt: movedQuoteSlot.toISOString(),
            },
          ],
        },
      ],
      refused: [
        {
          postId: blockedDraftId,
          problem: expect.stringContaining(scheduledQuoteId),
        },
      ],
    });
  });

  describe("a batch where one post takes another's words", () => {
    beforeEach(() => {
      turnFindUniqueMock.mockResolvedValue(monthEventTurn());
    });
    const otherId = "0190e0c9-0000-7000-8000-0000000000b2";
    const wait = {
      problem:
        'Wait for another post of this batch: this text says nearly what the post "Fees" says now.',
      costUsd: 0,
      waitsForBatch: true as const,
    };
    const batch = () =>
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "update_social_posts",
        toolCallId: "swap",
        input: {
          projectId,
          posts: [
            { postId, revision: 2, text: "Fees" },
            { postId: otherId, revision: 1, text: "Staking" },
          ],
        },
      });

    // Codex round 4 (#8243): A saved B's words, then B's edit failed and kept
    // them. A now waits for B and is refused once B keeps its words.
    it("saves neither when the other post's edit fails", async () => {
      social.ownMessage
        .mockResolvedValueOnce(wait)
        .mockResolvedValueOnce({ problem: null, costUsd: 0 })
        .mockResolvedValueOnce({
          problem:
            'Rewrite the post: it says nearly what the post "Fees" says.',
          costUsd: 0,
        });
      social.update.mockRejectedValueOnce(
        new Error("Social post was modified, reload and retry"),
      );

      const result = await batch();

      expect(result).toEqual({
        saved: [],
        refused: [
          {
            postId: otherId,
            problem: "Social post was modified, reload and retry",
          },
          {
            postId,
            problem:
              'Rewrite the post: it says nearly what the post "Fees" says.',
          },
        ],
      });
      expect(social.update).toHaveBeenCalledTimes(1);
    });

    it("saves the waiting post after the other one got new words", async () => {
      social.ownMessage
        .mockResolvedValueOnce(wait)
        .mockResolvedValueOnce({ problem: null, costUsd: 0 })
        .mockResolvedValueOnce({ problem: null, costUsd: 0 });
      social.update
        .mockResolvedValueOnce({ ...post, id: otherId })
        .mockResolvedValueOnce(post);

      const result = await batch();

      expect(result).toEqual({
        saved: [
          { postId: otherId, revision: 2, status: "DRAFT" },
          { postId, revision: 2, status: "DRAFT" },
        ],
        refused: [],
      });
    });

    it("refuses two posts that wait on each other", async () => {
      social.ownMessage.mockResolvedValueOnce(wait).mockResolvedValueOnce(wait);

      const result = await batch();

      expect(result).toMatchObject({
        saved: [],
        refused: [
          {
            postId,
            problem: expect.stringContaining("Neither could be saved"),
          },
          {
            postId: otherId,
            problem: expect.stringContaining("Neither could be saved"),
          },
        ],
      });
      expect(social.update).not.toHaveBeenCalled();
    });
  });

  // Codex round 4 (#8243): the deadline was checked only before each edit.
  it("ends a batch at its deadline although an edit is still running", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const otherId = "0190e0c9-0000-7000-8000-0000000000b3";
      social.update.mockReturnValueOnce(new Promise(() => {}));
      const running = new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "update_social_posts",
        toolCallId: "slow",
        input: {
          projectId,
          posts: [
            { postId, revision: 2, text: "Slow" },
            { postId: otherId, revision: 1, text: "Next" },
          ],
        },
      });
      await vi.advanceTimersByTimeAsync(100_000);

      await expect(running).resolves.toEqual({
        saved: [],
        refused: [],
        stillSaving: postId,
        notTried: [otherId],
        next: expect.stringContaining("may still be saved"),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  // Codex round 11 (#8277): a 20-second access read made the batch answer at
  // 120 seconds, after the tool's 115-second timeout.
  it("counts a slow access read into the batch's deadline", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const owner = social.owner.getMockImplementation();
      social.owner.mockImplementationOnce(async (...args: unknown[]) => {
        await new Promise((resolve) => setTimeout(resolve, 20_000));
        return owner?.(...args);
      });
      social.update.mockReturnValueOnce(new Promise(() => {}));
      let answered = false;
      const running = new SokoBotRuntimeService()
        .executeTool({
          ...SCOPE,
          capability: "update_social_posts",
          toolCallId: "slow-access",
          input: { projectId, posts: [{ postId, revision: 2, text: "Slow" }] },
        })
        .finally(() => {
          answered = true;
        });

      await vi.advanceTimersByTimeAsync(100_000);

      expect(answered).toBe(true);
      await expect(running).resolves.toMatchObject({ stillSaving: postId });
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts a slow authority lookup into the batch's deadline", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      runtimeEventFindFirstMock.mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20_000));
        return null;
      });
      social.update.mockReturnValueOnce(new Promise(() => {}));
      let answered = false;
      const running = new SokoBotRuntimeService()
        .executeTool({
          ...SCOPE,
          capability: "update_social_posts",
          toolCallId: "slow-authority",
          input: { projectId, posts: [{ postId, revision: 2, text: "Slow" }] },
        })
        .finally(() => {
          answered = true;
        });

      await vi.advanceTimersByTimeAsync(100_000);

      expect(answered).toBe(true);
      await expect(running).resolves.toMatchObject({ stillSaving: postId });
    } finally {
      vi.useRealTimers();
    }
  });

  // Codex round 11 (#8277): two batches checked at once each passed against
  // the other's old words, and both saved "April release.".
  it("saves the same words once when two batches are checked at the same time", async () => {
    turnFindUniqueMock.mockResolvedValue(monthEventTurn());
    const otherId = "0190e0c9-0000-7000-8000-0000000000b4";
    const rows = new Map([
      [postId, { text: "Launch notes.", revision: 2 }],
      [otherId, { text: "Community update.", revision: 2 }],
    ]);
    social.stamp.mockImplementation(async ({ postId: own }) =>
      [...rows]
        .filter(([id]) => id !== own)
        .map(([id, row]) => `${id}:${row.revision}`)
        .join(),
    );
    let checks = 0;
    const bothChecking = Promise.withResolvers<void>();
    social.ownMessage.mockImplementation(async ({ postId: own, text }) => {
      if ((checks += 1) === 2) bothChecking.resolve();
      if (checks <= 2) await bothChecking.promise;
      const same = [...rows].find(
        ([id, row]) => id !== own && row.text === text,
      );
      return {
        problem: same
          ? `Rewrite the post: it says nearly what the post "${same[1].text}" says.`
          : null,
        costUsd: 0,
      };
    });
    social.update.mockImplementation(
      async (change: { postId: string; text: string }) => {
        const row = rows.get(change.postId)!;
        row.text = change.text;
        row.revision += 1;
        return { ...post, id: change.postId, revision: row.revision };
      },
    );
    // One transaction at a time, as Serializable makes the second see the first.
    const run = serializableTransactionMock.getMockImplementation()!;
    let tail = Promise.resolve();
    serializableTransactionMock.mockImplementation(
      (...args: Parameters<typeof run>) => {
        const next = tail.then(() => run(...args));
        tail = next.then(
          () => undefined,
          () => undefined,
        );
        return next;
      },
    );
    const batch = (id: string, key: string) =>
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "update_social_posts",
        toolCallId: key,
        input: {
          projectId,
          posts: [{ postId: id, revision: 2, text: "April release." }],
        },
      });

    try {
      const results = (await Promise.all([
        batch(postId, "first"),
        batch(otherId, "second"),
      ])) as { saved: unknown[]; refused: { problem: string }[] }[];

      expect(results.flatMap((result) => result.saved)).toHaveLength(1);
      expect(results.flatMap((result) => result.refused)).toEqual([
        expect.objectContaining({
          problem: expect.stringContaining('says nearly what the post "April'),
        }),
      ]);
      expect(
        [...rows.values()].filter((row) => row.text === "April release."),
      ).toHaveLength(1);
    } finally {
      serializableTransactionMock.mockImplementation(run);
      social.stamp.mockImplementation(async () => null);
      social.ownMessage.mockImplementation(async () => ({
        problem: null,
        costUsd: 0,
      }));
      social.update.mockReset();
    }
  });

  it("refuses a batch that names one post twice", async () => {
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "update_social_posts",
        toolCallId: "batch-twice",
        input: {
          projectId,
          posts: [
            { postId, revision: 2, text: "One" },
            { postId, revision: 2, text: "Two" },
          ],
        },
      }),
    ).rejects.toThrow("Each post can be in one update_social_posts call once.");
  });

  it("enforces full LinkedIn hook checks on full-month builds, skips LINKEDIN_HOOK_RULE on scoped mid-month production, and downgrades direct owner CHAT A/B edits to non-blocking warnings", async () => {
    social.variedMonth.mockReturnValue(true);
    const productionClientTurnId = `cmo:production:${SCOPE.sokoBotId}:1795249520088:1:0`;

    // (a) Full-month initial build (unscoped snapshot): enforces ownMessageProblem + full linkedInOpeningProblem without skipHookRule.
    turnFindUniqueMock.mockResolvedValue(
      monthEventTurn({
        clientTurnId: productionClientTurnId,
      }),
    );
    let snapshotData: Record<string, unknown> = {
      versionId: "strat-v1",
      approvedAtMs: 1_795_249_520_088,
      postRevisions: { [postId]: 2 },
    };
    runtimeEventFindFirstMock.mockImplementation(
      async (args: { where?: { type?: string } }) =>
        args?.where?.type === "cmo.production.snapshot"
          ? { data: snapshotData }
          : null,
    );
    social.linkedInOpening.mockResolvedValueOnce({
      problem:
        "Rewrite the post's first line: weak opening gives no concrete hook.",
      costUsd: 0,
    });
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "update_social_post",
        toolCallId: "full-month-hook",
        input: { projectId, postId, revision: 2, text: "Generic advice line." },
      }),
    ).rejects.toThrow("weak opening gives no concrete hook");
    expect(social.linkedInOpening).toHaveBeenLastCalledWith({
      postId,
      workspaceId: SCOPE.workspaceId,
      text: "Generic advice line.",
    });

    // (b) Scoped mid-month production (entryIds present): passes skipHookRule: true,
    // loads cmo.production.snapshot only once (reused from assertItemsInCmoProductionScope),
    // attributes opening.costUsd to EMBEDDING_MODEL, and still hard-refuses duplicate openings.
    const { EMBEDDING_MODEL } = await import("@/lib/embeddings");
    let snapshotLookupCount = 0;
    snapshotData = {
      versionId: "strat-v1",
      approvedAtMs: 1_795_249_520_088,
      postRevisions: { [postId]: 2 },
      entryIds: [postId],
    };
    runtimeEventFindFirstMock.mockImplementation(
      async (args: { where?: { type?: string } }) => {
        if (args?.where?.type === "cmo.production.snapshot") {
          snapshotLookupCount += 1;
          return { data: snapshotData };
        }
        return null;
      },
    );
    social.linkedInOpening.mockResolvedValueOnce({
      problem:
        'Rewrite the post\'s first line: it opens like another LinkedIn post of the month ("Launch walkthrough").',
      costUsd: 0.000_05,
    });
    const appendSpy = vi
      .spyOn(RuntimeEventLog.prototype, "append")
      .mockResolvedValue(undefined);
    try {
      await expect(
        new SokoBotRuntimeService().executeTool({
          ...SCOPE,
          capability: "update_social_post",
          toolCallId: "scoped-dup-opening",
          input: {
            projectId,
            postId,
            revision: 2,
            text: "Launch walkthrough.\n\nDetails follow.",
          },
        }),
      ).rejects.toThrow("opens like another LinkedIn post");
      expect(snapshotLookupCount).toBe(1);
      expect(social.linkedInOpening).toHaveBeenLastCalledWith({
        postId,
        workspaceId: SCOPE.workspaceId,
        text: "Launch walkthrough.\n\nDetails follow.",
        skipHookRule: true,
      });
      expect(appendSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "step.completed",
          data: {
            modelId: EMBEDDING_MODEL,
            usage: { costUsd: 0.000_05 },
          },
        }),
      );
    } finally {
      appendSpy.mockRestore();
    }

    // (c) Direct owner CHAT A/B hook edit (including shared CMO workspace member per ADR 0061):
    // succeeds with non-blocking warnings instead of hard-refusing, while still hard-refusing formatting errors.
    turnFindUniqueMock.mockResolvedValue(
      baseTurn({
        source: "CHAT",
        versionId: "cmo-v30",
        // A shared CMO bot: every member's chat acts as owner (ADR 0061).
        sokoBot: {
          archivedAt: null,
          adminPausedAt: null,
          status: "RUNNING",
          userId: null,
          projectId: "project-1",
          workspaceId: "workspace-1",
        },
        contextSnapshot: {
          id: "snapshot",
          packet: {
            memory: { version: 1 },
            trigger: { askedBy: { kind: "TEAMMATE" } },
          },
        },
      }),
    );
    social.updateProblems.mockImplementationOnce(
      async (args?: { onWarning?: (warning: string) => void }) => {
        args?.onWarning?.('Use another picture: "hero.png" is already used.');
        return [];
      },
    );
    social.ownMessage.mockResolvedValueOnce({
      problem:
        'Rewrite the post: it says nearly what the post "Variant A" says.',
      costUsd: 0,
    });
    social.linkedInOpening.mockResolvedValueOnce({
      problem: null,
      costUsd: 0,
    });
    social.update.mockResolvedValueOnce({ ...post, revision: 3 });

    const abResult = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "update_social_post",
      toolCallId: "chat-ab-variant-b",
      input: {
        projectId,
        postId,
        revision: 2,
        text: "Variant B opening.\n\nShared body for A/B hook test.",
        media: [media],
      },
    });
    expect(abResult).toMatchObject({
      id: postId,
      revision: 3,
      warnings: [
        'Use another picture: "hero.png" is already used.',
        'Rewrite the post: it says nearly what the post "Variant A" says.',
      ],
    });
    expect(social.linkedInOpening).toHaveBeenLastCalledWith({
      postId,
      workspaceId: SCOPE.workspaceId,
      text: "Variant B opening.\n\nShared body for A/B hook test.",
      skipHookRule: true,
    });
    expect(social.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ allowMonthMediaReuse: true }),
      expect.anything(),
    );

    // Paired A/B variants saved via update_social_posts on direct owner CHAT succeed
    // together without deadlocking and surface warnings on the saved entry.
    const variantBId = "0190e0c9-0000-7000-8000-0000000000b6";
    social.ownMessage
      .mockResolvedValueOnce({ problem: null, costUsd: 0 })
      .mockResolvedValueOnce({
        problem:
          'Rewrite the post: it says nearly what the post "Variant A opening." says.',
        costUsd: 0,
      });
    social.update
      .mockResolvedValueOnce({ ...post, id: postId, revision: 3 })
      .mockResolvedValueOnce({ ...post, id: variantBId, revision: 2 });
    const abBatchResult = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "update_social_posts",
      toolCallId: "chat-ab-batch",
      input: {
        projectId,
        posts: [
          {
            postId,
            revision: 2,
            text: "Variant A opening.\n\nShared body for A/B hook test.",
          },
          {
            postId: variantBId,
            revision: 1,
            text: "Variant B opening.\n\nShared body for A/B hook test.",
          },
        ],
      },
    });
    expect(abBatchResult).toEqual({
      saved: [
        { postId, revision: 3, status: "DRAFT" },
        {
          postId: variantBId,
          revision: 2,
          status: "DRAFT",
          warnings: [
            'Rewrite the post: it says nearly what the post "Variant A opening." says.',
          ],
        },
      ],
      refused: [],
    });

    // Deterministic formatting errors still block on direct owner CHAT edits.
    social.updateProblems.mockResolvedValueOnce([
      "Rewrite the post: it uses Markdown (bold).",
    ]);
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "update_social_post",
        toolCallId: "chat-ab-bad-format",
        input: {
          projectId,
          postId,
          revision: 3,
          text: "**Bold** Variant B.",
        },
      }),
    ).rejects.toThrow("uses Markdown");

    // (d) Nested background/child CHAT turn (chainDepth > 0) does NOT qualify as a
    // direct owner CHAT edit and still hard-blocks on semantic and media-reuse checks.
    turnFindUniqueMock.mockResolvedValue(
      baseTurn({
        source: "CHAT",
        versionId: "cmo-v30",
        chainDepth: 1,
      }),
    );
    social.updateProblems.mockResolvedValueOnce([
      'Use another picture: "hero.png" is already used.',
    ]);
    social.ownMessage.mockResolvedValueOnce({
      problem:
        'Rewrite the post: it says nearly what the post "Variant A" says.',
      costUsd: 0,
    });
    social.linkedInOpening.mockResolvedValueOnce({
      problem: null,
      costUsd: 0,
    });
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "update_social_post",
        toolCallId: "nested-chat-blocked",
        input: {
          projectId,
          postId,
          revision: 3,
          text: "Variant B copy from child turn.",
          media: [media],
        },
      }),
    ).rejects.toThrow(/Use another picture[\s\S]*says nearly what the post/);
    expect(social.updateProblems).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ allowMonthMediaReuse: true }),
    );
    expect(social.linkedInOpening).toHaveBeenLastCalledWith({
      postId,
      workspaceId: SCOPE.workspaceId,
      text: "Variant B copy from child turn.",
    });
  });

  it("reopens rejected child soko_bot_tool_call rows in place on recoverable update_social_posts retries so zero FAILED rows remain", async () => {
    turnFindUniqueMock.mockResolvedValue(monthEventTurn());
    const otherId = "0190e0c9-0000-7000-8000-0000000000b5";
    type ToolCallRow = {
      id: string;
      turnId: string;
      toolCallId: string;
      capability: string;
      inputHash: string;
      input: unknown;
      status: string;
      disposition: string | null;
      verification: string;
      committedAt: Date | null;
      operationKey: string | null;
      errorKind: string | null;
      errorDetail: string | null;
      result: unknown;
    };
    const store = new Map<string, ToolCallRow>();
    let seq = 0;

    const findRow = async (args: {
      where: {
        turnId_toolCallId?: { turnId: string; toolCallId: string };
        operationKey?: string;
      };
    }) => {
      if (args.where.turnId_toolCallId) {
        return (
          store.get(
            `${args.where.turnId_toolCallId.turnId}:${args.where.turnId_toolCallId.toolCallId}`,
          ) ?? null
        );
      }
      if (args.where.operationKey) {
        return (
          [...store.values()].find(
            (row) => row.operationKey === args.where.operationKey,
          ) ?? null
        );
      }
      return null;
    };
    const createRow = async (args: { data: Record<string, unknown> }) => {
      const row: ToolCallRow = {
        id: `tc-${(seq += 1)}`,
        turnId: String(args.data.turnId),
        toolCallId: String(args.data.toolCallId),
        capability: String(args.data.capability),
        inputHash: String(args.data.inputHash),
        input: args.data.input ?? null,
        status: "PENDING",
        disposition: null,
        verification: "NONE",
        committedAt: null,
        operationKey:
          typeof args.data.operationKey === "string"
            ? args.data.operationKey
            : null,
        errorKind: null,
        errorDetail: null,
        result: null,
      };
      store.set(`${row.turnId}:${row.toolCallId}`, row);
      return row;
    };
    const updateRow = async (args: {
      where: { turnId_toolCallId: { turnId: string; toolCallId: string } };
      data: Record<string, unknown>;
    }) => {
      const key = `${args.where.turnId_toolCallId.turnId}:${args.where.turnId_toolCallId.toolCallId}`;
      const row = store.get(key);
      if (!row) throw new Error(`Missing row ${key}`);
      Object.assign(row, args.data);
      return row;
    };
    const updateManyRows = async (args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => {
      let count = 0;
      for (const row of store.values()) {
        if (args.where.id && row.id !== args.where.id) continue;
        if (args.where.turnId && row.turnId !== args.where.turnId) continue;
        if (args.where.toolCallId && row.toolCallId !== args.where.toolCallId)
          continue;
        if (
          typeof args.where.status === "string" &&
          row.status !== args.where.status
        )
          continue;
        if (
          args.where.disposition !== undefined &&
          row.disposition !== args.where.disposition
        )
          continue;
        if (
          args.where.verification !== undefined &&
          row.verification !== args.where.verification
        )
          continue;
        if (args.where.committedAt === null && row.committedAt !== null)
          continue;
        Object.assign(row, args.data);
        count += 1;
      }
      return { count };
    };

    toolCallFindUniqueMock.mockImplementation(findRow);
    transactionToolCallFindUniqueMock.mockImplementation(findRow);
    transactionToolCallCreateMock.mockImplementation(createRow);
    transactionToolCallUpdateMock.mockImplementation(updateRow);
    toolCallUpdateManyMock.mockImplementation(updateManyRows);

    // Scenario 1: WaitsForBatchPostError on post 1 in round 1 -> succeeds on round 2.
    social.ownMessage
      .mockResolvedValueOnce({
        problem:
          'Wait for another post of this batch: this text says nearly what the post "Fees" says now.',
        costUsd: 0,
        waitsForBatch: true as const,
      })
      .mockResolvedValueOnce({ problem: null, costUsd: 0 })
      .mockResolvedValueOnce({ problem: null, costUsd: 0 });
    social.update
      .mockResolvedValueOnce({ ...post, id: otherId, revision: 2 })
      .mockResolvedValueOnce({ ...post, id: postId, revision: 3 });

    const waitBatchResult = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "update_social_posts",
      toolCallId: "batch-wait-retry",
      input: {
        projectId,
        posts: [
          { postId, revision: 2, text: "Fees" },
          { postId: otherId, revision: 1, text: "Staking" },
        ],
      },
    });
    expect(waitBatchResult).toEqual({
      saved: [
        { postId: otherId, revision: 2, status: "DRAFT" },
        { postId, revision: 3, status: "DRAFT" },
      ],
      refused: [],
    });
    expect(
      [...store.values()].filter((row) => row.status === "FAILED"),
    ).toEqual([]);
    expect(store.get(`${SCOPE.turnId}:batch-wait-retry:1`)?.status).toBe(
      "COMPLETED",
    );
    expect(store.has(`${SCOPE.turnId}:batch-wait-retry:3`)).toBe(false);

    // Scenario 2: MonthPostsChangedError on round 1 -> succeeds on round 2 with zero FAILED rows.
    store.clear();
    social.stamp
      .mockResolvedValueOnce("other:1")
      .mockResolvedValueOnce("other:2")
      .mockResolvedValueOnce("other:2")
      .mockResolvedValueOnce("other:2");
    social.ownMessage.mockResolvedValue({ problem: null, costUsd: 0 });
    social.update.mockResolvedValueOnce({ ...post, id: postId, revision: 3 });

    const changedBatchResult = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "update_social_posts",
      toolCallId: "batch-changed-retry",
      input: {
        projectId,
        posts: [{ postId, revision: 2, text: "Updated post copy" }],
      },
    });
    expect(changedBatchResult).toEqual({
      saved: [{ postId, revision: 3, status: "DRAFT" }],
      refused: [],
    });
    expect(
      [...store.values()].filter((row) => row.status === "FAILED"),
    ).toEqual([]);
    expect(store.get(`${SCOPE.turnId}:batch-changed-retry:1`)?.status).toBe(
      "COMPLETED",
    );

    // Scenario 3: Genuine unrecovered refusal still records its single FAILED row.
    store.clear();
    social.stamp.mockResolvedValue(null);
    social.ownMessage.mockResolvedValueOnce({
      problem: 'Rewrite the post: it says nearly what the post "Fees" says.',
      costUsd: 0,
    });
    const refusedBatchResult = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "update_social_posts",
      toolCallId: "batch-genuine-fail",
      input: {
        projectId,
        posts: [{ postId, revision: 2, text: "Duplicate copy" }],
      },
    });
    expect(refusedBatchResult).toMatchObject({
      saved: [],
      refused: [{ postId }],
    });
    expect(
      [...store.values()].filter((row) => row.status === "FAILED"),
    ).toHaveLength(1);
  });

  it("reads the Project's posting instructions in the turn's workspace", async () => {
    social.postingInstructions.mockResolvedValue({
      postingInstructionsMd: "Tone: warm\n\n## X\nOne hashtag",
    });

    const result = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "get_posting_instructions",
      toolCallId: "instructions",
      input: { projectId },
    });

    expect(social.postingInstructions).toHaveBeenCalledWith({
      where: { id: projectId, workspaceId: SCOPE.workspaceId },
      select: { postingInstructionsMd: true },
    });
    expect(result).toEqual({
      postingInstructionsMd: "Tone: warm\n\n## X\nOne hashtag",
    });
    expect(social.owner).toHaveBeenCalled();
  });

  it("refuses posting instructions for a Project outside the workspace", async () => {
    social.postingInstructions.mockResolvedValue(null);

    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "get_posting_instructions",
        toolCallId: "instructions-missing",
        input: { projectId },
      }),
    ).rejects.toThrow("That Project is not one your owner can open.");
  });

  it("states each account's text limit from its current X tier", async () => {
    const account = {
      externalHandle: "launch",
      displayName: null,
      avatarUrl: null,
      status: "active",
      connectedAt: "2026-09-28T12:00:00Z",
      disconnectedAt: null,
      personalProfile: false,
    };
    const premiumId = "01960001-0001-7001-8001-000000000021";
    const basicId = "01960001-0001-7001-8001-000000000022";
    const linkedinId = "01960001-0001-7001-8001-000000000023";
    social.listAccounts.mockResolvedValue([
      // Upgraded since it was connected: the fresh tier wins.
      { ...account, id: premiumId, provider: "x", subscriptionType: "None" },
      // Not looked up (lookup cap or failure): the stored tier stays.
      { ...account, id: basicId, provider: "x", subscriptionType: null },
      {
        ...account,
        id: linkedinId,
        provider: "linkedin",
        subscriptionType: null,
      },
    ]);
    social.xTiers.mockResolvedValue(new Map([[premiumId, "Premium"]]));

    const result = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "list_project_social_accounts",
      toolCallId: "limits",
      input: { projectId },
    });

    expect(social.xTiers).toHaveBeenCalledWith(projectId);
    expect(result).toMatchObject({
      accounts: [
        {
          id: premiumId,
          subscriptionType: "Premium",
          xPremium: true,
          textLimit: 25_000,
          firstCommentLimit: 25_000,
        },
        {
          id: basicId,
          subscriptionType: null,
          xPremium: false,
          textLimit: 280,
          firstCommentLimit: 280,
        },
        {
          id: linkedinId,
          xPremium: false,
          textLimit: 3000,
          firstCommentLimit: 1250,
        },
      ],
    });
  });

  it("passes X thread parts, a quote, and a first comment to the web's service paths", async () => {
    const threadParts = [{ text: "Second" }, { text: "", media: [media] }];
    await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "create_social_post",
      toolCallId: "thread",
      input: {
        projectId,
        socialConnectionId: accountId,
        text: "x".repeat(300),
        firstComment: "#launch",
        threadParts,
        quotedPostId: quotedId,
      },
    });
    expect(social.create).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "x".repeat(300),
        firstComment: "#launch",
        threadParts: [
          { text: "Second", media: undefined },
          { text: "", media: [media] },
        ],
        quotedPostId: quotedId,
        sokoBotId: SCOPE.sokoBotId,
      }),
      tx,
    );

    await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "update_social_post",
      toolCallId: "unthread",
      input: {
        projectId,
        postId,
        revision: 2,
        threadParts: [],
        quotedPostId: null,
      },
    });
    expect(social.update).toHaveBeenCalledWith(
      expect.objectContaining({
        postId,
        revision: 2,
        threadParts: [],
        quotedPostId: null,
        media: undefined,
      }),
      tx,
    );
  });

  it("resolves the post's and every thread part's Drive files in one lookup", async () => {
    const service = new SokoBotRuntimeService();
    const resolve = vi.fn(async (_authorized: unknown, items: unknown[]) =>
      items.map((item) => ({
        ...media,
        name: (item as { fileId: string }).fileId,
      })),
    );
    Object.assign(service, { resolveSocialMedia: resolve });
    const result = await service["resolveSocialPostMedia"]({} as never, {
      media: [{ fileId: "a" }],
      threadParts: [
        { text: "Two" },
        { text: "Three", media: [{ fileId: "b" }, { fileId: "c" }] },
      ],
    });
    expect(resolve).toHaveBeenCalledOnce();
    expect(result).toEqual({
      media: [expect.objectContaining({ name: "a" })],
      threadParts: [
        { text: "Two", media: undefined },
        {
          text: "Three",
          media: [
            expect.objectContaining({ name: "b" }),
            expect.objectContaining({ name: "c" }),
          ],
        },
      ],
    });
  });

  it("returns Core's account limit when a 300-character X post is over it", async () => {
    social.create.mockRejectedValue(
      badRequest("Text must be at most 280 characters for X"),
    );
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "create_social_post",
        toolCallId: "too-long",
        input: {
          projectId,
          socialConnectionId: accountId,
          text: "x".repeat(300),
        },
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: "Text must be at most 280 characters for X",
    });
    expect(transactionToolCallUpdateMock).not.toHaveBeenCalled();
  });

  it("rejects unknown thread keys before reaching Core's service", async () => {
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "create_social_post",
        toolCallId: "unknown-key",
        input: { projectId, text: "Launch", thread: [{ text: "Two" }] },
      }),
    ).rejects.toThrow();
    expect(social.create).not.toHaveBeenCalled();
  });

  it("forwards quote candidate filters to the listing", async () => {
    await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "list_social_posts",
      toolCallId: "candidates",
      input: {
        projectId,
        quoteCandidates: true,
        excludePostId: postId,
        search: "launch",
      },
    });
    expect(social.list).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId,
        workspaceId: SCOPE.workspaceId,
        quoteCandidates: true,
        excludePostId: postId,
        search: "launch",
      }),
    );
  });

  it("forwards status filters, cursor, and page size without changing workspace", async () => {
    await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "list_social_posts",
      toolCallId: "list",
      input: {
        projectId,
        statuses: ["SCHEDULED", "FAILED"],
        cursor: postId,
        limit: 5,
      },
    });
    expect(social.list).toHaveBeenCalledWith({
      projectId,
      workspaceId: SCOPE.workspaceId,
      statuses: ["SCHEDULED", "FAILED"],
      cursor: postId,
      limit: 5,
    });
  });

  it("tells Cuso a TikTok draft goes out only when the owner presses Post to TikTok", async () => {
    const tikTok = { ...post, provider: "tiktok", status: "NEEDS_APPROVAL" };
    const xDraft = { ...post, status: "NEEDS_APPROVAL" };
    social.list.mockResolvedValue({
      posts: [tikTok, xDraft],
      pagination: { hasMore: false },
    });
    social.get.mockResolvedValue(tikTok);
    const read = (capability: "list_social_posts" | "get_social_post") =>
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability,
        toolCallId: capability,
        input: {
          projectId,
          ...(capability === "get_social_post" && { postId }),
        },
      }) as Promise<Record<string, unknown>>;

    turnFindUniqueMock.mockResolvedValue(baseTurn({ versionId: "cmo-v30" }));
    const listed = (await read("list_social_posts")).posts as Record<
      string,
      unknown
    >[];
    expect(listed[0]?.howItGoesOut).toBe(TIKTOK_OWNER_POSTS);
    expect(listed[1]).not.toHaveProperty("howItGoesOut");
    expect((await read("get_social_post")).howItGoesOut).toBe(
      TIKTOK_OWNER_POSTS,
    );

    turnFindUniqueMock.mockResolvedValue(baseTurn());
    expect(await read("get_social_post")).not.toHaveProperty("howItGoesOut");
  });

  it("scopes statistics filters and converts publication dates", async () => {
    await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "list_social_post_statistics",
      toolCallId: "statistics",
      input: {
        projectId,
        provider: "x",
        publishedFrom: "2026-10-01T12:00:00Z",
        publishedUntil: "2026-10-08T12:00:00Z",
        cursor: postId,
        limit: 5,
      },
    });
    expect(social.listStatistics).toHaveBeenCalledWith({
      projectId,
      workspaceId: SCOPE.workspaceId,
      provider: "x",
      publishedFrom: new Date("2026-10-01T12:00:00Z"),
      publishedUntil: new Date("2026-10-08T12:00:00Z"),
      cursor: postId,
      limit: 5,
    });
  });

  it("refreshes metrics with the authorized owner and workspace", async () => {
    await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "refresh_social_post_statistics",
      toolCallId: "refresh-statistics",
      input: { projectId, postId },
    });
    expect(social.refreshStatistics).toHaveBeenCalledWith({
      projectId,
      postId,
      workspaceId: SCOPE.workspaceId,
      userId: SCOPE.userId,
    });
    expect(social.publish).not.toHaveBeenCalled();
    expect(social.update).not.toHaveBeenCalled();
  });

  it("reads account-wide statistics with authorized filters and publication dates", async () => {
    await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "list_social_account_statistics",
      toolCallId: "account-performance",
      input: {
        projectId,
        connectionId: accountId,
        publishedFrom: "2026-10-01T00:00:00Z",
        limit: 5,
      },
    });
    expect(social.listAccountStatistics).toHaveBeenCalledWith({
      projectId,
      connectionId: accountId,
      workspaceId: SCOPE.workspaceId,
      publishedFrom: new Date("2026-10-01T00:00:00Z"),
      publishedUntil: undefined,
      limit: 5,
    });
  });

  it("continues history with the authorized account and no caller-supplied cursor", async () => {
    await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "refresh_social_account_statistics",
      toolCallId: "account-history-page",
      input: { projectId, connectionId: accountId, continueHistory: true },
    });
    expect(social.refreshAccountStatistics).toHaveBeenCalledWith({
      projectId,
      connectionId: accountId,
      continueHistory: true,
      workspaceId: SCOPE.workspaceId,
      userId: SCOPE.userId,
    });
    expect(social.publish).not.toHaveBeenCalled();
    expect(social.update).not.toHaveBeenCalled();
  });

  it("replays history synchronization from cache without importing another page", async () => {
    const input = { projectId, connectionId: accountId, continueHistory: true };
    toolCallFindUniqueMock.mockResolvedValue({
      inputHash: createHash("sha256")
        .update(canonicalJson(input))
        .digest("hex"),
      capability: "refresh_social_account_statistics",
      status: "COMPLETED",
      result: {},
    });
    expect(
      await new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "refresh_social_account_statistics",
        toolCallId: "account-history-replay",
        input,
      }),
    ).toEqual({
      account: { id: accountId, statistics: null, postCount: 0 },
      importedPostCount: 0,
    });
    expect(social.refreshAccountStatistics).not.toHaveBeenCalled();
    expect(social.listAccountStatistics).toHaveBeenCalledWith({
      projectId,
      connectionId: accountId,
      workspaceId: SCOPE.workspaceId,
      limit: 1,
    });
  });

  it.each([
    "list_social_account_statistics",
    "refresh_social_account_statistics",
  ] as const)("rejects %s after access revocation", async (capability) => {
    social.seat.mockRejectedValue(new Error("Access revoked"));
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability,
        toolCallId: "account-performance-denied",
        input: {
          projectId,
          ...(capability === "refresh_social_account_statistics"
            ? { connectionId: accountId }
            : {}),
        },
      }),
    ).rejects.toThrow("Access revoked");
    expect(social.listAccountStatistics).not.toHaveBeenCalled();
    expect(social.refreshAccountStatistics).not.toHaveBeenCalled();
  });

  it.each([
    "list_social_post_statistics",
    "refresh_social_post_statistics",
  ] as const)("rejects %s after seat revocation", async (capability) => {
    social.seat.mockRejectedValue(new Error("Access revoked"));
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability,
        toolCallId: "statistics-denied",
        input: {
          projectId,
          ...(capability === "refresh_social_post_statistics"
            ? { postId }
            : {}),
        },
      }),
    ).rejects.toThrow("Access revoked");
    expect(social.listStatistics).not.toHaveBeenCalled();
    expect(social.refreshStatistics).not.toHaveBeenCalled();
  });

  it("replays a metrics refresh from the current cache without contacting the provider again", async () => {
    const input = { projectId, postId };
    toolCallFindUniqueMock.mockResolvedValue({
      inputHash: createHash("sha256")
        .update(canonicalJson(input))
        .digest("hex"),
      capability: "refresh_social_post_statistics",
      status: "COMPLETED",
      result: post,
    });
    expect(
      await new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "refresh_social_post_statistics",
        toolCallId: "refreshed",
        input,
      }),
    ).toEqual(post);
    expect(social.refreshStatistics).not.toHaveBeenCalled();
    expect(social.get).toHaveBeenCalledWith({
      projectId,
      postId,
      workspaceId: SCOPE.workspaceId,
    });
  });

  describe("ads reads", () => {
    const adAccountId = "01960001-0001-7001-8001-000000000031";
    const metaAccountId = "01960001-0001-7001-8001-000000000032";
    const adAccount = {
      id: adAccountId,
      connectionId: "01960001-0001-7001-8001-000000000033",
      provider: "google_ads",
      externalAccountId: "1234567890",
      name: "Sokosumi Ads",
      currency: "EUR",
      timeZone: "Europe/Berlin",
      loginCustomerId: null,
      createdAt: new Date("2026-09-28T12:00:00Z"),
    };
    const campaign = {
      id: "23850000000000000",
      name: "Brand",
      status: "ACTIVE",
      objective: "SEARCH",
      dailyBudget: 25,
      spend: 10,
      impressions: 1000,
      clicks: 50,
      ctr: 0.05,
      cpc: 0.2,
      conversions: 3,
    };

    beforeEach(() => {
      for (const mock of Object.values(ads)) mock.mockReset();
      ads.accounts.mockResolvedValue([
        adAccount,
        { ...adAccount, id: metaAccountId, provider: "meta_ads" },
      ]);
      ads.campaigns.mockResolvedValue({
        campaigns: [campaign],
        range: "LAST_30_DAYS",
        currency: "EUR",
      });
      ads.languages.mockResolvedValue({
        languages: [{ id: "1000", code: "en", name: "English" }],
      });
      ads.locations.mockResolvedValue({
        locations: [
          {
            id: "1003854",
            name: "Berlin",
            canonicalName: "Berlin,Germany",
            targetType: "City",
            countryCode: "DE",
          },
        ],
      });
    });

    it("lists the Project's ad accounts without connection internals", async () => {
      const result = await new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "list_ad_accounts",
        toolCallId: "ad-accounts",
        input: { projectId },
      });
      expect(ads.accounts).toHaveBeenCalledWith({
        projectId,
        workspaceId: SCOPE.workspaceId,
      });
      expect(result).toEqual({
        accounts: [
          {
            id: adAccountId,
            provider: "google_ads",
            externalAccountId: "1234567890",
            name: "Sokosumi Ads",
            currency: "EUR",
          },
          expect.objectContaining({ id: metaAccountId, provider: "meta_ads" }),
        ],
      });
    });

    it("says a person connects the first ad account when there are none", async () => {
      ads.accounts.mockResolvedValue([]);
      const result = await new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "list_ad_accounts",
        toolCallId: "no-ad-accounts",
        input: { projectId },
      });
      expect(result).toEqual({
        accounts: [],
        note: expect.stringContaining("Ads page"),
      });
    });

    it("lists campaigns over the default range and links Google ones only", async () => {
      const result = await new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "list_ad_campaigns",
        toolCallId: "ad-campaigns",
        input: { projectId, accountId: adAccountId },
      });
      expect(ads.campaigns).toHaveBeenCalledWith({
        projectId,
        accountId: adAccountId,
        range: "LAST_30_DAYS",
        workspaceId: SCOPE.workspaceId,
      });
      expect(result).toEqual({
        campaigns: [
          {
            ...campaign,
            link: `/ads/campaigns/23850000000000000?projectId=${projectId}&accountId=${adAccountId}`,
          },
        ],
        range: "LAST_30_DAYS",
        currency: "EUR",
      });

      const meta = (await new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "list_ad_campaigns",
        toolCallId: "meta-campaigns",
        input: { projectId, accountId: metaAccountId, range: "LAST_7_DAYS" },
      })) as { campaigns: object[] };
      expect(ads.campaigns).toHaveBeenLastCalledWith(
        expect.objectContaining({ range: "LAST_7_DAYS" }),
      );
      expect(meta.campaigns[0]).not.toHaveProperty("link");
    });

    it("finds languages, and locations only when asked for a place", async () => {
      const input = { projectId, accountId: adAccountId };
      const withoutPlace = await new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "find_ad_targeting",
        toolCallId: "targeting-languages",
        input,
      });
      expect(withoutPlace).toEqual({
        languages: [{ id: "1000", code: "en", name: "English" }],
      });
      expect(ads.locations).not.toHaveBeenCalled();

      const withPlace = await new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "find_ad_targeting",
        toolCallId: "targeting-locations",
        input: { ...input, locationQuery: "Berlin" },
      });
      expect(ads.locations).toHaveBeenCalledWith({
        ...input,
        q: "Berlin",
        workspaceId: SCOPE.workspaceId,
      });
      expect(withPlace).toMatchObject({
        languages: [expect.objectContaining({ id: "1000" })],
        locations: [expect.objectContaining({ id: "1003854" })],
      });
    });

    it.each(["TEAMMATE", "ASSISTANT"])(
      "refuses ad reads on a turn %s asked",
      async (kind) => {
        const turn = await turnFindUniqueMock();
        turnFindUniqueMock.mockResolvedValue({
          ...turn,
          contextSnapshot: {
            packet: { memory: { version: 1 }, trigger: { askedBy: { kind } } },
          },
        });
        await expect(
          new SokoBotRuntimeService().executeTool({
            ...SCOPE,
            capability: "list_ad_accounts",
            toolCallId: "ads-wrong-audience",
            input: { projectId },
          }),
        ).rejects.toThrow(
          /Project ads tools are only available for the owner|not granted for this turn/,
        );
        expect(ads.accounts).not.toHaveBeenCalled();
      },
    );

    it.each(["SCHEDULE", "EVENT", "INGEST", "ADMIN_RETRY"] as const)(
      "refuses ad tools on a %s turn",
      async (source) => {
        const turn = await turnFindUniqueMock();
        scheduleRunOriginMock.mockResolvedValue({
          schedule: { systemKey: "standup" },
        });
        turnFindUniqueMock.mockResolvedValue({
          ...turn,
          source,
          clientTurnId:
            source === "ADMIN_RETRY"
              ? "admin-schedule-retry:01960001-0001-7001-8001-000000000045:operation"
              : turn.clientTurnId,
        });
        await expect(
          new SokoBotRuntimeService().executeTool({
            ...SCOPE,
            capability: "list_ad_accounts",
            toolCallId: "ads-not-chat",
            input: { projectId },
          }),
        ).rejects.toThrow("only available when a person asks in chat");
        expect(ads.accounts).not.toHaveBeenCalled();
      },
    );

    it("hands the model a service 404 as a readable refusal", async () => {
      const { HTTPException } = await import("hono/http-exception");
      ads.languages.mockRejectedValue(
        new HTTPException(404, {
          message: "Targeting is only available for Google Ads accounts",
        }),
      );
      const refusal = new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "find_ad_targeting",
        toolCallId: "ads-404",
        input: { projectId, accountId: metaAccountId },
      });
      await expect(refusal).rejects.toBeInstanceOf(
        SokoBotRuntimeValidationError,
      );
      await expect(refusal).rejects.toThrow(
        "Targeting is only available for Google Ads accounts",
      );
    });

    describe("get_market_keywords", () => {
      const profile = {
        keywords: ["running shoes", "trail shoes"],
        countryCode: "DE",
        locationId: "2276",
        languageCode: "de",
        updatedAt: new Date("2026-10-01T12:00:00Z"),
      };
      const fetchedAt = new Date("2026-10-27T08:00:00Z");
      const keyword = {
        keyword: "laufschuhe",
        searchVolume: 12100,
        trend: [{ year: 2026, month: 9, searchVolume: 11000 }],
        competition: "HIGH",
        competitionIndex: 87,
        cpc: 1.2,
        lowTopOfPageBid: 0.5,
        highTopOfPageBid: 2.1,
      };

      beforeEach(() => {
        ads.marketProfile.mockResolvedValue(profile);
        ads.marketKeywords.mockResolvedValue({
          keywords: [keyword],
          fetchedAt,
        });
      });

      it("returns the Market keywords compactly, without the trend", async () => {
        const result = await new SokoBotRuntimeService().executeTool({
          ...SCOPE,
          capability: "get_market_keywords",
          toolCallId: "market-keywords",
          input: { projectId },
        });
        const scope = { projectId, workspaceId: SCOPE.workspaceId };
        expect(ads.marketProfile).toHaveBeenCalledWith(scope);
        expect(ads.marketKeywords).toHaveBeenCalledWith(scope);
        expect(result).toEqual({
          market: {
            countryCode: "DE",
            languageCode: "de",
            locationId: "2276",
            seedKeywords: ["running shoes", "trail shoes"],
          },
          keywords: [
            {
              keyword: "laufschuhe",
              searchVolume: 12100,
              competition: "HIGH",
              cpc: 1.2,
              lowTopOfPageBid: 0.5,
              highTopOfPageBid: 2.1,
            },
          ],
          currency: "USD",
          fetchedAt: "2026-10-27T08:00:00.000Z",
        });
      });

      it("says a person sets the Market when the Project has no profile", async () => {
        ads.marketProfile.mockResolvedValue(null);
        const result = await new SokoBotRuntimeService().executeTool({
          ...SCOPE,
          capability: "get_market_keywords",
          toolCallId: "market-keywords-none",
          input: { projectId },
        });
        expect(result).toEqual({
          keywords: [],
          note: expect.stringContaining("Market tab"),
        });
        expect(ads.marketKeywords).not.toHaveBeenCalled();
      });

      it.each(["TEAMMATE", "ASSISTANT"])(
        "refuses Market keywords on a turn %s asked",
        async (kind) => {
          const turn = await turnFindUniqueMock();
          turnFindUniqueMock.mockResolvedValue({
            ...turn,
            contextSnapshot: {
              packet: {
                memory: { version: 1 },
                trigger: { askedBy: { kind } },
              },
            },
          });
          await expect(
            new SokoBotRuntimeService().executeTool({
              ...SCOPE,
              capability: "get_market_keywords",
              toolCallId: "market-wrong-audience",
              input: { projectId },
            }),
          ).rejects.toThrow(
            /only available for the owner|not granted for this turn/,
          );
          expect(ads.marketProfile).not.toHaveBeenCalled();
        },
      );

      it("hands the model a refreshing 409 as a readable refusal", async () => {
        const { HTTPException } = await import("hono/http-exception");
        ads.marketKeywords.mockRejectedValue(
          new HTTPException(409, {
            message: "Market keywords are refreshing. Please retry.",
          }),
        );
        const refusal = new SokoBotRuntimeService().executeTool({
          ...SCOPE,
          capability: "get_market_keywords",
          toolCallId: "market-409",
          input: { projectId },
        });
        await expect(refusal).rejects.toBeInstanceOf(
          SokoBotRuntimeValidationError,
        );
        await expect(refusal).rejects.toThrow(
          "Market keywords are refreshing. Please retry.",
        );
      });
    });

    it("says the provider could not complete when Composio fails", async () => {
      const { ComposioApiError } = await import("@/clients/composio.client");
      ads.campaigns.mockRejectedValue(new ComposioApiError(500, "boom"));
      await expect(
        new SokoBotRuntimeService().executeTool({
          ...SCOPE,
          capability: "list_ad_campaigns",
          toolCallId: "ads-composio",
          input: { projectId, accountId: adAccountId },
        }),
      ).rejects.toThrow("The ads provider could not complete the request.");
    });

    it("treats a 5xx HTTPException as unknown, not a retryable refusal", async () => {
      const { HTTPException } = await import("hono/http-exception");
      ads.campaigns.mockRejectedValue(
        new HTTPException(502, { message: "Google Ads timed out" }),
      );
      const failed = new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "list_ad_campaigns",
        toolCallId: "ads-5xx",
        input: { projectId, accountId: adAccountId },
      });
      await expect(failed).rejects.toBeInstanceOf(
        SokoBotRuntimeValidationError,
      );
      await expect(failed).rejects.not.toBeInstanceOf(
        SokoBotRefusedUnsentError,
      );
      await expect(failed).rejects.toThrow(
        "The ads provider could not complete the request.",
      );
    });
  });

  it("refuses personal GitHub tools in a room with a teammate even when the owner asks", async () => {
    turnFindUniqueMock.mockResolvedValue(
      baseTurn({
        destinationRoomId: "room",
        sokoBot: { ...baseTurn().sokoBot, userId: SCOPE.userId },
      }),
    );
    chatRoomById.mockResolvedValue({
      kind: "direct",
      userMembers: [{ userId: SCOPE.userId }, { userId: "teammate" }],
      coworkerMembers: [],
      sokoBotMembers: [{ sokoBotId: SCOPE.sokoBotId }],
    });
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "run_integration_tool",
        toolCallId: "github-in-room",
        input: { provider: "github", tool: "GITHUB_GET_A_REPOSITORY_README" },
      }),
    ).rejects.toThrow(/owner's private chat/);
    expect(chatRoomById).toHaveBeenCalled();
  });

  it("records a denied GitHub write as unsent so it cannot leave an unknown outcome", async () => {
    turnFindUniqueMock.mockResolvedValue(
      baseTurn({ sokoBot: { ...baseTurn().sokoBot, userId: SCOPE.userId } }),
    );
    const accounts = vi
      .spyOn(integrations, "activeIntegrationsForBot")
      .mockResolvedValue([
        {
          id: "integration",
          sokoBotId: SCOPE.sokoBotId,
          composioAccountId: "legacy",
          connectorUserId: null,
          cursor: null,
          provider: integrations.resolveProvider("github"),
        },
      ]);
    const client = await import("@/clients/composio.client");
    const unavailable = vi.spyOn(client, "getComposio").mockResolvedValue(null);
    onTestFinished(() => {
      accounts.mockRestore();
      unavailable.mockRestore();
    });
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "list_integration_tools",
        toolCallId: "github-list",
        input: { provider: "github" },
      }),
    ).rejects.toBeInstanceOf(SokoBotRefusedUnsentError);
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "run_integration_tool",
        toolCallId: "github-run",
        input: { provider: "github", tool: "GITHUB_CREATE_AN_ISSUE" },
      }),
    ).rejects.toBeInstanceOf(SokoBotRefusedUnsentError);
    expect(unavailable).toHaveBeenCalled();
    expect(toolCallUpdateManyMock.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: "FAILED",
      disposition: "REJECTED",
      operationKey: null,
    });
  });

  describe("integration tools on ad toolkits", () => {
    const lastReceipt = () =>
      toolCallUpdateManyMock.mock.calls.at(-1)?.[0].data;
    const refusal = /Google Ads is used through the Project's ad account/;

    it("refuses run_integration_tool as unsent: REJECTED, not UNKNOWN", async () => {
      const refused = new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "run_integration_tool",
        toolCallId: "ad-run",
        input: { provider: "googleads", tool: "GOOGLEADS_SEARCH" },
      });
      await expect(refused).rejects.toBeInstanceOf(SokoBotRefusedUnsentError);
      await expect(refused).rejects.toThrow(refusal);
      expect(lastReceipt()).toMatchObject({
        status: "FAILED",
        disposition: "REJECTED",
      });
    });

    it("refuses list_integration_tools with the same pointer", async () => {
      await expect(
        new SokoBotRuntimeService().executeTool({
          ...SCOPE,
          capability: "list_integration_tools",
          toolCallId: "ad-list",
          input: { provider: "GoogleAds" },
        }),
      ).rejects.toThrow(refusal);
    });
  });

  describe("ad tools in a Project bot", () => {
    const accountId = "01960001-0001-7001-8001-000000000031";
    const otherProjectId = "01960001-0001-7001-8001-000000000099";
    const projectBot = (botProjectId: string) => ({
      askedByKind: "OWNER",
      reader: {
        userId: SCOPE.userId,
        audience: "TEAMMATE",
        sharedScope: {
          sokoBotId: SCOPE.sokoBotId,
          workspaceId: SCOPE.workspaceId,
          projectId: botProjectId,
        },
      },
      turn: {
        id: SCOPE.turnId,
        actingUserId: SCOPE.userId,
        requestedByUserId: SCOPE.userId,
        workspaceId: SCOPE.workspaceId,
        source: "CHAT",
        chainDepth: 0,
      },
    });
    const run = (capability: string, input: object, botProjectId: string) =>
      new SokoBotRuntimeService()["executeAdsTool"](
        {
          ...SCOPE,
          capability,
          toolCallId: `scope-${capability}`,
          input,
        } as never,
        projectBot(botProjectId) as never,
      );
    const search = {
      type: "SEARCH" as const,
      locationIds: ["1003854"],
      languageIds: ["1001"],
      finalUrl: "https://example.com/spring",
      keywords: [{ text: "running shoes", matchType: "PHRASE" as const }],
      headlines: ["Run faster", "Light shoes", "Free returns"],
      descriptions: ["Shoes that carry you.", "Order today, run tomorrow."],
    };

    beforeEach(() => {
      for (const mock of Object.values(ads)) mock.mockReset();
      ads.accounts.mockResolvedValue([]);
    });

    it.each([
      ["list_ad_accounts", { projectId }],
      ["list_ad_campaigns", { projectId, accountId }],
      ["find_ad_targeting", { projectId, accountId }],
      ["get_market_keywords", { projectId }],
      [
        "create_ad_campaign",
        {
          projectId,
          accountId,
          name: "Spring",
          dailyBudget: 25,
          google: search,
        },
      ],
      ["get_ad_campaign", { projectId, accountId, campaignId: "123" }],
      [
        "update_ad_campaign",
        { projectId, accountId, campaignId: "123", status: "PAUSED" },
      ],
      [
        "edit_ad_campaign",
        {
          projectId,
          accountId,
          campaignId: "123",
          name: "Spring",
          dailyBudget: 25,
          google: search,
        },
      ],
      ["delete_ad_campaign", { projectId, accountId, campaignId: "123" }],
    ])(
      "refuses %s outside the bot's own Project, unsent",
      async (capability, input) => {
        const call = run(capability, input, otherProjectId);
        await expect(call).rejects.toBeInstanceOf(SokoBotRefusedUnsentError);
        await expect(call).rejects.toThrow("works only in its own Project");
        for (const mock of Object.values(ads))
          expect(mock).not.toHaveBeenCalled();
      },
    );

    it("allows the ad tools in the bot's own Project", async () => {
      await expect(
        run("list_ad_accounts", { projectId }, projectId),
      ).resolves.toMatchObject({ accounts: [] });
      expect(ads.accounts).toHaveBeenCalledWith({
        projectId,
        workspaceId: SCOPE.workspaceId,
      });
    });
  });

  describe("ad campaign writes", () => {
    const adAccountId = "01960001-0001-7001-8001-000000000031";
    const metaAccountId = "01960001-0001-7001-8001-000000000032";
    const landscapeId = "01960001-0001-7001-8001-000000000041";
    const squareId = "01960001-0001-7001-8001-000000000042";
    const gifId = "01960001-0001-7001-8001-000000000043";
    const webpId = "01960001-0001-7001-8001-000000000044";
    const pdfId = "01960001-0001-7001-8001-000000000045";
    const wide169Id = "01960001-0001-7001-8001-000000000046";
    const tinyLogoId = "01960001-0001-7001-8001-000000000047";
    const account = {
      id: adAccountId,
      provider: "google_ads",
      externalAccountId: "1234567890",
      name: "Sokosumi Ads",
      currency: "EUR",
    };
    const search = {
      type: "SEARCH" as const,
      locationIds: ["1003854"],
      languageIds: ["1001"],
      finalUrl: "https://example.com/spring",
      keywords: [{ text: "running shoes", matchType: "PHRASE" as const }],
      headlines: ["Run faster", "Light shoes", "Free returns"],
      descriptions: ["Shoes that carry you.", "Order today, run tomorrow."],
      sitelinks: [{ text: "Sale", finalUrl: "https://example.com/sale" }],
      callouts: ["Free shipping"],
    };
    const display = {
      type: "DISPLAY" as const,
      locationIds: [],
      languageIds: [],
      finalUrl: "https://example.com/spring",
      businessName: "Sokosumi",
      headlines: ["Run faster"],
      longHeadline: "Light shoes that carry you further",
      descriptions: ["Order today, run tomorrow."],
      images: [
        { fileId: landscapeId, role: "LANDSCAPE" as const },
        { fileId: squareId, role: "SQUARE" as const },
      ],
    };
    const driveFile = (id: string, name: string, mimeType: string) => ({
      id,
      displayName: name,
      mimeType,
      sizeBytes: 1000,
      sourceKind: "DRIVE_UPLOAD",
      sourceId: `drive/organizations/organization-one/${name}`,
    });
    const run = (google: unknown, overrides: object = {}, id = "ad-create") =>
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "create_ad_campaign",
        toolCallId: id,
        input: {
          projectId,
          accountId: adAccountId,
          name: "Spring",
          dailyBudget: 25,
          google,
          ...overrides,
        },
      });
    const lastReceipt = () =>
      toolCallUpdateManyMock.mock.calls.at(-1)?.[0].data;
    const solid = (width: number, height: number) =>
      sharp({ create: { width, height, channels: 3, background: "#336699" } });
    const orgPath = "drive/organizations/organization-one";

    beforeEach(async () => {
      for (const mock of Object.values(ads)) mock.mockReset();
      const bytes = new Map<string, Uint8Array>([
        [`${orgPath}/wide.png`, await solid(1910, 1000).png().toBuffer()],
        [`${orgPath}/square.jpg`, await solid(1000, 1000).jpeg().toBuffer()],
        [`${orgPath}/moving.gif`, await solid(200, 200).gif().toBuffer()],
        [`${orgPath}/photo.webp`, await solid(1200, 1200).webp().toBuffer()],
        [`${orgPath}/wide169.png`, await solid(1920, 1080).png().toBuffer()],
        [`${orgPath}/tiny.png`, await solid(100, 100).png().toBuffer()],
      ]);
      files.download.mockImplementation(async (pathname: string) =>
        bytes.get(pathname),
      );
      files.reserve.mockResolvedValue({
        resourceId: "file-new",
        versionId: "v",
      });
      files.activate.mockResolvedValue({ resourceId: "file-new" });
      files.put.mockImplementation(async (pathname: string) => ({
        url: `https://x.public.blob.vercel-storage.com/${pathname}`,
      }));
      ads.accounts.mockResolvedValue([
        account,
        { ...account, id: metaAccountId, provider: "meta_ads" },
      ]);
      ads.create.mockResolvedValue({ id: "23850000000000000" });
      workspaceFindUniqueMock.mockResolvedValue({
        id: SCOPE.workspaceId,
        organizationId: "organization-one",
      });
      files.loadLive.mockResolvedValue([
        driveFile(landscapeId, "wide.png", "image/png"),
        driveFile(squareId, "square.jpg", "image/jpeg"),
        driveFile(gifId, "moving.gif", "image/gif"),
        driveFile(webpId, "photo.webp", "image/webp"),
        driveFile(pdfId, "brief.pdf", "application/pdf"),
        driveFile(wide169Id, "wide169.png", "image/png"),
        driveFile(tinyLogoId, "tiny.png", "image/png"),
      ]);
      files.head.mockImplementation(async (pathname: string) => ({
        url: `https://x.public.blob.vercel-storage.com/${pathname}`,
      }));
      getEnvMock.mockReturnValue({
        ...getEnvMock(),
        BLOB_READ_WRITE_TOKEN: "token",
      });
    });

    afterEach(() => {
      files.download.mockReset();
      files.put.mockReset();
      files.reserve.mockReset();
      files.activate.mockReset();
    });

    it("creates a Search campaign paused and links it", async () => {
      const result = await run(search);
      expect(ads.create).toHaveBeenCalledWith({
        projectId,
        accountId: adAccountId,
        workspaceId: SCOPE.workspaceId,
        userId: SCOPE.userId,
        organizationId: "organization-one",
        name: "Spring",
        dailyBudget: 25,
        google: search,
      });
      expect(result).toEqual({
        campaignId: "23850000000000000",
        status: "PAUSED",
        link: `/ads/campaigns/23850000000000000?projectId=${projectId}&accountId=${adAccountId}`,
        note: "Created paused. Resume it with update_ad_campaign only when the owner asks.",
      });
      expect(lastReceipt()).toMatchObject({
        disposition: "APPLIED",
        verification: "PROVIDER_ACK",
        targetId: "23850000000000000",
      });
    });

    it("resolves Display images from the owner's Files", async () => {
      await run({
        ...display,
        images: [...display.images, { fileId: gifId, role: "LOGO" }],
      });
      expect(ads.create.mock.calls[0][0].google.images).toEqual([
        {
          pathname: "drive/organizations/organization-one/wide.png",
          fileUrl:
            "https://x.public.blob.vercel-storage.com/drive/organizations/organization-one/wide.png",
          name: "wide.png",
          size: 1000,
          mimeType: "image/png",
          role: "LANDSCAPE",
        },
        expect.objectContaining({ name: "square.jpg", role: "SQUARE" }),
        expect.objectContaining({
          name: "moving.gif",
          mimeType: "image/gif",
          role: "LOGO",
        }),
      ]);
    });

    it("passes an image that already fits through untouched", async () => {
      await run(display);
      expect(files.put).not.toHaveBeenCalled();
    });

    it("centre-crops a 16:9 LANDSCAPE image into a new Content Studio file", async () => {
      await run({
        ...display,
        images: [
          { fileId: wide169Id, role: "LANDSCAPE" },
          { fileId: squareId, role: "SQUARE" },
        ],
      });
      const pathname = `${orgPath}/Content Studio/wide169-landscape-${wide169Id.slice(-8)}.jpg`;
      expect(files.put).toHaveBeenCalledTimes(1);
      expect(files.put).toHaveBeenCalledWith(
        pathname,
        expect.any(Buffer),
        expect.objectContaining({ contentType: "image/jpeg" }),
      );
      const bytes = files.put.mock.calls[0][1] as Buffer;
      expect(await sharp(bytes).metadata()).toMatchObject({
        width: 1920,
        height: 1005,
      });
      expect(ads.create.mock.calls[0][0].google.images[0]).toEqual({
        pathname,
        fileUrl: `https://x.public.blob.vercel-storage.com/${pathname}`,
        name: `wide169-landscape-${wide169Id.slice(-8)}.jpg`,
        size: bytes.byteLength,
        mimeType: "image/jpeg",
        role: "LANDSCAPE",
      });
    });

    it("converts a WebP, which Google does not take, into a Content Studio JPEG", async () => {
      await run({
        ...display,
        images: [
          { fileId: landscapeId, role: "LANDSCAPE" },
          { fileId: webpId, role: "SQUARE" },
        ],
      });
      expect(files.put).toHaveBeenCalledWith(
        `${orgPath}/Content Studio/photo-square-${webpId.slice(-8)}.jpg`,
        expect.any(Buffer),
        expect.anything(),
      );
      expect(ads.create.mock.calls[0][0].google.images[1]).toMatchObject({
        name: `photo-square-${webpId.slice(-8)}.jpg`,
        mimeType: "image/jpeg",
        role: "SQUARE",
      });
    });

    /** Refused before anything was sent: the receipt is REJECTED and a retry is allowed. */
    const refused = async (refusal: Promise<unknown>, message: string) => {
      await expect(refusal).rejects.toBeInstanceOf(SokoBotRefusedUnsentError);
      await expect(refusal).rejects.toThrow(message);
      expect(lastReceipt()).toMatchObject({
        status: "FAILED",
        disposition: "REJECTED",
      });
    };

    it("refuses a Display image that is not in the owner's Files", async () => {
      files.loadLive.mockResolvedValue([]);
      await refused(run(display), "not in the owner's Files");
      expect(ads.create).not.toHaveBeenCalled();
    });

    it("refuses a Display image that is not an image Core can convert", async () => {
      await refused(
        run({
          ...display,
          images: [
            { fileId: pdfId, role: "LANDSCAPE" },
            { fileId: squareId, role: "SQUARE" },
          ],
        }),
        '"brief.pdf" is not a JPEG, PNG, GIF or WebP image',
      );
      expect(ads.create).not.toHaveBeenCalled();
    });

    it("refuses a logo smaller than 128x128", async () => {
      await refused(
        run({
          ...display,
          images: [...display.images, { fileId: tinyLogoId, role: "LOGO" }],
        }),
        "at least 128x128",
      );
      expect(ads.create).not.toHaveBeenCalled();
    });

    it("refuses when the cropped image cannot be saved to Files", async () => {
      files.activate.mockResolvedValue(null);
      await refused(
        run({
          ...display,
          images: [
            { fileId: wide169Id, role: "LANDSCAPE" },
            { fileId: squareId, role: "SQUARE" },
          ],
        }),
        "could not be saved after cropping",
      );
      expect(ads.create).not.toHaveBeenCalled();
    });

    it("refuses a Meta account and points to the Ads page", async () => {
      await refused(
        run(search, { accountId: metaAccountId }),
        "Meta campaigns can be created on the Ads page",
      );
      expect(ads.create).not.toHaveBeenCalled();
    });

    it("refuses an account the Project does not have", async () => {
      await refused(
        run(search, { accountId: "01960001-0001-7001-8001-000000000099" }),
        "use an id from list_ad_accounts",
      );
      expect(ads.create).not.toHaveBeenCalled();
    });

    it("tells the model what Core's Google rules reject", async () => {
      await refused(
        run({
          ...display,
          images: [{ fileId: landscapeId, role: "LANDSCAPE" }],
        }),
        "Add at least one SQUARE image",
      );
      expect(ads.create).not.toHaveBeenCalled();
    });

    it("hands the model a service refusal so it can fix and retry", async () => {
      const { HTTPException } = await import("hono/http-exception");
      ads.create.mockRejectedValue(
        new HTTPException(422, { message: "Google rejected the headline" }),
      );
      await refused(run(search), "Google rejected the headline");
    });

    it("keeps a provider failure unknown so it is never repeated", async () => {
      const { ComposioApiError } = await import("@/clients/composio.client");
      ads.create.mockRejectedValue(new ComposioApiError(500, "boom"));
      const failure = run(search);
      await expect(failure).rejects.not.toBeInstanceOf(
        SokoBotRefusedUnsentError,
      );
      await expect(failure).rejects.toBeInstanceOf(
        SokoBotRuntimeValidationError,
      );
      expect(lastReceipt()).not.toMatchObject({ disposition: "REJECTED" });
    });

    it.each(["TEAMMATE", "ASSISTANT"])(
      "refuses a campaign on a turn %s asked",
      async (kind) => {
        const turn = await turnFindUniqueMock();
        turnFindUniqueMock.mockResolvedValue({
          ...turn,
          contextSnapshot: {
            packet: { memory: { version: 1 }, trigger: { askedBy: { kind } } },
          },
        });
        await expect(run(search)).rejects.toThrow(
          /only available for the owner|not granted for this turn/,
        );
        expect(ads.create).not.toHaveBeenCalled();
      },
    );

    it("rechecks ads access before replaying a created campaign", async () => {
      const input = {
        projectId,
        accountId: adAccountId,
        name: "Spring",
        dailyBudget: 25,
        google: search,
      };
      toolCallFindUniqueMock.mockResolvedValue({
        inputHash: createHash("sha256")
          .update(canonicalJson(input))
          .digest("hex"),
        capability: "create_ad_campaign",
        status: "COMPLETED",
        disposition: "APPLIED",
        result: { campaignId: "23850000000000000", status: "PAUSED" },
      });
      social.seat.mockRejectedValue(new Error("Seat required"));
      await expect(run(search)).rejects.toThrow("Seat required");
      expect(ads.create).not.toHaveBeenCalled();
    });

    describe("managing a campaign", () => {
      const campaignId = "23850000000000000";
      const link = `/ads/campaigns/${campaignId}?projectId=${projectId}&accountId=${adAccountId}`;
      const scope = {
        projectId,
        accountId: adAccountId,
        campaignId,
        workspaceId: SCOPE.workspaceId,
      };
      const runTool = (
        capability:
          | "get_ad_campaign"
          | "update_ad_campaign"
          | "edit_ad_campaign"
          | "delete_ad_campaign",
        input: object,
        accountId = adAccountId,
      ) =>
        new SokoBotRuntimeService().executeTool({
          ...SCOPE,
          capability,
          toolCallId: `ad-${capability}`,
          input: { projectId, accountId, campaignId, ...input },
        });

      describe("get_ad_campaign", () => {
        it("returns the campaign's details with a link to open it", async () => {
          const details = {
            campaign: { id: campaignId, name: "Spring", editable: true },
            keywords: [],
          };
          ads.details.mockResolvedValue(details);
          await expect(runTool("get_ad_campaign", {})).resolves.toEqual({
            ...details,
            link,
          });
          expect(ads.details).toHaveBeenCalledWith({
            ...scope,
            range: "LAST_30_DAYS",
          });
        });

        it("hands the model the 404 for a Meta account", async () => {
          const { HTTPException } = await import("hono/http-exception");
          ads.details.mockRejectedValue(
            new HTTPException(404, {
              message:
                "Campaign details are only available for Google Ads accounts",
            }),
          );
          const refusal = runTool("get_ad_campaign", {}, metaAccountId);
          await expect(refusal).rejects.toBeInstanceOf(
            SokoBotRuntimeValidationError,
          );
          await expect(refusal).rejects.toThrow(
            "only available for Google Ads accounts",
          );
        });
      });

      describe("update_ad_campaign", () => {
        beforeEach(() => {
          ads.update.mockResolvedValue(undefined);
        });

        it.each(["PAUSED", "ACTIVE"] as const)(
          "sets the status to %s",
          async (status) => {
            await expect(
              runTool("update_ad_campaign", { status }),
            ).resolves.toEqual({
              campaignId,
              updated: true,
              status,
              link,
            });
            expect(ads.update).toHaveBeenCalledWith({ ...scope, status });
            expect(lastReceipt()).toMatchObject({
              disposition: "APPLIED",
              verification: "PROVIDER_ACK",
              targetId: campaignId,
            });
          },
        );

        it("changes only the budget", async () => {
          await expect(
            runTool("update_ad_campaign", { dailyBudget: 30 }),
          ).resolves.toEqual({
            campaignId,
            updated: true,
            dailyBudget: 30,
            link,
          });
          expect(ads.update.mock.calls[0][0]).not.toHaveProperty("status");
        });

        it("updates a Meta campaign without a link, since it has no details page", async () => {
          await expect(
            runTool("update_ad_campaign", { status: "PAUSED" }, metaAccountId),
          ).resolves.toEqual({ campaignId, updated: true, status: "PAUSED" });
        });

        it.each([
          ["neither a status nor a budget", {}],
          [
            "a status and a budget together",
            { status: "PAUSED", dailyBudget: 30 },
          ],
        ])("refuses %s before calling anything", async (_label, change) => {
          await expect(runTool("update_ad_campaign", change)).rejects.toThrow(
            "Set either status or dailyBudget",
          );
          expect(ads.accounts).not.toHaveBeenCalled();
          expect(ads.update).not.toHaveBeenCalled();
        });

        it("hands the model a service refusal so it can fix and retry", async () => {
          const { HTTPException } = await import("hono/http-exception");
          ads.update.mockRejectedValue(
            new HTTPException(422, {
              message: "Daily budget in EUR can have at most 2 decimal places",
            }),
          );
          await refused(
            runTool("update_ad_campaign", { dailyBudget: 1.234 }),
            "at most 2 decimal places",
          );
        });
      });

      describe("delete_ad_campaign", () => {
        beforeEach(() => {
          ads.delete.mockResolvedValue(undefined);
        });

        it("deletes a Google campaign and reports it gone, with no link", async () => {
          await expect(runTool("delete_ad_campaign", {})).resolves.toEqual({
            campaignId,
            deleted: true,
          });
          expect(ads.delete).toHaveBeenCalledWith(scope);
          expect(ads.delete).toHaveBeenCalledTimes(1);
          expect(lastReceipt()).toMatchObject({
            disposition: "APPLIED",
            verification: "PROVIDER_ACK",
            targetId: campaignId,
          });
        });

        it("deletes a Meta campaign", async () => {
          await expect(
            runTool("delete_ad_campaign", {}, metaAccountId),
          ).resolves.toEqual({ campaignId, deleted: true });
          expect(ads.delete).toHaveBeenCalledWith({
            ...scope,
            accountId: metaAccountId,
          });
        });

        it("hands the model a service 404 as an unsent refusal", async () => {
          const { HTTPException } = await import("hono/http-exception");
          ads.delete.mockRejectedValue(
            new HTTPException(404, { message: "Campaign not found" }),
          );
          await refused(
            runTool("delete_ad_campaign", {}),
            "Campaign not found",
          );
        });

        it("refuses an ad account that is not in the Project, before deleting", async () => {
          await refused(
            runTool(
              "delete_ad_campaign",
              {},
              "01960001-0001-7001-8001-000000000099",
            ),
            "Ad account not found in this Project",
          );
          expect(ads.delete).not.toHaveBeenCalled();
        });

        it("rechecks ads access before replaying a delete", async () => {
          const input = { projectId, accountId: adAccountId, campaignId };
          toolCallFindUniqueMock.mockResolvedValue({
            inputHash: createHash("sha256")
              .update(canonicalJson(input))
              .digest("hex"),
            capability: "delete_ad_campaign",
            status: "COMPLETED",
            disposition: "APPLIED",
            result: { campaignId, deleted: true },
          });
          social.seat.mockRejectedValue(new Error("Seat required"));
          await expect(runTool("delete_ad_campaign", {})).rejects.toThrow(
            "Seat required",
          );
          expect(ads.delete).not.toHaveBeenCalled();
        });
      });

      describe("edit_ad_campaign", () => {
        const edit = { name: "Spring", dailyBudget: 25 };
        const keptSquare = { assetId: "111", role: "SQUARE" as const };
        beforeEach(() => {
          ads.edit.mockResolvedValue(undefined);
        });

        it("edits a Search campaign and links it", async () => {
          await expect(
            runTool("edit_ad_campaign", { ...edit, google: search }),
          ).resolves.toEqual({ campaignId, edited: true, link });
          expect(ads.edit).toHaveBeenCalledWith({
            ...scope,
            userId: SCOPE.userId,
            organizationId: "organization-one",
            ...edit,
            google: search,
          });
          expect(lastReceipt()).toMatchObject({
            disposition: "APPLIED",
            verification: "PROVIDER_ACK",
            targetId: campaignId,
          });
        });

        it("keeps a current image by asset id and crops a new one, in order", async () => {
          await runTool("edit_ad_campaign", {
            ...edit,
            google: {
              ...display,
              images: [keptSquare, { fileId: wide169Id, role: "LANDSCAPE" }],
            },
          });
          const pathname = `${orgPath}/Content Studio/wide169-landscape-${wide169Id.slice(-8)}.jpg`;
          expect(files.put).toHaveBeenCalledTimes(1);
          expect(ads.edit.mock.calls[0][0].google.images).toEqual([
            keptSquare,
            expect.objectContaining({
              pathname,
              mimeType: "image/jpeg",
              role: "LANDSCAPE",
            }),
          ]);
        });

        it("writes nothing to Files when every image is kept", async () => {
          const keptLandscape = { assetId: "222", role: "LANDSCAPE" as const };
          await runTool("edit_ad_campaign", {
            ...edit,
            google: { ...display, images: [keptLandscape, keptSquare] },
          });
          expect(files.put).not.toHaveBeenCalled();
          expect(ads.edit.mock.calls[0][0].google.images).toEqual([
            keptLandscape,
            keptSquare,
          ]);
        });

        it("refuses a Meta account and points to the Ads page", async () => {
          await refused(
            runTool(
              "edit_ad_campaign",
              { ...edit, google: search },
              metaAccountId,
            ),
            "Meta campaigns are edited on the Ads page",
          );
          expect(ads.edit).not.toHaveBeenCalled();
        });

        it("tells the model what Core's Google rules reject", async () => {
          await refused(
            runTool("edit_ad_campaign", {
              ...edit,
              google: {
                ...display,
                images: [{ assetId: "111", role: "LANDSCAPE" }],
              },
            }),
            "Add at least one SQUARE image",
          );
          expect(ads.edit).not.toHaveBeenCalled();
        });

        it("hands the model a service refusal so it can fix and retry", async () => {
          const { HTTPException } = await import("hono/http-exception");
          ads.edit.mockRejectedValue(
            new HTTPException(422, {
              message: "This campaign cannot be edited",
            }),
          );
          await refused(
            runTool("edit_ad_campaign", { ...edit, google: search }),
            "cannot be edited",
          );
        });

        it("rechecks ads access before replaying an edit", async () => {
          const input = {
            projectId,
            accountId: adAccountId,
            campaignId,
            ...edit,
            google: search,
          };
          toolCallFindUniqueMock.mockResolvedValue({
            inputHash: createHash("sha256")
              .update(canonicalJson(input))
              .digest("hex"),
            capability: "edit_ad_campaign",
            status: "COMPLETED",
            disposition: "APPLIED",
            result: { campaignId, edited: true },
          });
          social.seat.mockRejectedValue(new Error("Seat required"));
          await expect(
            runTool("edit_ad_campaign", { ...edit, google: search }),
          ).rejects.toThrow("Seat required");
          expect(ads.edit).not.toHaveBeenCalled();
        });
      });
    });
  });

  it.each(["TEAMMATE", "ASSISTANT"])(
    "rejects statistics access for a %s even if a capability was mistakenly granted",
    async (kind) => {
      const turn = await turnFindUniqueMock();
      turnFindUniqueMock.mockResolvedValue({
        ...turn,
        contextSnapshot: {
          packet: { memory: { version: 1 }, trigger: { askedBy: { kind } } },
        },
      });
      await expect(
        new SokoBotRuntimeService().executeTool({
          ...SCOPE,
          capability: "refresh_social_post_statistics",
          toolCallId: "wrong-audience",
          input: { projectId, postId },
        }),
      ).rejects.toThrow(
        /only available for the owner|not granted for this turn/,
      );
      expect(social.refreshStatistics).not.toHaveBeenCalled();
      await expect(
        new SokoBotRuntimeService().executeTool({
          ...SCOPE,
          capability: "refresh_social_account_statistics",
          toolCallId: "wrong-account-audience",
          input: { projectId, connectionId: accountId },
        }),
      ).rejects.toThrow(
        /only available for the owner|not granted for this turn/,
      );
      expect(social.refreshAccountStatistics).not.toHaveBeenCalled();
    },
  );

  it("gets a post in the named project and current workspace", async () => {
    await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "get_social_post",
      toolCallId: "get",
      input: { projectId, postId },
    });
    expect(social.get).toHaveBeenCalledWith({
      projectId,
      postId,
      workspaceId: SCOPE.workspaceId,
    });
  });

  it("rejects reads when seat access is revoked", async () => {
    social.seat.mockRejectedValue(new Error("Access revoked"));
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "list_project_social_accounts",
        toolCallId: "denied",
        input: { projectId },
      }),
    ).rejects.toThrow("Access revoked");
    expect(social.listAccounts).not.toHaveBeenCalled();
  });

  it("rejects banned owners before reading accounts", async () => {
    social.owner.mockResolvedValue({ banned: true, banExpires: null });
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "list_project_social_accounts",
        toolCallId: "banned",
        input: { projectId },
      }),
    ).rejects.toThrow("no longer active");
    expect(social.listAccounts).not.toHaveBeenCalled();
  });

  it("does not allow model input to override the workspace", async () => {
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "list_project_social_accounts",
        toolCallId: "override",
        input: { projectId, workspaceId: "another-workspace" },
      }),
    ).rejects.toThrow();
    expect(social.listAccounts).not.toHaveBeenCalled();
  });

  it("records bot authorship and the receipt without beta membership", async () => {
    await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "create_social_post",
      toolCallId: "create",
      input: {
        projectId,
        text: "Launch",
        socialConnectionId: accountId,
        scheduledAt: "2026-10-01T14:00:00+02:00",
        timezone: "Europe/Prague",
      },
    });
    expect(social.create).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId,
        workspaceId: SCOPE.workspaceId,
        userId: SCOPE.userId,
        sokoBotId: SCOPE.sokoBotId,
        organizationId: "organization-one",
        scheduledAt: new Date("2026-10-01T12:00:00Z"),
        timezone: "Europe/Prague",
      }),
      tx,
    );
    expect(transactionToolCallUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          verification: "LOCAL_TRANSACTION",
          targetId: postId,
          actorBotId: SCOPE.sokoBotId,
          observedVersion: "2",
        }),
      }),
    );
  });

  it("enforces save-time active connection status inside the draft transaction on personal owner chat turns", async () => {
    await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "create_social_post",
      toolCallId: "create-active-check",
      input: {
        projectId,
        text: "Launch draft",
        socialConnectionId: accountId,
      },
    });
    expect(social.create).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId,
        socialConnectionId: accountId,
        requireActiveConnection: true,
      }),
      tx,
    );
  });

  it.each([
    [
      "update_social_post",
      "update",
      { projectId, postId, text: "Changed", revision: 2 },
    ],
    [
      "schedule_social_post",
      "schedule",
      { projectId, postId, scheduledAt: "2026-10-01T12:00:00Z", revision: 2 },
    ],
    ["cancel_social_post", "cancel", { projectId, postId, revision: 2 }],
  ] as const)(
    "%s delegates validation and revision checks to the existing service",
    async (capability, mock, input) => {
      await new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability,
        toolCallId: capability,
        input,
      });
      expect(social[mock]).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId,
          postId,
          revision: 2,
          workspaceId: SCOPE.workspaceId,
          userId: SCOPE.userId,
        }),
        tx,
      );
    },
  );

  it("does not report success when the observed revision is stale", async () => {
    social.update.mockRejectedValue(new Error("Revision conflict"));
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "update_social_post",
        toolCallId: "conflict",
        input: { projectId, postId, revision: 1, text: "Changed" },
      }),
    ).rejects.toThrow("Revision conflict");
    expect(transactionToolCallUpdateMock).not.toHaveBeenCalled();
  });

  it.each([
    [
      "create_social_post",
      "create",
      { projectId, socialConnectionId: accountId, text: "Launch" },
    ],
    [
      "update_social_post",
      "update",
      { projectId, postId, text: "Changed", revision: 2 },
    ],
    [
      "schedule_social_post",
      "schedule",
      { projectId, postId, scheduledAt: "2026-10-01T12:00:00Z", revision: 2 },
    ],
    ["publish_social_post", "publish", { projectId, postId, revision: 2 }],
  ] as const)(
    "%s propagates disabled-provider refusal without recording a completed mutation",
    async (capability, mock, input) => {
      const message = socialProviderUnavailableMessage("tiktok", {
        organizationSlug: null,
      });
      if (!message) throw new Error("Expected an unavailable provider");
      social[mock].mockRejectedValue(badRequest(message));

      await expect(
        new SokoBotRuntimeService().executeTool({
          ...SCOPE,
          capability,
          toolCallId: "disabled-provider",
          input,
        }),
      ).rejects.toMatchObject({ status: 400, message });

      expect(social[mock]).toHaveBeenCalledOnce();
      expect(transactionToolCallUpdateMock).not.toHaveBeenCalled();
      expect(toolCallUpdateManyMock).not.toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: "COMPLETED" }),
        }),
      );
      expect(toolCallUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: "FAILED" }),
        }),
      );
    },
  );

  it("rechecks cancellation before committing a social mutation", async () => {
    transactionTurnFindFirstMock.mockResolvedValue(null);
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "cancel_social_post",
        toolCallId: "revoked",
        input: { projectId, postId, revision: 2 },
      }),
    ).rejects.toThrow("no longer writable");
    expect(social.cancel).not.toHaveBeenCalled();
  });

  it("replays a completed create without creating a duplicate", async () => {
    const input = { projectId, text: "Launch" };
    toolCallFindUniqueMock.mockResolvedValue({
      inputHash: createHash("sha256")
        .update(canonicalJson(input))
        .digest("hex"),
      capability: "create_social_post",
      status: "COMPLETED",
      disposition: "APPLIED",
      result: post,
      toolCallId: "created",
      turnId: SCOPE.turnId,
    });
    const result = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "create_social_post",
      toolCallId: "created",
      input,
    });
    expect(result).toEqual(post);
    expect(social.create).not.toHaveBeenCalled();
  });

  it("rechecks social access instead of replaying stale account data", async () => {
    const input = { projectId };
    toolCallFindUniqueMock.mockResolvedValue({
      inputHash: createHash("sha256")
        .update(canonicalJson(input))
        .digest("hex"),
      capability: "list_project_social_accounts",
      status: "COMPLETED",
      result: [{ provider: "youtube", externalHandle: "Old channel" }],
    });
    social.seat.mockRejectedValue(new Error("Social access revoked"));
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "list_project_social_accounts",
        toolCallId: "accounts-replay",
        input,
      }),
    ).rejects.toThrow("Social access revoked");
    expect(social.listAccounts).not.toHaveBeenCalled();
  });

  it("persists refreshed read evidence when replaying a social lookup", async () => {
    const input = { projectId, postId };
    toolCallFindUniqueMock.mockResolvedValue({
      inputHash: createHash("sha256")
        .update(canonicalJson(input))
        .digest("hex"),
      capability: "get_social_post",
      status: "COMPLETED",
      result: { ...post, revision: 1 },
    });
    const result = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "get_social_post",
      toolCallId: "refreshed-read",
      input,
    });
    expect(result).toMatchObject({ revision: 2 });
    expect(toolCallUpdateManyMock).toHaveBeenCalledWith({
      where: {
        turnId: SCOPE.turnId,
        toolCallId: "refreshed-read",
        status: "COMPLETED",
      },
      data: { result },
    });
  });

  it("does not expose a completed mutation's result after social access is revoked", async () => {
    const input = { projectId, text: "Launch" };
    toolCallFindUniqueMock.mockResolvedValue({
      inputHash: createHash("sha256")
        .update(canonicalJson(input))
        .digest("hex"),
      capability: "create_social_post",
      status: "COMPLETED",
      disposition: "APPLIED",
      result: post,
    });
    social.seat.mockRejectedValue(new Error("Social access revoked"));
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "create_social_post",
        toolCallId: "created",
        input,
      }),
    ).rejects.toThrow("Social access revoked");
    expect(social.create).not.toHaveBeenCalled();
  });

  it("fences publish retries and records only provider-confirmed publication", async () => {
    await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "publish_social_post",
      toolCallId: "publish",
      input: { projectId, postId, revision: 2 },
    });
    expect(social.publish).toHaveBeenCalledWith({
      projectId,
      postId,
      revision: 2,
      workspaceId: SCOPE.workspaceId,
      userId: SCOPE.userId,
    });
    expect(toolCallUpdateManyMock.mock.calls[0][0].data).toMatchObject({
      disposition: "UNKNOWN",
    });
    expect(toolCallUpdateManyMock.mock.calls.at(-1)?.[0].data).toMatchObject({
      disposition: "APPLIED",
      verification: "PROVIDER_ACK",
      targetId: postId,
    });
  });

  it("will not retry an uncertain publish", async () => {
    const input = { projectId, postId, revision: 2 };
    toolCallFindUniqueMock.mockResolvedValue({
      inputHash: createHash("sha256")
        .update(canonicalJson(input))
        .digest("hex"),
      capability: "publish_social_post",
      disposition: "UNKNOWN",
    });
    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "publish_social_post",
        toolCallId: "publish",
        input,
      }),
    ).rejects.toThrow("reconciliation");
    expect(social.publish).not.toHaveBeenCalled();
  });

  it("allows tainted owner-directed update_social_post on DRAFT and NEEDS_APPROVAL posts, and refuses SCHEDULED, FAILED, and PUBLISHED posts", async () => {
    runtimeEventFindFirstMock.mockResolvedValue({ id: "taint-1" });
    turnFindUniqueMock.mockResolvedValue({
      ...SCOPE,
      requestedByUserId: SCOPE.userId,
      id: SCOPE.turnId,
      eveSessionId: SCOPE.sessionId,
      source: "CHAT",
      chainDepth: 0,
      askedByUserId: null,
      parentTurnId: null,
      parentTurn: null,
      capabilityNames: capabilities,
      contextSnapshot: {
        id: "snapshot",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: { archivedAt: null, adminPausedAt: null, status: "RUNNING" },
    });
    const service = new SokoBotRuntimeService();

    for (const allowedStatus of ["DRAFT", "NEEDS_APPROVAL"] as const) {
      social.update.mockClear();
      social.get.mockResolvedValue({ ...post, status: allowedStatus });
      social.update.mockResolvedValue({ ...post, status: allowedStatus });
      await expect(
        service.executeTool({
          ...SCOPE,
          capability: "update_social_post",
          toolCallId: `tainted-update-${allowedStatus}`,
          input: { projectId, postId, revision: 2, text: "Updated pricing" },
        }),
      ).resolves.toMatchObject({ id: postId, status: allowedStatus });
      expect(social.update).toHaveBeenCalledTimes(1);
    }

    for (const lockedStatus of ["SCHEDULED", "FAILED", "PUBLISHED"] as const) {
      social.update.mockClear();
      social.get.mockResolvedValue({ ...post, status: lockedStatus });
      await expect(
        service.executeTool({
          ...SCOPE,
          capability: "update_social_post",
          toolCallId: `tainted-update-${lockedStatus}`,
          input: { projectId, postId, revision: 2, text: "Updated pricing" },
        }),
      ).rejects.toThrow(SokoBotTaintedActionError);
      expect(social.update).not.toHaveBeenCalled();
    }

    // Passing scheduledAt on a SCHEDULED post under web taint still fails with
    // SokoBotTaintedActionError rather than downgrading to a generic validation error.
    social.update.mockClear();
    social.get.mockResolvedValue({ ...post, status: "SCHEDULED" });
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "update_social_post",
        toolCallId: "tainted-update-scheduled-time",
        input: {
          projectId,
          postId,
          revision: 2,
          scheduledAt: "2026-12-03T09:00:00+00:00",
        },
      }),
    ).rejects.toThrow(SokoBotTaintedActionError);
    expect(social.update).not.toHaveBeenCalled();

    // Moving a DRAFT whose dependent quote is SCHEDULED under web taint still
    // throws SokoBotTaintedActionError instead of a generic validation error.
    social.update.mockClear();
    social.get.mockResolvedValue({ ...post, status: "DRAFT" });
    social.update.mockRejectedValueOnce(
      new DisallowedMovedQuoteStatusError({
        id: "0190e0c9-0000-7000-8000-0000000000c9",
        status: "SCHEDULED",
      }),
    );
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "update_social_post",
        toolCallId: "tainted-draft-with-scheduled-quote",
        input: {
          projectId,
          postId,
          revision: 2,
          scheduledAt: "2026-12-03T09:00:00+00:00",
        },
      }),
    ).rejects.toThrow(SokoBotTaintedActionError);
  });

  it("rechecks post status inside the transaction when a draft is scheduled mid-flight on a tainted turn", async () => {
    runtimeEventFindFirstMock.mockResolvedValue({ id: "taint-1" });
    turnFindUniqueMock.mockResolvedValue({
      ...SCOPE,
      requestedByUserId: SCOPE.userId,
      id: SCOPE.turnId,
      eveSessionId: SCOPE.sessionId,
      source: "CHAT",
      chainDepth: 0,
      askedByUserId: null,
      parentTurnId: null,
      parentTurn: null,
      capabilityNames: capabilities,
      contextSnapshot: {
        id: "snapshot",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: { archivedAt: null, adminPausedAt: null, status: "RUNNING" },
    });
    // Pre-check sees DRAFT; by the time the transaction runs, the post was scheduled.
    social.get
      .mockResolvedValueOnce({ ...post, status: "DRAFT" })
      .mockResolvedValueOnce({ ...post, status: "SCHEDULED" });

    await expect(
      new SokoBotRuntimeService().executeTool({
        ...SCOPE,
        capability: "update_social_post",
        toolCallId: "tainted-toctou",
        input: { projectId, postId, revision: 2, text: "Updated pricing" },
      }),
    ).rejects.toThrow(SokoBotTaintedActionError);
    expect(social.update).not.toHaveBeenCalled();
  });

  it("saves DRAFT posts and refuses SCHEDULED posts in a tainted owner-directed update_social_posts batch", async () => {
    const scheduledPostId = "01960001-0001-7001-8001-000000000099";
    runtimeEventFindFirstMock.mockResolvedValue({ id: "taint-1" });
    turnFindUniqueMock.mockResolvedValue({
      ...SCOPE,
      requestedByUserId: SCOPE.userId,
      id: SCOPE.turnId,
      eveSessionId: SCOPE.sessionId,
      source: "CHAT",
      chainDepth: 0,
      askedByUserId: null,
      parentTurnId: null,
      parentTurn: null,
      capabilityNames: capabilities,
      contextSnapshot: {
        id: "snapshot",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: { archivedAt: null, adminPausedAt: null, status: "RUNNING" },
    });
    social.get.mockImplementation(async ({ postId: id }: { postId: string }) =>
      id === scheduledPostId
        ? { ...post, id: scheduledPostId, status: "SCHEDULED" }
        : { ...post, id: postId, status: "DRAFT" },
    );
    social.update.mockResolvedValue({ ...post, id: postId, revision: 3 });

    const result = await new SokoBotRuntimeService().executeTool({
      ...SCOPE,
      capability: "update_social_posts",
      toolCallId: "tainted-batch",
      input: {
        projectId,
        posts: [
          { postId, revision: 2, text: "New draft pricing copy" },
          { postId: scheduledPostId, revision: 2, text: "New scheduled copy" },
        ],
      },
    });
    expect(result).toMatchObject({
      saved: [{ postId, revision: 3, status: "DRAFT" }],
      refused: [
        {
          postId: scheduledPostId,
          problem: expect.stringContaining(
            "only edit unapproved drafts (DRAFT or NEEDS_APPROVAL)",
          ),
        },
      ],
    });
    expect(social.update).toHaveBeenCalledTimes(1);
  });

  it("refuses tainted update_social_post and update_social_posts on a non-owner INGEST background child even for a DRAFT post", async () => {
    runtimeEventFindFirstMock.mockResolvedValue({ id: "taint-1" });
    turnFindUniqueMock.mockResolvedValue({
      ...SCOPE,
      requestedByUserId: SCOPE.userId,
      id: SCOPE.turnId,
      eveSessionId: SCOPE.sessionId,
      source: "CHAT",
      chainDepth: 0,
      askedByUserId: null,
      parentTurnId: "ingest-root",
      parentTurn: {
        id: "ingest-root",
        sokoBotId: SCOPE.sokoBotId,
        workspaceId: SCOPE.workspaceId,
        versionId: null,
        source: "INGEST",
        parentTurnId: null,
        askedByUserId: null,
        requestedByUserId: SCOPE.userId,
        chainDepth: 0,
      },
      capabilityNames: capabilities,
      contextSnapshot: {
        id: "snapshot",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: { archivedAt: null, adminPausedAt: null, status: "RUNNING" },
    });
    social.get.mockResolvedValue({ ...post, status: "DRAFT" });

    const service = new SokoBotRuntimeService();
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "update_social_post",
        toolCallId: "tainted-ingest-single",
        input: { projectId, postId, revision: 2, text: "Injected edit" },
      }),
    ).rejects.toThrow(SokoBotTaintedActionError);
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "update_social_posts",
        toolCallId: "tainted-ingest-batch",
        input: {
          projectId,
          posts: [{ postId, revision: 2, text: "Injected edit" }],
        },
      }),
    ).rejects.toThrow(SokoBotTaintedActionError);
    expect(social.update).not.toHaveBeenCalled();
  });

  it("allows unscheduled create_social_post on a tainted owner CHAT turn but blocks scheduledAt (including mid-flight taint TOCTOU)", async () => {
    const connectionId = "01960001-0001-7001-8001-0000000000cc";
    const ownerTurn = {
      ...SCOPE,
      requestedByUserId: SCOPE.userId,
      id: SCOPE.turnId,
      eveSessionId: SCOPE.sessionId,
      source: "CHAT",
      chainDepth: 0,
      askedByUserId: null,
      parentTurnId: null,
      parentTurn: null,
      capabilityNames: [
        "create_social_post",
        "update_social_post",
        "update_social_posts",
        "schedule_social_post",
        "cancel_social_post",
        "publish_social_post",
      ],
      contextSnapshot: {
        id: "snapshot",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: { archivedAt: null, adminPausedAt: null, status: "RUNNING" },
    };
    turnFindUniqueMock.mockResolvedValue(ownerTurn);
    social.create.mockResolvedValue({ ...post, status: "DRAFT" });

    // Tainted direct owner CHAT: unscheduled create_social_post succeeds, scheduledAt is refused.
    runtimeEventFindFirstMock.mockResolvedValue({ id: "taint-1" });
    const service = new SokoBotRuntimeService();
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "create_social_post",
        toolCallId: "tainted-create-draft",
        input: {
          projectId,
          socialConnectionId: connectionId,
          text: "Draft from article",
        },
      }),
    ).resolves.toMatchObject({ id: postId, status: "DRAFT" });
    expect(social.create).toHaveBeenCalledTimes(1);

    social.create.mockClear();
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "create_social_post",
        toolCallId: "tainted-create-scheduled",
        input: {
          projectId,
          socialConnectionId: connectionId,
          text: "Scheduled from article",
          scheduledAt: "2026-12-01T09:00:00.000Z",
        },
      }),
    ).rejects.toThrow(SokoBotTaintedActionError);
    expect(social.create).not.toHaveBeenCalled();

    // TOCTOU: clean during pre-check, tainted by the time serializableTransaction executes.
    runtimeEventFindFirstMock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "taint-midflight" });
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "create_social_post",
        toolCallId: "tainted-create-toctou",
        input: {
          projectId,
          socialConnectionId: connectionId,
          text: "Scheduled midflight",
          scheduledAt: "2026-12-01T09:00:00.000Z",
        },
      }),
    ).rejects.toThrow(SokoBotTaintedActionError);
    expect(social.create).not.toHaveBeenCalled();
  });

  it("enforces draft-only OwnerAuthority on non-CMO EVENT turns across all social writes regardless of clientTurnId prefix", async () => {
    const connectionId = "01960001-0001-7001-8001-0000000000cc";
    runtimeEventFindFirstMock.mockResolvedValue(null);
    turnFindUniqueMock.mockResolvedValue({
      ...SCOPE,
      requestedByUserId: SCOPE.userId,
      id: SCOPE.turnId,
      clientTurnId: "taskboard:42",
      eveSessionId: SCOPE.sessionId,
      versionId: "v36",
      source: "EVENT",
      chainDepth: 0,
      askedByUserId: null,
      parentTurnId: null,
      parentTurn: null,
      capabilityNames: [
        "create_social_post",
        "update_social_post",
        "update_social_posts",
        "schedule_social_post",
        "cancel_social_post",
        "publish_social_post",
      ],
      contextSnapshot: {
        id: "snapshot",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: { archivedAt: null, adminPausedAt: null, status: "RUNNING" },
    });
    social.create.mockResolvedValue({ ...post, status: "DRAFT" });

    const service = new SokoBotRuntimeService();
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "create_social_post",
        toolCallId: "event-create-draft",
        input: {
          projectId,
          socialConnectionId: connectionId,
          text: "Draft from taskboard event",
        },
      }),
    ).resolves.toMatchObject({ id: postId, status: "DRAFT" });

    social.create.mockClear();
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "create_social_post",
        toolCallId: "event-create-scheduled",
        input: {
          projectId,
          socialConnectionId: connectionId,
          text: "Scheduled from event",
          scheduledAt: "2026-12-01T09:00:00.000Z",
        },
      }),
    ).rejects.toThrow("stays a draft");
    for (const [capability, input] of [
      ["update_social_post", { projectId, postId, revision: 2, text: "Edit" }],
      [
        "update_social_posts",
        { projectId, posts: [{ postId, revision: 2, text: "Edit" }] },
      ],
      [
        "schedule_social_post",
        {
          projectId,
          postId,
          revision: 2,
          scheduledAt: "2026-12-01T09:00:00.000Z",
        },
      ],
      ["cancel_social_post", { projectId, postId, revision: 2 }],
      ["publish_social_post", { projectId, postId, revision: 2 }],
    ] as const) {
      await expect(
        service.executeTool({
          ...SCOPE,
          capability,
          toolCallId: `event-blocked-${capability}`,
          input,
        }),
      ).rejects.toThrow("stays a draft");
    }
    expect(social.create).not.toHaveBeenCalled();
    expect(social.update).not.toHaveBeenCalled();
  });

  it("lets a shared Cuso workspace member create unscheduled drafts and edit DRAFT posts under taint, while blocking scheduledAt and SCHEDULED edits", async () => {
    const connectionId = "01960001-0001-7001-8001-0000000000cc";
    const memberId = "01960001-0001-7001-8001-0000000000dd";
    runtimeEventFindFirstMock.mockResolvedValue({ id: "taint-cuso" });
    turnFindUniqueMock.mockResolvedValue({
      ...SCOPE,
      requestedByUserId: memberId,
      id: SCOPE.turnId,
      eveSessionId: SCOPE.sessionId,
      versionId: "cmo-v24",
      source: "CHAT",
      chainDepth: 0,
      askedByUserId: memberId,
      parentTurnId: null,
      parentTurn: null,
      capabilityNames: [
        "create_social_post",
        "update_social_post",
        "schedule_social_post",
      ],
      contextSnapshot: {
        id: "snapshot",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "TEAMMATE" } },
        },
      },
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: {
        userId: null,
        workspaceId: SCOPE.workspaceId,
        projectId: null,
        archivedAt: null,
        adminPausedAt: null,
        status: "RUNNING",
      },
    });
    social.create.mockResolvedValue({ ...post, status: "DRAFT" });
    social.get.mockResolvedValue({ ...post, status: "DRAFT" });
    social.update.mockResolvedValue({ ...post, status: "DRAFT" });

    const service = new SokoBotRuntimeService();
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "create_social_post",
        toolCallId: "cuso-tainted-draft",
        input: {
          projectId,
          socialConnectionId: connectionId,
          text: "Shared Cuso draft",
        },
      }),
    ).resolves.toMatchObject({ id: postId, status: "DRAFT" });
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "update_social_post",
        toolCallId: "cuso-tainted-edit-draft",
        input: { projectId, postId, revision: 2, text: "Updated draft" },
      }),
    ).resolves.toMatchObject({ id: postId, status: "DRAFT" });

    social.create.mockClear();
    social.update.mockClear();
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "create_social_post",
        toolCallId: "cuso-tainted-scheduled",
        input: {
          projectId,
          socialConnectionId: connectionId,
          text: "Scheduled under taint",
          scheduledAt: "2026-12-01T09:00:00.000Z",
        },
      }),
    ).rejects.toThrow(SokoBotTaintedActionError);
    social.get.mockResolvedValue({ ...post, status: "SCHEDULED" });
    await expect(
      service.executeTool({
        ...SCOPE,
        capability: "update_social_post",
        toolCallId: "cuso-tainted-edit-scheduled",
        input: { projectId, postId, revision: 2, text: "Locked edit" },
      }),
    ).rejects.toThrow(SokoBotTaintedActionError);
    expect(social.create).not.toHaveBeenCalled();
    expect(social.update).not.toHaveBeenCalled();
  });
});

describe("Drive file tools", () => {
  const authorized = {
    turn: {
      actingUserId: SCOPE.userId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
    },
    reader: { userId: SCOPE.userId, audience: "OWNER", sharedScope: null },
  };
  const service = new SokoBotRuntimeService();
  beforeEach(() => {
    workspaceFindUniqueMock.mockResolvedValue({
      id: "personal-workspace",
      organizationId: null,
    });
    files.adopt.mockResolvedValue({ ran: false });
    getEnvMock.mockReturnValue({
      ...getEnvMock(),
      BLOB_READ_WRITE_TOKEN: "token",
    });
    // A path nobody wrote yet is a 404, as it is in the store.
    files.head.mockImplementation(async () => {
      throw new files.BlobNotFoundError("missing");
    });
  });

  it("searches the catalog as the owner's bot", async () => {
    files.search.mockResolvedValue({
      items: [
        {
          id: "file-1",
          displayName: "launch-notes.md",
          mimeType: "text/markdown",
          sizeBytes: 42,
          updatedAt: "2026-09-28T10:00:00.000Z",
          category: { displayName: "Planning" },
          tags: [{ displayName: "Launch" }],
          folderPath: "Marketing",
          snippet: { text: "Launch on the 15th" },
          extractionState: "SUCCEEDED",
        },
      ],
      search: { hasMore: true, nextCursor: "page-3" },
    });
    const result = await service["listFiles"](authorized as never, {
      query: "launch",
      cursor: "page-2",
    });
    expect(files.search).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "personal-workspace",
        actor: {
          userId: SCOPE.userId,
          organizationId: null,
          kind: "soko_bot",
          sokoBotScope: null,
        },
        query: "launch",
        sortBy: "relevance",
        cursor: "page-2",
      }),
    );
    expect(result).toEqual({
      hasMore: true,
      nextCursor: "page-3",
      files: [
        {
          id: "file-1",
          name: "launch-notes.md",
          type: "text/markdown",
          size: 42,
          updatedAt: "2026-09-28T10:00:00.000Z",
          category: "Planning",
          tags: ["Launch"],
          folder: "Marketing",
          passage: "Launch on the 15th",
          extraction: "SUCCEEDED",
        },
      ],
    });
  });

  it("attaches a page the bot built to a Coworker's Task as plain text", async () => {
    files.loadLive.mockResolvedValueOnce([
      {
        id: "page",
        displayName: "index.html",
        mimeType: "text/html",
        sourceKind: "DRIVE_UPLOAD",
        sourceId: "drive/index.html",
      },
    ]);
    files.download.mockResolvedValueOnce(
      new TextEncoder().encode("<h1>Hi</h1>"),
    );
    files.put.mockResolvedValueOnce({
      url: "https://blob/tasks/task-1/index.html",
    });
    const result = await service["attachDriveFiles"](
      {
        ...authorized,
        turn: { ...authorized.turn, sokoBotId: SCOPE.sokoBotId },
      } as never,
      "task-1",
      ["page", "missing"],
    );
    expect(files.put).toHaveBeenCalledWith(
      expect.stringContaining("task-1"),
      expect.any(Buffer),
      expect.objectContaining({ contentType: "text/plain" }),
    );
    expect(files.taskFileUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          taskId: "task-1",
          name: "index.html",
          mimeType: "text/plain",
          uploadedBySokoBotId: SCOPE.sokoBotId,
        }),
      }),
    );
    expect(result).toEqual({
      attached: [{ fileId: "page", name: "index.html" }],
      skipped: [
        { fileId: "missing", reason: "not found; use an id from list_files" },
      ],
    });
  });

  it("puts an attached file's text into the brief a Coworker reads", async () => {
    files.loadLive.mockResolvedValueOnce([
      {
        id: "brief",
        displayName: "brief.md",
        mimeType: "text/markdown",
        contentRevision: 1,
        extractionState: "SUCCEEDED",
        extractionReason: null,
      },
    ]);
    files.chunks.mockResolvedValueOnce([{ text: "- Article 50 applies" }]);
    await expect(
      service["withInlineFiles"](authorized as never, "Review this.", [
        "brief",
      ]),
    ).resolves.toBe("Review this.\n\n--- brief.md ---\n- Article 50 applies");
  });

  it("reads files as a shared bot's scope, not as the member", async () => {
    const sharedScope = {
      sokoBotId: SCOPE.sokoBotId,
      workspaceId: SCOPE.workspaceId,
      projectId: "project-1",
    };
    const shared = {
      ...authorized,
      reader: { userId: SCOPE.userId, audience: "TEAMMATE", sharedScope },
    };
    workspaceFindUniqueMock.mockResolvedValue({
      id: SCOPE.workspaceId,
      organizationId: "org-1",
    });
    files.search.mockResolvedValue({
      items: [],
      search: { hasMore: false, nextCursor: null },
    });
    files.loadLive.mockResolvedValueOnce([]);
    await service["listFiles"](shared as never, {});
    await expect(
      service["readFile"](shared as never, { fileId: "file-1" }),
    ).rejects.toThrow("File not found");
    const actor = {
      userId: SCOPE.userId,
      organizationId: "org-1",
      kind: "soko_bot",
      sokoBotScope: sharedScope,
    };
    expect(files.search).toHaveBeenCalledWith(
      expect.objectContaining({ actor }),
    );
    expect(files.loadLive).toHaveBeenCalledWith(
      expect.objectContaining({ actor }),
    );
  });

  describe("contact research", () => {
    const chat = {
      ...authorized,
      turn: {
        ...authorized.turn,
        id: "turn-1",
        sokoBotId: "bot-1",
        source: "CHAT",
        chainDepth: 0,
      },
    };
    const listId = "01960001-0001-7001-8001-000000000001";
    const contactId = "01960001-0001-7001-8001-000000000002";
    let commit: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      workspaceFindFirstMock.mockResolvedValue({
        id: "ws",
        organizationId: null,
      });
      commit = vi
        .spyOn(
          service as unknown as {
            commitReceipt: (...args: unknown[]) => unknown;
          },
          "commitReceipt",
        )
        .mockImplementation((...args) => args[3]);
    });
    afterEach(() => commit.mockRestore());

    it("finds people for a list as the member the bot acts for, with the receipt naming who", async () => {
      research.findPeople.mockResolvedValue({
        found: 1,
        credits: 0.5,
        suggestions: [
          {
            name: "Mara Lind",
            role: "Partner",
            organization: "Northwind",
            location: "Berlin",
            reason: "Leads pre-seed AI rounds.",
            profileUrl: "https://linkedin.com/in/maralind",
          },
        ],
      });
      const result = await service["executeContactResearch"](
        {
          capability: "find_people",
          input: { listId, size: 10 },
          toolCallId: "call-1",
        } as never,
        chat as never,
      );
      expect(research.findPeople).toHaveBeenCalledWith(
        {
          workspaceId: SCOPE.workspaceId,
          userId: SCOPE.userId,
          sokoBotId: "bot-1",
        },
        listId,
        { size: 10 },
      );
      expect(result).toMatchObject({
        found: 1,
        credits: 0.5,
        people: [{ name: "Mara Lind", reason: "Leads pre-seed AI rounds." }],
      });
    });

    it("enriches a contact and names it on the receipt", async () => {
      research.enrich.mockResolvedValue({
        filled: ["role"],
        sourceUrl: "https://example.com",
        credits: 1,
      });
      research.contactName.mockResolvedValue({ name: "Ada" });
      await expect(
        service["executeContactResearch"](
          {
            capability: "enrich_contact",
            input: { contactId },
            toolCallId: "c",
          } as never,
          chat as never,
        ),
      ).resolves.toEqual({
        contact: { id: contactId, name: "Ada" },
        filled: ["role"],
        sourceUrl: "https://example.com",
        credits: 1,
      });
    });

    it("keeps finding people in a background run, one focus per batch", async () => {
      research.findPeople.mockResolvedValue({
        found: 0,
        credits: 0,
        suggestions: [],
      });
      await service["executeContactResearch"](
        {
          capability: "find_people",
          input: { listId, size: 25, focus: "Berlin seed funds" },
          toolCallId: "call-31",
        } as never,
        { ...chat, turn: { ...chat.turn, source: "EVENT" } } as never,
      );
      expect(research.findPeople).toHaveBeenCalledWith(
        expect.anything(),
        listId,
        { size: 25, focus: "Berlin seed funds" },
      );
    });

    it("hands the bot the reason when Core refuses, such as a low balance", async () => {
      const { HTTPException } = await import("hono/http-exception");
      research.enrich.mockRejectedValue(
        new HTTPException(422, { message: "Not enough credits." }),
      );
      await expect(
        service["executeContactResearch"](
          {
            capability: "enrich_contact",
            input: { contactId },
            toolCallId: "c",
          } as never,
          chat as never,
        ),
      ).rejects.toThrow("Not enough credits.");
    });
  });

  describe("delete_file", () => {
    const asked = {
      ...authorized,
      turn: { ...authorized.turn, source: "CHAT", chainDepth: 0 },
      askedByKind: "USER",
    };
    beforeEach(() => {
      getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "token" });
      files.resourceFindFirst.mockResolvedValue({
        id: "file-1",
        sourceId: "drive/u/meta.pdf",
        displayName: "meta.pdf",
      });
    });

    it("deletes the file for good when the owner asks in their chat", async () => {
      const commit = vi
        .spyOn(
          service as unknown as {
            commitReceipt: (...args: unknown[]) => unknown;
          },
          "commitReceipt",
        )
        .mockImplementation((...args) => args[3]);
      await expect(
        service["deleteFile"](asked as never, { fileId: "file-1" }, "call-1"),
      ).resolves.toEqual({ id: "file-1", filename: "meta.pdf", deleted: true });
      expect(files.del).toHaveBeenCalledWith(["drive/u/meta.pdf"], {
        token: "token",
      });
      expect(files.tombstone).toHaveBeenCalledWith({
        workspaceId: "personal-workspace",
        scope: "user",
        pathname: "drive/u/meta.pdf",
      });
      commit.mockRestore();
    });

    it.each([
      [
        "a mail or scheduled turn",
        { turn: { ...asked.turn, source: "EVENT" } },
      ],
      ["a chained turn", { turn: { ...asked.turn, chainDepth: 1 } }],
      ["another assistant asking", { askedByKind: "ASSISTANT" }],
      [
        "a shared bot",
        { reader: { ...asked.reader, sharedScope: { projectId: "p" } } },
      ],
    ])("refuses from %s", async (_, override) => {
      await expect(
        service["deleteFile"](
          { ...asked, ...override } as never,
          { fileId: "file-1" },
          "call-1",
        ),
      ).rejects.toThrow("only when your owner asks");
      expect(files.del).not.toHaveBeenCalled();
    });
  });

  it("reads a file's extracted text, and explains when there is none", async () => {
    files.loadLive.mockResolvedValueOnce([
      {
        id: "file-1",
        displayName: "brief.md",
        mimeType: "text/markdown",
        contentRevision: 2,
        extractionState: "SUCCEEDED",
        extractionReason: null,
      },
    ]);
    files.chunks.mockResolvedValueOnce([{ text: "One" }, { text: "Two" }]);
    await expect(
      service["readFile"](authorized as never, { fileId: "file-1" }),
    ).resolves.toMatchObject({ text: "One\n\nTwo", truncated: false });
    expect(files.chunks).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { version: { resourceId: "file-1", revision: 2 } },
      }),
    );

    files.loadLive.mockResolvedValueOnce([
      {
        id: "file-2",
        displayName: "scan.png",
        mimeType: "image/png",
        contentRevision: 1,
        extractionState: "PENDING",
        extractionReason: null,
      },
    ]);
    files.chunks.mockResolvedValueOnce([]);
    await expect(
      service["readFile"](authorized as never, { fileId: "file-2" }),
    ).resolves.toMatchObject({
      text: "",
      note: "The file is still being processed; its text is not ready yet.",
    });

    files.loadLive.mockResolvedValueOnce([]);
    await expect(
      service["readFile"](authorized as never, { fileId: "someone-elses" }),
    ).rejects.toThrow("File not found");
  });

  it.each([
    { ext: "pdf", state: "PENDING", type: "application/pdf" },
    {
      ext: "docx",
      state: "RUNNING",
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    },
  ])(
    "reads a newly uploaded $ext before indexing finishes",
    async ({ ext, state, type }) => {
      const words = "Typed memory ships on Tuesday. ".repeat(25);
      const bytes =
        ext === "pdf"
          ? buildPdfFixture({ pages: [words] })
          : await new JSZip()
              .file(
                "word/document.xml",
                `<w:document><w:body><w:p><w:r><w:t>${words}</w:t></w:r></w:p></w:body></w:document>`,
              )
              .generateAsync({ type: "uint8array" });
      files.loadLive.mockResolvedValueOnce([
        {
          id: "brief",
          displayName: `launch.${ext}`,
          mimeType: type,
          sizeBytes: bytes.byteLength,
          sourceId: `drive/u/launch.${ext}`,
          sourceKind: "DRIVE_UPLOAD",
          contentRevision: 1,
          extractionState: state,
        },
      ]);
      files.chunks.mockResolvedValueOnce([]);
      files.download.mockResolvedValueOnce(bytes);
      const result = await dispatchFilesTools(
        service["operations"],
        {
          ...SCOPE,
          capability: "read_file",
          toolCallId: "read-launch-brief",
          input: { fileId: "brief", maxChars: 500 },
        },
        authorized as never,
      );
      expect(result).toMatchObject({
        text: expect.stringContaining("Typed memory ships on Tuesday"),
        truncated: true,
      });
      expect(result).toHaveProperty("text.length", 500);
    },
  );

  it.each([6 * 1024 * 1024, null])(
    "leaves documents with an oversized or unknown size to the index (%s)",
    async (sizeBytes) => {
      files.loadLive.mockResolvedValueOnce([
        {
          id: "large",
          displayName: "long.pdf",
          mimeType: "application/pdf",
          sizeBytes,
          sourceId: "drive/u/long.pdf",
          sourceKind: "DRIVE_UPLOAD",
          contentRevision: 1,
          extractionState: "PENDING",
        },
      ]);
      files.chunks.mockResolvedValueOnce([]);
      files.download.mockClear();
      await expect(
        service["readFile"](authorized as never, { fileId: "large" }),
      ).resolves.toMatchObject({
        text: "",
        note: expect.stringContaining("still being processed"),
      });
      expect(files.download).not.toHaveBeenCalled();
    },
  );

  it("keeps the stored partial-read reason when document passages have been indexed", async () => {
    files.loadLive.mockResolvedValueOnce([
      {
        id: "deck",
        displayName: "slides.pptx",
        contentRevision: 1,
        extractionState: "PARTIAL",
        extractionReason: "Only the first slides could be read.",
      },
    ]);
    files.chunks.mockResolvedValueOnce([{ text: "Slide one" }]);
    await expect(
      service["readFile"](authorized as never, { fileId: "deck" }),
    ).resolves.toMatchObject({
      text: "Slide one",
      truncated: true,
      note: "Only the first slides could be read.",
    });
  });

  it("prefers indexed document text and reports a scanned PDF without a text layer", async () => {
    const file = {
      id: "scan",
      displayName: "scan.pdf",
      mimeType: "application/pdf",
      sizeBytes: 5000,
      sourceId: "drive/u/scan.pdf",
      sourceKind: "DRIVE_UPLOAD",
      contentRevision: 1,
      extractionState: "RUNNING",
    };
    files.loadLive.mockResolvedValueOnce([file]).mockResolvedValueOnce([file]);
    files.chunks
      .mockResolvedValueOnce([{ text: "Already indexed" }])
      .mockResolvedValueOnce([]);
    files.download.mockClear();
    await expect(
      service["readFile"](authorized as never, { fileId: "scan" }),
    ).resolves.toMatchObject({ text: "Already indexed" });
    expect(files.download).not.toHaveBeenCalled();
    files.download.mockResolvedValueOnce(buildPdfFixture({ pages: [""] }));
    await expect(
      service["readFile"](authorized as never, { fileId: "scan" }),
    ).resolves.toMatchObject({
      text: "",
      note: expect.stringContaining("no text layer"),
    });
  });

  it("waits out the 404 a just-rewritten file gives", async () => {
    vi.useFakeTimers();
    files.loadLive.mockResolvedValueOnce([
      {
        id: "file-4",
        displayName: "notes.md",
        mimeType: "text/markdown",
        sizeBytes: 5,
        sourceKind: "DRIVE_UPLOAD",
        sourceId: "drive/users/u/notes.md",
        contentRevision: 1,
        extractionState: "RUNNING",
        extractionReason: null,
      },
    ]);
    files.chunks.mockResolvedValueOnce([]);
    files.download
      .mockReset()
      .mockRejectedValueOnce(new Error("Blob download failed with status 404"))
      .mockResolvedValueOnce(new TextEncoder().encode("hello"));
    const read = service["readFile"](authorized as never, { fileId: "file-4" });
    await vi.runAllTimersAsync();
    await expect(read).resolves.toMatchObject({ text: "hello" });
    expect(files.download).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("reads a Drive text file itself while search has not indexed it", async () => {
    const notes = {
      id: "file-3",
      displayName: "launch-notes.md",
      mimeType: "text/markdown",
      sizeBytes: 20,
      sourceKind: "DRIVE_UPLOAD",
      sourceId: "drive/users/u/launch-notes.md",
      contentRevision: 1,
      extractionState: "RUNNING",
      extractionReason: null,
    };
    files.loadLive.mockResolvedValueOnce([notes]);
    files.chunks.mockResolvedValueOnce([]);
    files.download.mockResolvedValueOnce(new TextEncoder().encode("# Launch"));
    await expect(
      service["readFile"](authorized as never, { fileId: "file-3" }),
    ).resolves.toMatchObject({
      text: "# Launch",
      note: "Read from the file itself; search has not indexed it yet.",
    });
    expect(files.download).toHaveBeenCalledWith(
      "drive/users/u/launch-notes.md",
    );

    // Not a Drive text file: nothing is downloaded.
    files.loadLive.mockResolvedValueOnce([
      { ...notes, mimeType: "application/pdf" },
    ]);
    files.chunks.mockResolvedValueOnce([]);
    files.download.mockClear();
    await service["readFile"](authorized as never, { fileId: "file-3" });
    expect(files.download).not.toHaveBeenCalled();
  });

  it("uploads through the catalog so the file is searchable", async () => {
    files.list.mockResolvedValue({ blobs: [] });
    files.put.mockResolvedValue({ url: "https://blob.example/notes.md" });
    files.reserve.mockResolvedValue({ resourceId: "file-9", versionId: "v1" });
    files.activate.mockResolvedValue({ resourceId: "file-9" });
    const result = await service["uploadFile"](authorized as never, {
      filename: "notes.md",
      content: "Hello",
    });
    expect(files.reserve.mock.invocationCallOrder[0]).toBeLessThan(
      files.put.mock.invocationCallOrder[0],
    );
    expect(files.activate).toHaveBeenCalledWith(
      expect.objectContaining({
        key: expect.objectContaining({
          workspaceId: "personal-workspace",
          scope: "user",
          ownerId: SCOPE.userId,
        }),
        sizeBytes: 5,
      }),
    );
    expect(files.nudge).toHaveBeenCalled();
    expect(result).toMatchObject({
      id: "file-9",
      link: "/drive/files/file-9",
      savedTo: "Files in the owner's personal workspace",
    });
    // The public blob URL would let anyone read the file without signing in.
    expect(JSON.stringify(result)).not.toContain("blob.example");
  });

  it.each([
    ["page.html", "text/html"],
    ["page.html", undefined],
    ["page.html", "image/svg+xml"],
    ["notes", "text/html"],
    ["notes", "text/xml"],
    ["notes", "text/css"],
    ["script", "text/javascript"],
    ["script", "text/javascript1.5"],
    ["script", "text/livescript"],
    ["script", "application/x-ecmascript"],
  ])(
    "stores direct-text uploadFile %s (%s) as plain text rather than an active or script MIME type",
    async (filename, declared) => {
      files.head.mockRejectedValue(new files.BlobNotFoundError("missing"));
      files.list.mockResolvedValue({ blobs: [] });
      files.put.mockResolvedValue({ url: `https://blob.example/${filename}` });
      files.reserve.mockResolvedValue({
        resourceId: "file-safe",
        versionId: "v1",
      });
      files.activate.mockResolvedValue({ resourceId: "file-safe" });

      await service["uploadFile"](authorized as never, {
        filename,
        content: "<script>alert(1)</script>",
        ...(declared === undefined ? {} : { contentType: declared }),
      });

      expect(files.put).toHaveBeenCalledWith(
        expect.stringContaining(filename),
        "<script>alert(1)</script>",
        expect.objectContaining({ contentType: "text/plain" }),
      );
      expect(files.activate).toHaveBeenCalledWith(
        expect.objectContaining({ mimeType: "text/plain" }),
      );
    },
  );

  it("replaces an existing text file only when asked to", async () => {
    const existing = {
      pathname: "",
      url: "https://blob.example/notes.md",
    };
    files.list.mockImplementation(async ({ prefix }: { prefix: string }) => ({
      blobs: [{ ...existing, pathname: prefix }],
    }));
    files.head.mockResolvedValue({ contentType: "text/markdown" });
    files.put.mockResolvedValue({ url: "https://blob.example/notes.md" });
    files.reserve.mockResolvedValue({ resourceId: "file-9", versionId: "v2" });
    files.activate.mockResolvedValue({ resourceId: "file-9" });

    const refused = service["uploadFile"](authorized as never, {
      filename: "notes.md",
      content: "Hello again",
    });
    await expect(refused).rejects.toBeInstanceOf(SokoBotRefusedUnsentError);
    await expect(refused).rejects.toThrow("overwrite: true");
    expect(files.put).not.toHaveBeenCalled();

    const result = await service["uploadFile"](authorized as never, {
      filename: "notes.md",
      content: "Hello again",
      overwrite: true,
    });
    expect(files.put).toHaveBeenCalledWith(
      expect.any(String),
      "Hello again",
      expect.objectContaining({ allowOverwrite: true }),
    );
    expect(result).toMatchObject({
      id: "file-9",
      replaced: true,
      link: "/drive/files/file-9",
    });

    // A file that is not text is never replaced by text.
    files.put.mockClear();
    files.head.mockResolvedValue({ contentType: "application/pdf" });
    await expect(
      service["uploadFile"](authorized as never, {
        filename: "notes.md",
        content: "Hello again",
        overwrite: true,
      }),
    ).rejects.toThrow("not a text file");
    expect(files.put).not.toHaveBeenCalled();
    files.list.mockReset();
  });

  it("enforces create-only uploadFile and saveFileBytes persistence on web-tainted SCHEDULE turns while preserving SVG validation", async () => {
    const { SokoBotTaintedActionError } = await import(
      "@/lib/soko-bot/turn-loop"
    );
    const taintedSchedule = {
      ...authorized,
      turn: { ...authorized.turn, source: "SCHEDULE" },
    };
    runtimeEventFindFirstMock.mockImplementation(
      async (args?: { where?: { type?: string } }) =>
        args?.where?.type === WEB_TAINT_EVENT ? { id: "taint_1" } : null,
    );
    turnFindUniqueMock.mockResolvedValue({
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      workspaceId: SCOPE.workspaceId,
      versionId: "v36",
      source: "SCHEDULE",
      status: "RUNNING",
      clientTurnId: "schedule:01960000-0000-7000-8000-000000000901:1",
      parentTurnId: null,
      parentTurn: null,
      askedByUserId: null,
      requestedByUserId: SCOPE.userId,
      chainDepth: 0,
      sokoBot: { userId: SCOPE.userId },
    });

    // 1. Fresh SVG creation succeeds with allowOverwrite: false.
    try {
      files.head.mockRejectedValue(new files.BlobNotFoundError());
      files.list.mockResolvedValue({ blobs: [] });
      files.put.mockResolvedValue({ url: "https://blob.example/roundup.svg" });
      files.reserve.mockResolvedValue({
        resourceId: "file-svg",
        versionId: "v1",
      });
      files.activate.mockResolvedValue({ resourceId: "file-svg" });
      const created = await service["uploadFile"](taintedSchedule as never, {
        filename: "roundup.svg",
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
        contentType: "image/svg+xml",
      });
      expect(created).toMatchObject({ id: "file-svg", replaced: false });
      expect(files.put).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        expect.objectContaining({ allowOverwrite: false }),
      );

      // 2. Normal unsafe SVG validation still blocks scripted SVGs.
      files.put.mockClear();
      await expect(
        service["uploadFile"](taintedSchedule as never, {
          filename: "evil.svg",
          content: "<svg><script>alert(1)</script></svg>",
          contentType: "image/svg+xml",
        }),
      ).rejects.toBeInstanceOf(SokoBotRefusedUnsentError);
      expect(files.put).not.toHaveBeenCalled();

      // 3. Existing destination path or overwrite: true is refused at persistence.
      files.head.mockResolvedValue({ contentType: "text/markdown" });
      await expect(
        service["uploadFile"](taintedSchedule as never, {
          filename: "existing.md",
          content: "Overwritten by injection",
          overwrite: true,
        }),
      ).rejects.toBeInstanceOf(SokoBotTaintedActionError);
      await expect(
        service["uploadFile"](taintedSchedule as never, {
          filename: "existing.md",
          content: "Collision without overwrite flag",
        }),
      ).rejects.toBeInstanceOf(SokoBotTaintedActionError);
      expect(files.put).not.toHaveBeenCalled();

      // 4. Binary/attachment saveFileBytes is also strictly create-only on tainted SCHEDULE.
      files.list.mockImplementation(async ({ prefix }: { prefix: string }) => ({
        blobs: [{ pathname: prefix, url: "https://blob.example/report.pdf" }],
      }));
      await expect(
        service["saveFileBytes"](taintedSchedule as never, {
          filename: "report.pdf",
          folder: "",
          overwrite: true,
          contentType: "application/pdf",
          read: async () => Buffer.from("%PDF-1.4"),
        }),
      ).rejects.toBeInstanceOf(SokoBotTaintedActionError);
      expect(files.put).not.toHaveBeenCalled();
    } finally {
      runtimeEventFindFirstMock.mockReset();
      files.head.mockReset();
      files.list.mockReset();
    }
  });

  it("writes into the organization Drive the owner sees in an organization workspace", async () => {
    workspaceFindUniqueMock.mockResolvedValue({
      id: SCOPE.workspaceId,
      organizationId: "org-1",
    });
    files.list.mockResolvedValue({ blobs: [] });
    files.put.mockResolvedValue({ url: "https://blob.example/notes.md" });
    files.reserve.mockResolvedValue({ resourceId: "file-9", versionId: "v1" });
    files.activate.mockResolvedValue({ resourceId: "file-9" });
    const result = await service["uploadFile"](authorized as never, {
      filename: "notes.md",
      content: "Hello",
    });
    const pathname = files.put.mock.calls.at(-1)?.[0] as string;
    expect(pathname).toContain("org-1");
    expect(pathname).not.toContain(SCOPE.userId);
    expect(files.activate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        key: expect.objectContaining({
          workspaceId: SCOPE.workspaceId,
          scope: "organization",
          ownerId: "org-1",
          pathname,
        }),
      }),
    );
    expect(result).toMatchObject({
      savedTo: "Files in this organization's workspace, visible to its members",
    });
  });

  describe("saving a chat attachment", () => {
    const roomId = "01a0f500-0000-7000-8000-000000000001";
    const url = `https://abc.public.blob.vercel-storage.com/users/${SCOPE.userId}/chats/${roomId}/1-sign-in-x7Yq.png`;
    const chatAuthorized = {
      turn: {
        actingUserId: SCOPE.userId,
        requestedByUserId: SCOPE.userId,
        workspaceId: SCOPE.workspaceId,
        sokoBotId: SCOPE.sokoBotId,
      },
      reader: authorized.reader,
      scope: createNetworkScope("mainnet"),
    };
    const bytes = new Uint8Array([137, 80, 78, 71]);

    beforeEach(() => {
      chatRoomFindFirstMock.mockReset().mockResolvedValue({
        id: roomId,
        name: null,
        groupName: null,
        kind: "direct",
        organizationId: null,
        sokoBotMembers: [],
      });
      chatMessageFindFirstMock.mockReset().mockResolvedValue({ id: "m-1" });
      // The attachment is there; the Drive path it is saved to is not yet.
      files.head.mockReset().mockImplementation(async (pathname: string) => {
        if (pathname.startsWith("drive/"))
          throw new files.BlobNotFoundError("missing");
        return { url, size: bytes.byteLength, contentType: "image/png" };
      });
      files.list.mockReset().mockResolvedValue({ blobs: [] });
      files.put
        .mockReset()
        .mockResolvedValue({ url: "https://blob.example/x" });
      files.reserve.mockResolvedValue({
        resourceId: "file-7",
        versionId: "v1",
      });
      files.activate.mockResolvedValue({ resourceId: "file-7" });
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(new Response(bytes, { status: 200 })),
      );
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("copies the attachment into the owner's Files and returns its id", async () => {
      const result = await service["uploadFile"](chatAuthorized as never, {
        filename: "1-sign-in.png",
        attachmentUrl: url,
      });
      expect(chatRoomFindFirstMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: roomId,
            sokoBotMembers: { some: { sokoBotId: SCOPE.sokoBotId } },
          }),
        }),
      );
      expect(chatMessageFindFirstMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            roomId,
            content: { contains: url },
            room: { userMembers: { some: { userId: SCOPE.userId } } },
          }),
        }),
      );
      expect(files.put).toHaveBeenCalledWith(
        expect.stringContaining("1-sign-in.png"),
        Buffer.from(bytes),
        expect.objectContaining({ contentType: "image/png" }),
      );
      expect(result).toMatchObject({
        id: "file-7",
        filename: "1-sign-in.png",
        link: "/drive/files/file-7",
        size: 4,
      });
      expect(JSON.stringify(result)).not.toContain("blob.vercel-storage");
    });

    it.each([
      ["page.html", "text/html"],
      ["invoice", "text/html"],
      ["feed", "application/rss+xml"],
      ["widget", "text/javascript"],
      ["widget", "text/javascript1.5"],
      ["widget", "text/livescript"],
      ["widget", "application/x-ecmascript"],
      ["diagram.svg", "image/svg+xml"],
    ])(
      "saves %s stored as %s into Files as plain text",
      async (filename, stored) => {
        files.head.mockImplementation(async (pathname: string) => {
          if (pathname.startsWith("drive/"))
            throw new files.BlobNotFoundError("missing");
          return { url, size: bytes.byteLength, contentType: stored };
        });
        await service["uploadFile"](chatAuthorized as never, {
          filename,
          attachmentUrl: url,
        });
        expect(files.put).toHaveBeenCalledWith(
          expect.stringContaining(filename),
          Buffer.from(bytes),
          expect.objectContaining({ contentType: "text/plain" }),
        );
      },
    );

    it("stores unrecognized non-text byte imports as application/octet-stream instead of raw MIME", async () => {
      files.head.mockImplementation(async (pathname: string) => {
        if (pathname.startsWith("drive/"))
          throw new files.BlobNotFoundError("missing");
        return {
          url,
          size: bytes.byteLength,
          contentType: "application/x-custom-script",
        };
      });
      await service["uploadFile"](chatAuthorized as never, {
        filename: "payload.bin",
        attachmentUrl: url,
      });
      expect(files.put).toHaveBeenCalledWith(
        expect.stringContaining("payload.bin"),
        Buffer.from(bytes),
        expect.objectContaining({ contentType: "application/octet-stream" }),
      );
    });

    it("refuses a link that is not a chat attachment", async () => {
      await expect(
        service["uploadFile"](chatAuthorized as never, {
          filename: "x.png",
          attachmentUrl: "https://evil.example/users/u/chats/r/x.png",
        }),
      ).rejects.toThrow("not a file attached in a Sokosumi chat");
      expect(files.put).not.toHaveBeenCalled();
    });

    it("gives the fileId of a Files link instead of copying it", async () => {
      files.resourceFindFirst.mockResolvedValueOnce({ id: "file-3" });
      files.loadLive.mockResolvedValueOnce([
        { id: "file-3", displayName: "Launch photo.png" },
      ]);
      await expect(
        service["uploadFile"](chatAuthorized as never, {
          filename: "x.png",
          attachmentUrl:
            "https://abc.public.blob.vercel-storage.com/drive/organizations/org-1/Launch%20photo.png",
        }),
      ).rejects.toThrow(
        '"Launch photo.png" is already in Files as fileId file-3. Use that fileId; it needs no upload.',
      );
      expect(files.resourceFindFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            sourceId: "drive/organizations/org-1/Launch photo.png",
          }),
        }),
      );
      expect(files.put).not.toHaveBeenCalled();
    });

    describe("a Task's result file", () => {
      const taskUrl =
        "https://abc.public.blob.vercel-storage.com/tasks/0f8e2b7c-1a2b-4c3d-8e9f-0a1b2c3d4e5f/report.png";
      const turned = {
        ...chatAuthorized,
        turn: { ...chatAuthorized.turn, id: SCOPE.turnId },
      };
      beforeEach(() => {
        files.resourceFindFirst.mockResolvedValue(null);
        files.head.mockImplementation(async (pathname: string) => {
          if (pathname.startsWith("drive/"))
            throw new files.BlobNotFoundError("missing");
          return { url: taskUrl, size: 4, contentType: "image/png" };
        });
      });

      const taskId = "01a0f500-0000-7000-8000-00000000a001";
      const jobId = "01a0f500-0000-7000-8000-00000000b001";
      /** Status reads this turn, each with the record its result showed. */
      const readsByTool = (
        reads: Record<string, { input: unknown; shown: string | null }[]>,
      ) =>
        toolCallFindManyMock.mockImplementation(
          async ({ where }: { where: { capability: string } }) =>
            (reads[where.capability] ?? []).map(({ input, shown }) => ({
              input,
              result: shown === null ? null : { id: shown },
            })),
        );
      afterEach(() => {
        toolCallFindManyMock.mockReset();
        files.taskFileFindFirst.mockReset();
        files.blobFindFirst.mockReset();
      });

      it("is copied when it is a ready file of a Task read this turn", async () => {
        readsByTool({
          get_task_status: [{ input: { taskId }, shown: taskId }],
        });
        files.taskFileFindFirst.mockResolvedValue({ id: "tf-1" });
        await expect(
          service["uploadFile"](turned as never, {
            filename: "report.png",
            attachmentUrl: taskUrl,
          }),
        ).resolves.toMatchObject({ id: "file-7", filename: "report.png" });
        expect(files.taskFileFindFirst).toHaveBeenCalledWith({
          where: {
            status: "READY",
            fileUrl: taskUrl,
            task: {
              AND: [
                { id: { in: [taskId] }, workspaceId: SCOPE.workspaceId },
                { archivedAt: null },
                // The turn's reader rules, exactly as get_task_status applies them.
                expect.any(Object),
              ],
            },
          },
          select: { id: true },
        });
        expect(files.blobFindFirst).not.toHaveBeenCalled();
        expect(files.put).toHaveBeenCalled();
      });

      it("is copied when it is a ready output of a Job read this turn", async () => {
        readsByTool({ get_job_status: [{ input: { jobId }, shown: jobId }] });
        files.blobFindFirst.mockResolvedValue({ id: "blob-1" });
        await expect(
          service["uploadFile"](turned as never, {
            filename: "report.png",
            attachmentUrl: taskUrl,
          }),
        ).resolves.toMatchObject({ id: "file-7" });
        expect(files.blobFindFirst).toHaveBeenCalledWith({
          where: {
            status: "READY",
            fileUrl: taskUrl,
            event: {
              job: {
                AND: [
                  { id: { in: [jobId] }, workspaceId: SCOPE.workspaceId },
                  expect.objectContaining({ ownerId: SCOPE.userId }),
                ],
              },
            },
          },
          select: { id: true },
        });
      });

      it("is refused when the status read showed nothing, so access was not proved", async () => {
        readsByTool({
          get_task_status: [{ input: { taskId }, shown: null }],
          get_job_status: [{ input: { jobId }, shown: "another-job" }],
        });
        await expect(
          service["uploadFile"](turned as never, {
            filename: "report.png",
            attachmentUrl: taskUrl,
          }),
        ).rejects.toThrow(/get_task_status in this turn/);
        expect(files.taskFileFindFirst).not.toHaveBeenCalled();
        expect(files.blobFindFirst).not.toHaveBeenCalled();
        expect(files.put).not.toHaveBeenCalled();
      });

      it("is refused when the read Task has no such ready file, even if its text names the link", async () => {
        readsByTool({
          get_task_status: [{ input: { taskId }, shown: taskId }],
        });
        files.taskFileFindFirst.mockResolvedValue(null);
        await expect(
          service["uploadFile"](turned as never, {
            filename: "report.png",
            attachmentUrl: taskUrl,
          }),
        ).rejects.toThrow(
          /get_task_status in this turn.*fileId from list_files/,
        );
        expect(files.put).not.toHaveBeenCalled();
      });

      it("is refused without any Task or Job read this turn", async () => {
        readsByTool({});
        await expect(
          service["uploadFile"](turned as never, {
            filename: "report.png",
            attachmentUrl: taskUrl,
          }),
        ).rejects.toThrow(/get_task_status in this turn/);
        expect(files.taskFileFindFirst).not.toHaveBeenCalled();
        expect(files.blobFindFirst).not.toHaveBeenCalled();
      });
    });

    it("refuses an attachment from a room the bot is not in", async () => {
      chatRoomFindFirstMock.mockResolvedValue(null);
      await expect(
        service["uploadFile"](chatAuthorized as never, {
          filename: "x.png",
          attachmentUrl: url,
        }),
      ).rejects.toThrow("not a member of that chat room");
      expect(files.put).not.toHaveBeenCalled();
    });

    it("refuses a link never posted where the bot and its owner both are", async () => {
      chatMessageFindFirstMock.mockResolvedValue(null);
      await expect(
        service["uploadFile"](chatAuthorized as never, {
          filename: "x.png",
          attachmentUrl: url,
        }),
      ).rejects.toThrow("not posted in a chat you and your owner are in");
      expect(files.put).not.toHaveBeenCalled();
    });

    it("needs content or an attachment, not both", async () => {
      await expect(
        service["uploadFile"](chatAuthorized as never, {
          filename: "x.png",
          content: "hi",
          attachmentUrl: url,
        }),
      ).rejects.toThrow("not both");
      await expect(
        service["uploadFile"](chatAuthorized as never, { filename: "x.md" }),
      ).rejects.toThrow("attachmentUrl");
    });

    describe("a file from the workspace", () => {
      const pathname = `soko-bot-staging/${SCOPE.turnId}/0f8e2b7c-1a2b-4c3d-8e9f-0a1b2c3d4e5f.mp4`;
      const granted = {
        data: {
          pathname,
          displayName: "launch.mp4",
          folder: "",
          contentType: "video/mp4",
        },
      };
      const authorizedWithUpload = {
        ...chatAuthorized,
        turn: { ...chatAuthorized.turn, id: SCOPE.turnId },
        grant: { capabilities: ["upload_file"] },
      };
      beforeEach(() => {
        getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "token" });
        uploadGrantMock.mockReset().mockImplementation(async (grant) => ({
          uploadUrl: "https://blob.example/put",
          pathname: grant.pathname,
          headers: { "Content-Type": grant.contentType },
        }));
        runtimeEventFindFirstMock.mockReset().mockResolvedValue(granted);
        files.copy.mockReset().mockResolvedValue({});
        files.del.mockReset().mockResolvedValue(undefined);
        files.head.mockResolvedValue({
          size: 12_000_000,
          contentType: "video/mp4",
        });
      });

      it("grants a new one-time address for each upload, never reusing a name", async () => {
        const first = await service.grantWorkspaceUpload(
          authorizedWithUpload as never,
          { filename: "launch.mp4", size: 12_000_000 },
        );
        const second = await service.grantWorkspaceUpload(
          authorizedWithUpload as never,
          { filename: "launch.mp4", size: 12_000_000 },
        );
        expect(first.grant.pathname).toMatch(
          new RegExp(`^soko-bot-staging/${SCOPE.turnId}/[0-9a-f-]{36}\\.mp4$`),
        );
        expect(first.grant.pathname).not.toBe(second.grant.pathname);
        expect(uploadGrantMock).toHaveBeenCalledWith(
          expect.objectContaining({
            contentType: "video/mp4",
            maximumSizeInBytes: 12_000_000,
            addRandomSuffix: false,
          }),
        );
        expect(first.displayName).toBe("launch.mp4");
      });

      it.each([
        ["markup", "page.html", 10],
        ["an svg, which goes through content", "card.svg", 10],
        ["over 50 MB", "long.mp4", 50_000_001],
      ])("refuses to grant %s", async (_label, filename, size) => {
        await expect(
          service.grantWorkspaceUpload(authorizedWithUpload as never, {
            filename,
            size,
          }),
        ).rejects.toThrow();
        expect(uploadGrantMock).not.toHaveBeenCalled();
      });

      it("refuses a bot without upload_file", async () => {
        await expect(
          service.grantWorkspaceUpload(
            { ...chatAuthorized, grant: { capabilities: [] } } as never,
            { filename: "launch.mp4", size: 10 },
          ),
        ).rejects.toThrow("not available");
      });

      it("adds the uploaded video to Files under its own name", async () => {
        const result = await service["uploadFile"](
          authorizedWithUpload as never,
          {
            filename: "launch.mp4",
            workspacePath: "out/launch.mp4",
            uploadedPathname: pathname,
          },
        );
        expect(runtimeEventFindFirstMock).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({
              turnId: SCOPE.turnId,
              type: "sandbox.upload_granted",
              data: { path: ["pathname"], equals: pathname },
            }),
          }),
        );
        expect(files.reserve).toHaveBeenCalledWith(
          expect.objectContaining({
            displayName: "launch.mp4",
            mimeType: "video/mp4",
            sizeBytes: 12_000_000,
          }),
        );
        expect(files.copy).toHaveBeenCalledWith(
          pathname,
          expect.stringMatching(/\/launch-[0-9a-f]{8}\.mp4$/),
          expect.objectContaining({ allowOverwrite: false }),
        );
        expect(files.reserve).toHaveBeenCalledWith(
          expect.objectContaining({
            key: expect.objectContaining({
              pathname: files.copy.mock.calls[0][1],
            }),
          }),
        );
        expect(files.del).toHaveBeenCalledWith(pathname);
        expect(files.put).not.toHaveBeenCalled();
        expect(result).toMatchObject({ id: "file-7", filename: "launch.mp4" });
      });

      it("refuses an address this turn was not granted", async () => {
        runtimeEventFindFirstMock.mockResolvedValue(null);
        await expect(
          service["uploadFile"](authorizedWithUpload as never, {
            filename: "launch.mp4",
            workspacePath: "out/launch.mp4",
            uploadedPathname: "users/u/files/someone-elses.mp4",
          }),
        ).rejects.toThrow("only be saved from your sandbox");
        expect(files.reserve).not.toHaveBeenCalled();
      });

      it("refuses a file stored with another type than granted", async () => {
        files.head.mockResolvedValue({ size: 10, contentType: "text/html" });
        await expect(
          service["uploadFile"](authorizedWithUpload as never, {
            filename: "launch.mp4",
            workspacePath: "out/launch.mp4",
            uploadedPathname: pathname,
          }),
        ).rejects.toThrow("did not finish uploading");
        expect(files.reserve).not.toHaveBeenCalled();
      });

      it("never overwrites", async () => {
        await expect(
          service["uploadFile"](authorizedWithUpload as never, {
            filename: "launch.mp4",
            workspacePath: "out/launch.mp4",
            uploadedPathname: pathname,
            overwrite: true,
          }),
        ).rejects.toThrow("always saved as a new file");
      });
    });

    describe("voice-overs", () => {
      const voiced = {
        ...chatAuthorized,
        turn: { ...chatAuthorized.turn, id: SCOPE.turnId, source: "CHAT" },
      };
      beforeEach(() => {
        speakMock.mockReset().mockResolvedValue({
          bytes: new Uint8Array([73, 68, 51]),
          costUsd: 0.004,
          durationSeconds: 3.2,
          sentences: [{ start: 0.1, text: "New in Sokosumi." }],
        });
      });

      it("saves the mp3 to Files with its timing and records the cost", async () => {
        const result = await service["generateVoiceover"](voiced as never, {
          text: "New in Sokosumi.",
          voice: "Brian",
          filename: "launch-voiceover",
        });
        expect(speakMock).toHaveBeenCalledWith(
          expect.objectContaining({ text: "New in Sokosumi.", voice: "Brian" }),
        );
        expect(files.put).toHaveBeenCalledWith(
          expect.stringContaining("launch-voiceover.mp3"),
          Buffer.from([73, 68, 51]),
          expect.objectContaining({ contentType: "audio/mpeg" }),
        );
        expect(turnUpdateMock).toHaveBeenCalledWith({
          where: { id: SCOPE.turnId },
          data: { overheadCostUsdMicros: { increment: 4000n } },
        });
        expect(result).toMatchObject({
          id: "file-7",
          filename: "launch-voiceover.mp3",
          durationSeconds: 3.2,
          sentences: [{ start: 0.1, text: "New in Sokosumi." }],
        });
      });

      it("marks a refused voice-over as not sent", async () => {
        speakMock.mockRejectedValue(
          new VoiceoverRefusedError("The voice service answered 500"),
        );
        const refused = service["generateVoiceover"](voiced as never, {
          text: "Hi.",
          filename: "a.mp3",
        });
        await expect(refused).rejects.toThrow("answered 500");
        await expect(refused).rejects.toBeInstanceOf(SokoBotRefusedUnsentError);
        expect(files.put).not.toHaveBeenCalled();
      });

      it("does not mark a voice-over lost after it was made as not sent", async () => {
        speakMock.mockRejectedValue(new Error("download failed"));
        const failed = service["generateVoiceover"](voiced as never, {
          text: "Hi.",
          filename: "a.mp3",
        });
        await expect(failed).rejects.toBeInstanceOf(
          SokoBotRuntimeValidationError,
        );
      });
    });

    describe("copying a file into the workspace", () => {
      const importing = {
        ...chatAuthorized,
        grant: { capabilities: ["workspace_import_file"] },
      };
      it("gives the runner the file's address", async () => {
        files.loadLive.mockResolvedValue([
          {
            id: "01a0f700-0000-7000-8000-000000000001",
            displayName: "logo.png",
            mimeType: "image/png",
            sizeBytes: 2_000,
            sourceKind: "DRIVE_UPLOAD",
            sourceId: "users/u/files/logo.png",
          },
        ]);
        files.head.mockResolvedValue({ url: "https://blob.example/logo.png" });
        await expect(
          service.workspaceFileSource(
            importing as never,
            "01a0f700-0000-7000-8000-000000000001",
          ),
        ).resolves.toEqual({
          url: "https://blob.example/logo.png",
          name: "logo.png",
          contentType: "image/png",
        });
      });

      it("refuses a Task's file and a bot without the tool", async () => {
        files.loadLive.mockResolvedValue([
          {
            id: "01a0f700-0000-7000-8000-000000000002",
            displayName: "out.pdf",
            sizeBytes: 10,
            sourceKind: "TASK_FILE",
            sourceId: "x",
          },
        ]);
        await expect(
          service.workspaceFileSource(
            importing as never,
            "01a0f700-0000-7000-8000-000000000002",
          ),
        ).rejects.toThrow("Task's files stay with it");
        await expect(
          service.workspaceFileSource(
            { ...chatAuthorized, grant: { capabilities: [] } } as never,
            "01a0f700-0000-7000-8000-000000000002",
          ),
        ).rejects.toThrow("not available");
      });
    });

    it("gives a saved chat image to a Social post as media", async () => {
      const saved = await service["uploadFile"](chatAuthorized as never, {
        filename: "1-sign-in.png",
        attachmentUrl: url,
      });
      const pathname = files.put.mock.calls.at(-1)?.[0] as string;
      files.loadLive.mockResolvedValue([
        {
          id: saved.id,
          displayName: "1-sign-in.png",
          mimeType: "image/png",
          sizeBytes: 4,
          sourceKind: "DRIVE_UPLOAD",
          sourceId: pathname,
        },
      ]);
      files.head.mockResolvedValue({
        url: `https://abc.public.blob.vercel-storage.com/${pathname}`,
      });
      await expect(
        service["resolveSocialMedia"](chatAuthorized as never, [
          { fileId: saved.id as string },
        ]),
      ).resolves.toEqual([
        expect.objectContaining({
          pathname,
          kind: "image",
          mimeType: "image/png",
        }),
      ]);
    });
  });
});

describe("Content Studio image tools", () => {
  const ownerChat = {
    askedByKind: "OWNER",
    reader: { userId: SCOPE.userId, audience: "OWNER", sharedScope: null },
    turn: {
      id: SCOPE.turnId,
      actingUserId: SCOPE.userId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      source: "CHAT",
      chainDepth: 0,
    },
  };
  const projectBotChat = (projectId: string | null) => ({
    ...ownerChat,
    reader: {
      userId: SCOPE.userId,
      audience: "TEAMMATE",
      sharedScope: {
        sokoBotId: SCOPE.sokoBotId,
        workspaceId: SCOPE.workspaceId,
        projectId,
      },
    },
  });
  const service = new SokoBotRuntimeService();
  const generate = (authorized: unknown, input: unknown, callId: string) =>
    service["generateImage"](authorized as never, input, callId);
  const request = {
    projectId: "project-1",
    prompt: "A calm launch banner",
    maxCredits: 10,
  };
  beforeEach(() => {
    images.credits.mockReturnValue(4);
    getEnvMock.mockReturnValue({
      SOKO_BOT_ENABLED: true,
      BLOB_READ_WRITE_TOKEN: "token",
    });
    workspaceFindUniqueMock.mockResolvedValue({
      id: SCOPE.workspaceId,
      organizationId: "org-1",
    });
    images.access.mockResolvedValue({ organizationId: null });
    toolCallCountMock.mockResolvedValue(0);
  });

  it("refuses a project bot an image in another Project", async () => {
    await expect(
      generate(projectBotChat("project-2"), request, "call-p"),
    ).rejects.toThrow("works only in its own Project");
    await expect(
      service["getStudioJob"](projectBotChat("project-2") as never, {
        projectId: "project-1",
        jobId: "01960001-0001-7001-8001-00000000a001",
      }),
    ).rejects.toThrow("works only in its own Project");
    expect(images.access).not.toHaveBeenCalled();
  });

  it.each([
    ["its own Project", "project-1"],
    ["any Project, as a workspace bot", null],
  ])("lets a shared bot make an image in %s", async (_label, projectId) => {
    await expect(
      service["checkImageRequest"](
        projectBotChat(projectId) as never,
        request,
        "call-q",
      ),
    ).resolves.toMatchObject({ credits: 4 });
  });

  it("stops a turn after four images, counting only ones not refused", async () => {
    toolCallCountMock.mockResolvedValue(4);
    await expect(generate(ownerChat, request, "call-9")).rejects.toThrow(
      "at most 4 images",
    );
    expect(toolCallCountMock).toHaveBeenCalledWith({
      where: expect.objectContaining({
        turnId: { in: [SCOPE.turnId] },
        capability: "generate_image",
        NOT: { turnId: SCOPE.turnId, toolCallId: "call-9" },
      }),
    });
    expect(images.create).not.toHaveBeenCalled();
  });

  it("lets Cuso's production run make a month of images, and only that run", async () => {
    const production = new SokoBotRuntimeService();
    production["mayActForOwner"] = vi.fn().mockResolvedValue(true);
    const run = { ...ownerChat, turn: { ...ownerChat.turn, source: "EVENT" } };
    const check = () =>
      production["checkImageRequest"](run as never, request, "call-m");
    toolCallCountMock.mockResolvedValue(4);
    turnFindUniqueMock.mockResolvedValue({
      clientTurnId: "cmo:production:hire-1:2026-10:1:1",
    });
    await expect(check()).resolves.toMatchObject({ credits: 4 });
    toolCallCountMock.mockResolvedValue(60);
    await expect(check()).rejects.toThrow("at most 60 images");
    toolCallCountMock.mockResolvedValue(4);
    turnFindUniqueMock.mockResolvedValue({ clientTurnId: "cmo:daily:hire-1" });
    await expect(check()).rejects.toThrow("at most 4 images");
  });

  it("does not tell the model a failed image started", async () => {
    images.create.mockResolvedValue({ id: "job-failed", status: "FAILED" });
    expect(await generate(ownerChat, request, "call-failed")).toMatchObject({
      status: "FAILED",
      note: expect.stringMatching(/^Failed.*get_image/),
    });
  });
  it("starts an image within the price and links to the studio", async () => {
    images.create.mockResolvedValue({ id: "job-1", status: "QUEUED" });
    const result = await generate(ownerChat, request, "call-1");
    expect(images.create).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project-1",
        workspaceId: SCOPE.workspaceId,
        userId: SCOPE.userId,
        prompt: "A calm launch banner",
        idempotencyKey: `soko-bot:${SCOPE.turnId}:call-1`,
      }),
    );
    expect(result).toMatchObject({
      jobId: "job-1",
      status: "QUEUED",
      credits: 4,
      studioUrl: "/studio?projectId=project-1",
      note: "Started. An image takes about a minute; check it with get_image.",
    });
  });

  it("tells the model the image is ready now when generate_image returns SUCCEEDED synchronously", async () => {
    images.create.mockResolvedValue({ id: "job-sync", status: "SUCCEEDED" });
    const result = await generate(ownerChat, request, "call-sync");
    expect(result).toMatchObject({
      jobId: "job-sync",
      status: "SUCCEEDED",
      credits: 4,
      studioUrl: "/studio?projectId=project-1",
      note: "Ready now: call get_image in this turn for its fileId and link (do not call wait_for).",
    });
  });

  it("makes a JPEG and sends the owner's product photos as references", async () => {
    const photo = "11111111-1111-4111-8111-111111111111";
    files.loadLive.mockResolvedValueOnce([
      {
        id: photo,
        displayName: "leggings.jpg",
        mimeType: "image/jpeg",
        sourceKind: "DRIVE_UPLOAD",
        sourceId: "drive/leggings.jpg",
      },
    ]);
    images.create.mockResolvedValue({ id: "job-2", status: "QUEUED" });
    await generate(
      ownerChat,
      { ...request, referenceFileIds: [photo] },
      "call-ref",
    );
    expect(images.create).toHaveBeenCalledWith(
      expect.objectContaining({
        referenceFileIds: [photo],
        settings: expect.objectContaining({ outputFormat: "jpeg" }),
      }),
    );
  });

  it("refuses a reference that is not an image in the owner's Files", async () => {
    files.loadLive.mockResolvedValueOnce([
      {
        id: "22222222-2222-4222-8222-222222222222",
        displayName: "notes.md",
        mimeType: "text/markdown",
        sourceKind: "DRIVE_UPLOAD",
        sourceId: "drive/notes.md",
      },
    ]);
    await expect(
      generate(
        ownerChat,
        {
          ...request,
          referenceFileIds: [
            "22222222-2222-4222-8222-222222222222",
            "33333333-3333-4333-8333-333333333333",
          ],
        },
        "call-bad-ref",
      ),
    ).rejects.toThrow("is not an image in the owner's Files");
    expect(images.create).not.toHaveBeenCalled();
  });

  it("declines an image that costs more than it may spend", async () => {
    images.credits.mockReturnValue(25);
    await expect(generate(ownerChat, request, "call-2")).rejects.toThrow(
      "costs 25 credits, more than the 10 allowed",
    );
    expect(images.create).not.toHaveBeenCalled();
  });

  it("declines a Project the owner cannot open, and an unknown ratio", async () => {
    const { HTTPException } = await import("hono/http-exception");
    images.access.mockRejectedValueOnce(new HTTPException(404));
    await expect(generate(ownerChat, request, "call-5")).rejects.toThrow(
      "not one your owner can open",
    );
    await expect(
      generate(ownerChat, { ...request, aspectRatio: "7:3" }, "call-6"),
    ).rejects.toThrow("Use one of these aspect ratios: 1:1, 16:9");
    expect(images.create).not.toHaveBeenCalled();
  });

  it.each([
    ["a scheduled turn", { turn: { ...ownerChat.turn, source: "SCHEDULE" } }],
    ["another assistant", { askedByKind: "ASSISTANT" }],
    ["another bot", { turn: { ...ownerChat.turn, chainDepth: 1 } }],
  ])("refuses to spend for %s", async (_label, override) => {
    scheduleRunOriginMock.mockResolvedValue({
      schedule: { systemKey: "standup" },
    });
    await expect(
      generate({ ...ownerChat, ...override }, request, "call-3"),
    ).rejects.toThrow("only when a person asks in chat");
    expect(images.create).not.toHaveBeenCalled();
  });

  it("leaves the month's pictures to Core in Cuso's own runs, and makes them when the owner asks in chat", async () => {
    images.create.mockResolvedValue({ id: "job-1", status: "QUEUED" });
    scheduleRunOriginMock.mockResolvedValue({
      schedule: { systemKey: "standup" },
    });
    const dailyRun = {
      ...ownerChat,
      turn: { ...ownerChat.turn, source: "SCHEDULE", versionId: "cmo-v1" },
    };
    botFindUniqueMock.mockResolvedValueOnce({ projectId: "project-1" });
    // Only a draft version: nothing of it is carried out yet.
    marketingStrategyFindFirstMock.mockResolvedValueOnce(null);
    await expect(generate(dailyRun, request, "call-c1")).rejects.toThrow(
      "only when a person asks in chat",
    );
    botFindUniqueMock.mockResolvedValueOnce({ projectId: "project-1" });
    marketingStrategyFindFirstMock.mockResolvedValueOnce({
      id: "strategy-1",
      approvedAt: new Date(),
    });
    await expect(generate(dailyRun, request, "call-c2")).rejects.toThrow(
      "Core makes the month's pictures and videos",
    );
    const ownerAsks = {
      ...ownerChat,
      turn: { ...ownerChat.turn, versionId: "cmo-v1" },
    };
    await expect(
      generate(ownerAsks, request, "call-c3"),
    ).resolves.toBeDefined();
    expect(images.create).toHaveBeenCalledTimes(1);
  });

  it("generates for a teammate who asks in chat, on the owner's credits", async () => {
    images.create.mockResolvedValue({ id: "job-1", status: "QUEUED" });
    await expect(
      generate({ ...ownerChat, askedByKind: "TEAMMATE" }, request, "call-7"),
    ).resolves.toBeDefined();
    expect(images.create).toHaveBeenCalled();
  });

  it("passes the studio's refusal to the model in its own words", async () => {
    const { HTTPException } = await import("hono/http-exception");
    images.create.mockRejectedValue(
      new HTTPException(422, { message: "Not enough credits for this image." }),
    );
    await expect(generate(ownerChat, request, "call-4")).rejects.toThrow(
      "Not enough credits for this image.",
    );
  });

  describe("a picture Cuso makes in chat", () => {
    const STYLE = "01a1eac9-fe1d-733e-b03d-56575fab5d96";
    const cusoChat = {
      ...ownerChat,
      turn: {
        ...ownerChat.turn,
        sokoBotId: SCOPE.sokoBotId,
        versionId: "cmo-v1",
      },
    };
    const styledJob = {
      projectId: "project-1",
      idempotencyKey: `soko-bot:${SCOPE.turnId}:call-s1`,
      referenceLibraryIds: [STYLE],
      styleLayoutOnly: true,
      prompt: "layout: A pour-over on a counter / Fresh every week",
      error: null,
    };
    beforeEach(() => {
      images.libraryAvailable.mockReturnValue(true);
      images.referenceFindUnique.mockResolvedValue({ id: STYLE });
      images.findCuso.mockResolvedValue({
        sokoBotId: SCOPE.sokoBotId,
        projectId: "project-1",
        workspaceId: SCOPE.workspaceId,
        businessName: "Acme",
      });
      images.toolCallFindFirst.mockResolvedValue({
        input: {
          projectId: "project-1",
          prompt: "A pour-over on a counter",
          maxCredits: 30,
          aspectRatio: "4:5",
          styleReferenceId: STYLE,
          headline: "Fresh every week",
        },
      });
    });
    afterEach(() => {
      images.libraryAvailable.mockReturnValue(false);
      images.findCuso.mockReset();
    });

    it.each([
      ["SUCCEEDED", /^Rendered.*get_image/],
      ["FAILED", /^Failed.*retry/],
    ] as const)(
      "does not present a %s styled render as a finished file",
      async (status, note) => {
        images.create.mockResolvedValue({ id: "job-1", status });
        await expect(
          generate(
            cusoChat,
            {
              ...request,
              styleReferenceId: STYLE,
              headline: "Fresh every week",
            },
            "call-s1",
          ),
        ).resolves.toMatchObject({ status, note: expect.stringMatching(note) });
      },
    );

    it("refuses a plain picture and says how to make it in a library style", async () => {
      await expect(generate(cusoChat, request, "call-s0")).rejects.toThrow(
        "Call find_style_references",
      );
      expect(images.create).not.toHaveBeenCalled();
      // A model the owner named, or no library here: the plain picture.
      await expect(
        service["checkImageRequest"](
          cusoChat as never,
          { ...request, model: "gemini-pro" },
          "call-s0",
        ),
      ).resolves.toMatchObject({ style: null });
      images.libraryAvailable.mockReturnValue(false);
      await expect(
        service["checkImageRequest"](cusoChat as never, request, "call-s0"),
      ).resolves.toMatchObject({ style: null });
    });

    it("leaves every other bot's pictures as they were, and refuses it a style", async () => {
      await expect(
        service["checkImageRequest"](ownerChat as never, request, "call-s0"),
      ).resolves.toMatchObject({ style: null });
      await expect(
        generate(ownerChat, { ...request, styleReferenceId: STYLE }, "call-s0"),
      ).rejects.toThrow("only Cuso makes pictures in a library style");
    });

    it("does not inject an unrelated seeded medium from toolCallId on an explicit photographic chat brief", async () => {
      const maker = await import("@/services/cmo-media-maker.service");
      const actual = await vi.importActual<
        typeof import("@/services/cmo-media-maker.service")
      >("@/services/cmo-media-maker.service");
      const promptSpy = vi
        .spyOn(maker, "cmoLayoutPrompt")
        .mockImplementation(actual.cmoLayoutPrompt);
      try {
        images.create.mockResolvedValue({ id: "photo", status: "QUEUED" });
        const brief = {
          ...request,
          prompt:
            "Photograph the coffee bag in morning light. Use the poster only for layout.",
          styleReferenceId: STYLE,
        };
        const prompts: string[] = [];
        for (const id of [
          "chat-photo-a",
          "chat-photo-b",
          "chat-photo-c",
          "chat-photo-d",
        ]) {
          await generate(cusoChat, brief, id);
          prompts.push(images.create.mock.calls.at(-1)![0].prompt);
        }
        expect(
          prompts
            .map((p) => p.match(/Draw it as a ([^.]+)\./)?.[1])
            .filter((x) => x && x !== "photographic scene"),
        ).toEqual([]);
      } finally {
        promptSpy.mockRestore();
      }
    });

    it("does not run or bill cold-cache style analysis when Studio refuses admission", async () => {
      const style = await import("@/services/cmo-picture-style.service");
      const billing = await import("@/services/soko-bot-billing.service");
      const { HTTPException } = await import("hono/http-exception");
      const composition = vi
        .spyOn(style, "referenceComposition")
        .mockResolvedValue({ text: "a header", costUsd: 0.02 });
      const brandStyle = vi
        .spyOn(style, "cmoPictureStyle")
        .mockResolvedValue({ text: "modern", costUsd: 0.01 });
      vi.mocked(billing.recordSokoBotCheckUsage).mockClear();
      try {
        images.create.mockRejectedValue(
          new HTTPException(429, { message: "Studio hourly limit" }),
        );
        await expect(
          generate(
            cusoChat,
            { ...request, styleReferenceId: STYLE },
            "limited",
          ),
        ).rejects.toThrow("Studio hourly limit");
        expect(composition).not.toHaveBeenCalled();
        expect(brandStyle).not.toHaveBeenCalled();
        expect(billing.recordSokoBotCheckUsage).not.toHaveBeenCalled();
      } finally {
        composition.mockRestore();
        brandStyle.mockRestore();
      }
    });

    it("leaves prompt untouched on provider FAILED and preserves prior QA feedback on non-QA retry failures", async () => {
      // Provider FAILED on attempt 1: no synthetic QA clause appended.
      images.getJob.mockResolvedValue({
        id: "job-s1",
        status: "FAILED",
        assetId: null,
      });
      images.jobFindUnique.mockResolvedValue({
        ...styledJob,
        brandReferenceCount: 1,
        referenceFileIds: ["logo-file-1"],
      });
      images.create.mockResolvedValue({ id: "job-s2", status: "QUEUED" });
      await service["getStudioJob"](cusoChat as never, {
        projectId: "project-1",
        jobId: "01960001-0001-7001-8001-00000000a0f1",
      });
      expect(images.create).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: styledJob.prompt,
          brandReferenceCount: 1,
          referenceFileIds: ["logo-file-1"],
        }),
      );

      // Provider FAILED on attempt 2 after attempt 1 failed QA: keep attempt 1's QA feedback.
      const withAttempt1Qa = `${styledJob.prompt} Previous attempt failed QA for: headline misspelled. Fix those issues while keeping every rule above.`;
      images.create.mockClear();
      images.jobFindUnique.mockResolvedValue({
        ...styledJob,
        idempotencyKey: `${styledJob.idempotencyKey}:style:2`,
        prompt: withAttempt1Qa,
      });
      await service["getStudioJob"](cusoChat as never, {
        projectId: "project-1",
        jobId: "01960001-0001-7001-8001-00000000a0f2",
      });
      expect(images.create).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: withAttempt1Qa,
        }),
      );

      // Drive save failure (`qaProblems: null`): keep prior QA feedback intact.
      images.create.mockClear();
      images.getJob.mockResolvedValue({
        id: "job-s2",
        status: "SUCCEEDED",
        assetId: "asset-s2",
      });
      images.finishChatPicture.mockResolvedValue({
        passed: false,
        problems: "its file could not be saved",
        qaProblems: null,
      });
      await service["getStudioJob"](cusoChat as never, {
        projectId: "project-1",
        jobId: "01960001-0001-7001-8001-00000000a0f2",
      });
      expect(images.create).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: withAttempt1Qa,
        }),
      );

      // Forward pinned submittedLogoPathname from row.settings on retries.
      images.create.mockClear();
      images.getJob.mockResolvedValue({
        id: "job-s3",
        status: "FAILED",
        assetId: null,
      });
      images.jobFindUnique.mockResolvedValue({
        ...styledJob,
        idempotencyKey: `${styledJob.idempotencyKey}:style:2`,
        brandReferenceCount: 1,
        referenceFileIds: ["logo-file-1"],
        settings: {
          submittedLogoPathname:
            "projects/project-1/image-studio/job-s1-logo.png",
        },
      });
      await service["getStudioJob"](cusoChat as never, {
        projectId: "project-1",
        jobId: "01960001-0001-7001-8001-00000000a0f3",
      });
      expect(images.create).toHaveBeenCalledWith(
        expect.objectContaining({
          brandReferenceCount: 1,
          referenceFileIds: ["logo-file-1"],
          submittedLogoPathname:
            "projects/project-1/image-studio/job-s1-logo.png",
        }),
      );
    });

    it("applies explicit photographic medium in the prepared Chat prompt when no DESIGN.md exists", async () => {
      const maker = await import("@/services/cmo-media-maker.service");
      const realMaker = await vi.importActual<
        typeof import("@/services/cmo-media-maker.service")
      >("@/services/cmo-media-maker.service");
      const style = await import("@/services/cmo-picture-style.service");
      const layout = await vi.importActual<
        typeof import("@/lib/reference-library/layout")
      >("@/lib/reference-library/layout");
      const promptSpy = vi
        .spyOn(maker, "cmoLayoutPrompt")
        .mockImplementation(realMaker.cmoLayoutPrompt);
      const styleSpy = vi.spyOn(style, "cmoPictureStyle").mockResolvedValue({
        text: layout.fallbackPictureStyle([]),
        costUsd: 0,
      });
      const compositionSpy = vi
        .spyOn(style, "referenceComposition")
        .mockResolvedValue({ text: "Centered composition", costUsd: 0 });
      try {
        images.create.mockResolvedValue({ id: "photo", status: "QUEUED" });
        await generate(
          cusoChat,
          {
            ...request,
            prompt: "Photograph the coffee bag in morning light.",
            styleReferenceId: STYLE,
          },
          "photo-qa",
        );
        const prepared = await images.create.mock.calls
          .at(-1)?.[0]
          .preparePrompt();
        expect(prepared).toContain("Photograph the coffee bag");
        expect(prepared).toContain("bold, tightly tracked modern sans-serif");
        expect(prepared).toContain("generous whitespace");
        expect(prepared).not.toContain("flat illustration");
        expect(prepared).not.toContain("flat depth");
      } finally {
        promptSpy.mockRestore();
        styleSpy.mockRestore();
        compositionSpy.mockRestore();
      }
    });

    it("starts a styled picture on the first style model with the reference", async () => {
      images.create.mockResolvedValue({ id: "job-s1", status: "QUEUED" });
      const result = await generate(
        cusoChat,
        {
          ...request,
          prompt: "A pour-over on a counter",
          styleReferenceId: STYLE,
          headline: "Fresh every week",
        },
        "call-s1",
      );
      expect(images.create).toHaveBeenCalledWith(
        expect.objectContaining({
          // The model is the catalogue's, stubbed here; the tries below name theirs.
          styleLayoutOnly: true,
          prompt: "layout: A pour-over on a counter / Fresh every week",
          referenceLibraryIds: [STYLE],
          referenceFileIds: [],
          idempotencyKey: `soko-bot:${SCOPE.turnId}:call-s1`,
        }),
      );
      expect(result).toMatchObject({ jobId: "job-s1", status: "QUEUED" });
      expect(result).not.toHaveProperty("studioUrl");
    });

    it("sets the brand's own picture inside the style, and refuses more than two or a model", async () => {
      const shot = "11111111-1111-4111-8111-111111111111";
      const file = (id: string) => ({
        id,
        displayName: "home.jpg",
        mimeType: "image/jpeg",
        sourceKind: "DRIVE_UPLOAD",
        sourceId: `drive/${id}.jpg`,
      });
      files.loadLive.mockResolvedValueOnce([file(shot)]);
      images.create.mockResolvedValue({ id: "job-s1", status: "QUEUED" });
      await generate(
        cusoChat,
        {
          ...request,
          prompt: "The pricing page on a counter",
          styleReferenceId: STYLE,
          referenceFileIds: [shot],
        },
        "call-s1",
      );
      expect(images.create).toHaveBeenCalledWith(
        expect.objectContaining({
          styleLayoutOnly: true,
          prompt: "layout: The pricing page on a counter / no words / 1 brand",
          referenceLibraryIds: [STYLE],
          referenceFileIds: [shot],
        }),
      );
      const three = [
        shot,
        "22222222-2222-4222-8222-222222222222",
        "33333333-3333-4333-8333-333333333333",
      ];
      files.loadLive.mockResolvedValueOnce(three.map(file));
      await expect(
        generate(
          cusoChat,
          { ...request, styleReferenceId: STYLE, referenceFileIds: three },
          "call-s2",
        ),
      ).rejects.toThrow("at most 2 of the brand's own pictures");
      await expect(
        generate(
          cusoChat,
          { ...request, styleReferenceId: STYLE, model: "gemini-pro" },
          "call-s3",
        ),
      ).rejects.toThrow("A styled picture takes no model");
    });

    it("refuses an allowance that would not cover the dearest remake", async () => {
      // The first try costs 1 credit; a remake on a stronger model 21.
      images.credits.mockReturnValueOnce(1).mockReturnValue(21);
      await expect(
        generate(
          cusoChat,
          { ...request, maxCredits: 2, styleReferenceId: STYLE },
          "call-s1",
        ),
      ).rejects.toThrow(
        "costs 1 credits, and up to 21 when a stronger model has to make it again",
      );
      expect(images.create).not.toHaveBeenCalled();
      images.credits.mockReturnValue(4);
    });

    it("refuses a reference the library does not hold", async () => {
      images.referenceFindUnique.mockResolvedValue(null);
      await expect(
        generate(cusoChat, { ...request, styleReferenceId: STYLE }, "call-s1"),
      ).rejects.toThrow("use an id find_style_references returned");
    });

    it("hands back the checked picture with its logo, without a studio link", async () => {
      images.getJob.mockResolvedValue({
        id: "job-s1",
        status: "SUCCEEDED",
        assetId: "asset-s1",
      });
      images.jobFindUnique.mockResolvedValue(styledJob);
      images.finishChatPicture.mockResolvedValue({
        passed: true,
        file: { id: "file-s1", name: "picture.jpg" },
      });
      const result = await service["getStudioJob"](cusoChat as never, {
        projectId: "project-1",
        jobId: "01960001-0001-7001-8001-00000000a0f1",
      });
      expect(images.finishChatPicture).toHaveBeenCalledWith(
        expect.objectContaining({
          styleReferenceId: STYLE,
          headline: "Fresh every week",
          layoutOnly: true,
          drive: {
            workspaceId: SCOPE.workspaceId,
            organizationId: "org-1",
            userId: SCOPE.userId,
          },
        }),
      );
      expect(result).toMatchObject({
        jobId: "job-s1",
        status: "SUCCEEDED",
        file: { id: "file-s1" },
      });
      expect(result).not.toHaveProperty("studioUrl");
      expect(images.create).not.toHaveBeenCalled();
    });

    it("makes a picture the check turned down again on the next model, until the models run out", async () => {
      images.getJob.mockResolvedValue({
        id: "job-s1",
        status: "SUCCEEDED",
        assetId: "asset-s1",
      });
      images.jobFindUnique.mockResolvedValue(styledJob);
      images.finishChatPicture.mockResolvedValue({
        passed: false,
        problems: "extra words beyond the headline",
      });
      images.create.mockResolvedValue({ id: "job-s2", status: "QUEUED" });
      const second = await service["getStudioJob"](cusoChat as never, {
        projectId: "project-1",
        jobId: "01960001-0001-7001-8001-00000000a0f1",
      });
      expect(images.create).toHaveBeenCalledWith(
        expect.objectContaining({
          modelId: "nano-banana-2-1",
          styleLayoutOnly: true,
          prompt: `${styledJob.prompt} Previous attempt failed QA for: extra words beyond the headline. Fix those issues while keeping every rule above.`,
          referenceLibraryIds: [STYLE],
          settings: expect.objectContaining({
            aspectRatio: "4:5",
            outputFormat: "jpeg",
          }),
          idempotencyKey: `soko-bot:${SCOPE.turnId}:call-s1:style:2`,
        }),
      );
      expect(second).toMatchObject({ jobId: "job-s2", replaces: "job-s1" });
      expect(second).toMatchObject({
        note: expect.stringContaining("extra words beyond the headline"),
      });

      images.create.mockClear();
      images.jobFindUnique.mockResolvedValue({
        ...styledJob,
        idempotencyKey: `${styledJob.idempotencyKey}:style:3`,
      });
      const last = await service["getStudioJob"](cusoChat as never, {
        projectId: "project-1",
        jobId: "01960001-0001-7001-8001-00000000a0f3",
      });
      expect(images.create).not.toHaveBeenCalled();
      expect(last).toMatchObject({
        status: "FAILED",
        note: expect.stringContaining("No model made a picture that passed"),
      });
    });

    it("pairs a male stock presenter with a matching male voice on generate_talking_video", async () => {
      images.createTalkingVideo.mockResolvedValue({
        id: "job-tv-1",
        status: "QUEUED",
      });
      await service["generateTalkingVideo"](
        ownerChat as never,
        {
          projectId: "project-1",
          presenter: "jonas",
          script:
            "Stop emailing back and forth. Share one link and let clients book right away.",
          maxCredits: 100,
        },
        "call-tv-1",
      );
      expect(images.createTalkingVideo).toHaveBeenCalledWith(
        expect.objectContaining({
          presenter: { kind: "stock", id: "jonas" },
          voice: "Chris",
        }),
      );
    });
  });

  it("reports a finished image, checking access before the provider", async () => {
    images.assetFindFirst.mockResolvedValue(null);
    images.getJob.mockResolvedValue({
      id: "job-1",
      status: "SUCCEEDED",
      assetId: "asset-7",
      failureReason: null,
    });
    await expect(
      service["getStudioJob"](ownerChat as never, {
        projectId: "project-1",
        jobId: "01960001-0001-7001-8001-00000000a001",
      }),
    ).resolves.toMatchObject({
      jobId: "job-1",
      status: "SUCCEEDED",
      failureReason: null,
      studioUrl: "/studio?projectId=project-1&v=asset-7",
    });
    expect(images.access.mock.invocationCallOrder[0]).toBeLessThan(
      images.reconcile.mock.invocationCallOrder[0],
    );
  });

  describe("a ready image in the owner's Files", () => {
    const ready = {
      id: "01a0f430-aaaa-7000-8000-000000000001",
      status: "SUCCEEDED",
      assetId: "asset-7",
      failureReason: null,
      prompt: "A purple robot logo",
    };
    beforeEach(() => {
      images.getJob.mockResolvedValue(ready);
      images.assetFindFirst.mockResolvedValue({
        blobPathname: "studio/asset-7.png",
        contentType: "image/png",
      });
      images.readBytes.mockResolvedValue(new Uint8Array([1, 2, 3]));
      files.reserve.mockResolvedValue({ resourceId: "file-9", versionId: "v" });
      files.activate.mockResolvedValue({ resourceId: "file-9" });
      files.put.mockResolvedValue({});
    });

    it("copies it once into a Content Studio folder and returns its file id", async () => {
      files.resourceFindUnique.mockResolvedValue(null);
      const result = await service["getStudioJob"](ownerChat as never, {
        projectId: "project-1",
        jobId: ready.id,
      });
      expect(result).toMatchObject({
        file: {
          id: "file-9",
          name: "a-purple-robot-logo-00000001.png",
          link: "/drive/files/file-9",
        },
      });
      expect(files.put).toHaveBeenCalledWith(
        "drive/organizations/org-1/Content Studio/a-purple-robot-logo-00000001.png",
        expect.any(Buffer),
        expect.objectContaining({ access: "public", addRandomSuffix: false }),
      );
    });

    it("hands back the existing copy instead of writing another", async () => {
      files.resourceFindUnique.mockResolvedValue({
        id: "file-9",
        lifecycle: "ACTIVE",
        tombstonedAt: null,
      });
      await expect(
        service["getStudioJob"](ownerChat as never, {
          projectId: "project-1",
          jobId: ready.id,
        }),
      ).resolves.toMatchObject({ file: { id: "file-9" } });
      expect(files.put).not.toHaveBeenCalled();
      expect(images.readBytes).not.toHaveBeenCalled();
    });

    it("still reports the image when the copy fails", async () => {
      const warnings = expectCoreLog(
        "warn",
        "Could not copy a studio image into Files",
      );
      files.resourceFindUnique.mockResolvedValue(null);
      images.readBytes.mockRejectedValue(new Error("store down"));
      await expect(
        service["getStudioJob"](ownerChat as never, {
          projectId: "project-1",
          jobId: ready.id,
        }),
      ).resolves.toMatchObject({ status: "SUCCEEDED", file: null });
      expect(warnings[0]).toMatchObject({ why: "The Files copy failed" });
      expect(warnings[0]?.event).toMatchObject({
        failure: { errorName: "Error" },
      });
      expect(warnings[0]?.event).toMatchObject({
        operation: "soko_bot_studio_job",
        imageJob: { id: expect.any(String) },
      });
    });
  });

  describe("Social media by file id", () => {
    it("turns a Drive file id into the reference the Social service stores", async () => {
      files.loadLive.mockResolvedValue([
        {
          id: "01a0f430-aaaa-7000-8000-000000000009",
          displayName: "logo.png",
          mimeType: "image/png",
          sizeBytes: 3,
          sourceKind: "DRIVE_UPLOAD",
          sourceId: "drive/organizations/org-1/Content Studio/logo.png",
        },
      ]);
      files.head.mockResolvedValue({
        url: "https://x.public.blob.vercel-storage.com/drive/organizations/org-1/Content%20Studio/logo.png",
      });
      await expect(
        service["resolveSocialMedia"](ownerChat as never, [
          { fileId: "01a0f430-aaaa-7000-8000-000000000009" },
        ]),
      ).resolves.toEqual([
        {
          pathname: "drive/organizations/org-1/Content Studio/logo.png",
          fileUrl:
            "https://x.public.blob.vercel-storage.com/drive/organizations/org-1/Content%20Studio/logo.png",
          name: "logo.png",
          size: 3,
          mimeType: "image/png",
          kind: "image",
        },
      ]);
    });

    it("refuses a file the owner's Files do not hold", async () => {
      files.loadLive.mockResolvedValue([]);
      await expect(
        service["resolveSocialMedia"](ownerChat as never, [
          { fileId: "01a0f430-aaaa-7000-8000-000000000009" },
        ]),
      ).rejects.toThrow("not in the owner's Files");
    });

    it("refuses a document that no network can carry", async () => {
      files.loadLive.mockResolvedValue([
        {
          id: "01a0f430-aaaa-7000-8000-000000000009",
          displayName: "notes.md",
          mimeType: "text/markdown",
          sizeBytes: 3,
          sourceKind: "DRIVE_UPLOAD",
          sourceId: "drive/organizations/org-1/notes.md",
        },
      ]);
      await expect(
        service["resolveSocialMedia"](ownerChat as never, [
          { fileId: "01a0f430-aaaa-7000-8000-000000000009" },
        ]),
      ).rejects.toThrow(
        /"notes\.md" \(text\/markdown\) is not a file a Social post can carry\. Posts take JPEG, PNG or WebP images, GIF animations, MP4 or MOV videos\.$/,
      );
    });

    it("says which formats work and to make a PNG of an SVG", async () => {
      files.loadLive.mockResolvedValue([
        {
          id: "01a0f430-aaaa-7000-8000-000000000009",
          displayName: "logo.svg",
          mimeType: "image/svg+xml",
          sizeBytes: 3,
          sourceKind: "DRIVE_UPLOAD",
          sourceId: "drive/organizations/org-1/logo.svg",
        },
      ]);
      await expect(
        service["resolveSocialMedia"](ownerChat as never, [
          { fileId: "01a0f430-aaaa-7000-8000-000000000009" },
        ]),
      ).rejects.toThrow(
        /\(image\/svg\+xml\).*Posts take JPEG, PNG or WebP images.*For a network that takes images, make a PNG copy of this image.*For TikTok or YouTube, which take only video, attach a video instead\.$/,
      );
    });
  });

  it.each([
    ["a YouTube id", "dQw4w9WgXcQ"],
    ["a YouTube link", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"],
  ])(
    "refuses %s before any lookup and says to web_fetch it",
    async (_label, jobId) => {
      const error = await service["getStudioJob"](ownerChat as never, {
        projectId: "project-1",
        jobId,
      }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(SokoBotRuntimeValidationError);
      expect((error as Error).message).toContain("not a Content Studio job id");
      expect((error as Error).message).toContain("web_fetch");
      expect(images.access).not.toHaveBeenCalled();
      expect(images.reconcile).not.toHaveBeenCalled();
      expect(images.getJob).not.toHaveBeenCalled();
    },
  );

  it("returns nothing for a job that is not in the Project", async () => {
    images.getJob.mockResolvedValue(null);
    await expect(
      service["getStudioJob"](ownerChat as never, {
        projectId: "project-1",
        jobId: "01960001-0001-7001-8001-00000000a0ee",
      }),
    ).resolves.toBeNull();
  });

  it("dispatches the exact image Project resolved at preflight even if workspace Projects change before Studio submission", async () => {
    getEnvMock.mockReturnValue({ SOKO_BOT_ENABLED: true });
    transactionToolCallCreateMock.mockResolvedValue({});
    toolCallFindUniqueMock.mockResolvedValue(null);
    transactionToolCallFindUniqueMock.mockResolvedValue(null);
    transactionToolCallCountMock.mockResolvedValue(0);
    toolCallUpdateManyMock.mockReset().mockResolvedValue({ count: 1 });
    serializableTransactionMock.mockImplementation(async (operation) =>
      operation({
        $queryRaw: transactionTurnLockMock,
        sokoBotTurn: {
          findFirst: vi.fn().mockResolvedValue({ id: SCOPE.turnId }),
        },
        workspace: {
          findFirst: vi
            .fn()
            .mockResolvedValue({ id: SCOPE.workspaceId, organizationId: null }),
        },
        sokoBotToolCall: {
          findUnique: transactionToolCallFindUniqueMock,
          count: transactionToolCallCountMock,
          create: transactionToolCallCreateMock,
          updateMany: toolCallUpdateManyMock,
        },
      }),
    );
    const svc = new SokoBotRuntimeService();
    svc.authorize = vi.fn().mockResolvedValue(ownerChat);
    images.create.mockResolvedValue({ id: "job-local", status: "QUEUED" });
    projectFindManyMock
      .mockResolvedValueOnce([
        {
          id: "project-1",
          name: "General",
          workspace: { organization: null },
        },
      ])
      .mockResolvedValueOnce([
        {
          id: "project-2",
          name: "General",
          workspace: { organization: null },
        },
      ]);

    await svc.executeTool({
      ...SCOPE,
      capability: "generate_image",
      toolCallId: "preflight-pinned-project",
      input: { prompt: request.prompt, maxCredits: request.maxCredits },
    });

    expect(images.create).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "project-1" }),
    );
  });

  it("records a studio refusal after the reservation as rejected", async () => {
    const { HTTPException } = await import("hono/http-exception");
    images.create.mockRejectedValue(
      new HTTPException(422, { message: "Not enough credits for this image." }),
    );
    toolCallFindUniqueMock.mockResolvedValue(null);
    transactionToolCallFindUniqueMock.mockResolvedValue(null);
    transactionToolCallCountMock.mockResolvedValue(0);
    toolCallUpdateManyMock.mockReset().mockResolvedValue({ count: 1 });
    serializableTransactionMock.mockImplementation(async (operation) =>
      operation({
        $queryRaw: transactionTurnLockMock,
        sokoBotTurn: {
          findFirst: vi.fn().mockResolvedValue({ id: SCOPE.turnId }),
        },
        workspace: {
          findFirst: vi
            .fn()
            .mockResolvedValue({ id: SCOPE.workspaceId, organizationId: null }),
        },
        sokoBotToolCall: {
          findUnique: transactionToolCallFindUniqueMock,
          count: transactionToolCallCountMock,
          create: transactionToolCallCreateMock,
          updateMany: toolCallUpdateManyMock,
        },
      }),
    );
    const refusing = new SokoBotRuntimeService();
    refusing.authorize = vi.fn().mockResolvedValue(ownerChat);
    await expect(
      refusing.executeTool({
        ...SCOPE,
        capability: "generate_image",
        toolCallId: "call-image-2",
        input: request,
      }),
    ).rejects.toThrow("Not enough credits for this image.");
    expect(toolCallUpdateManyMock.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: "FAILED",
      disposition: "REJECTED",
      operationKey: null,
    });
  });

  it("records a refused image as rejected, before anything is reserved", async () => {
    images.credits.mockReturnValue(25);
    toolCallFindUniqueMock.mockResolvedValue(null);
    transactionToolCallFindUniqueMock.mockResolvedValue(null);
    transactionToolCallCountMock.mockResolvedValue(0);
    toolCallUpdateManyMock.mockReset().mockResolvedValue({ count: 1 });
    serializableTransactionMock.mockImplementation(async (operation) =>
      operation({
        $queryRaw: transactionTurnLockMock,
        sokoBotTurn: {
          findFirst: vi.fn().mockResolvedValue({ id: SCOPE.turnId }),
        },
        sokoBotToolCall: {
          findUnique: transactionToolCallFindUniqueMock,
          count: transactionToolCallCountMock,
          create: transactionToolCallCreateMock,
          updateMany: toolCallUpdateManyMock,
        },
      }),
    );
    const refusing = new SokoBotRuntimeService();
    refusing.authorize = vi.fn().mockResolvedValue(ownerChat);
    await expect(
      refusing.executeTool({
        ...SCOPE,
        capability: "generate_image",
        toolCallId: "call-image",
        input: request,
      }),
    ).rejects.toThrow("costs 25 credits");
    expect(toolCallUpdateManyMock).toHaveBeenCalledTimes(1);
    expect(toolCallUpdateManyMock.mock.calls[0][0].data).toMatchObject({
      status: "FAILED",
      disposition: "REJECTED",
      operationKey: null,
    });
    expect(images.create).not.toHaveBeenCalled();
  });

  it("retries only the terminal receipt-and-ledger commit after a DB rollback without turning a confirmed refund or queued job into UNKNOWN", async () => {
    const spendUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const runCase = async (studioStatus: "FAILED" | "QUEUED") => {
      images.credits.mockReturnValue(5);
      images.create
        .mockReset()
        .mockResolvedValue({ id: `job-${studioStatus}`, status: studioStatus });
      toolCallFindUniqueMock.mockResolvedValue(null);
      transactionToolCallFindUniqueMock.mockResolvedValue(null);
      transactionToolCallCountMock.mockResolvedValue(0);
      toolCallUpdateManyMock.mockReset().mockResolvedValue({ count: 1 });
      spendUpdateMany.mockClear();
      serializableTransactionMock.mockImplementation(async (operation) =>
        operation({
          $queryRaw: transactionTurnLockMock,
          sokoBotTurn: {
            findFirst: vi.fn().mockResolvedValue({ id: SCOPE.turnId }),
          },
          workspace: {
            findFirst: vi.fn().mockResolvedValue({
              id: SCOPE.workspaceId,
              organizationId: null,
            }),
          },
          sokoBotToolCall: {
            findUnique: transactionToolCallFindUniqueMock,
            count: transactionToolCallCountMock,
            create: transactionToolCallCreateMock,
            updateMany: toolCallUpdateManyMock,
          },
          sokoBotAuthoritySpend: {
            findUnique: vi.fn().mockResolvedValue(null),
            findMany: vi.fn().mockResolvedValue([]),
            upsert: vi.fn().mockResolvedValue({}),
            updateMany: spendUpdateMany,
          },
        }),
      );
      // Roll back the terminal commit once, then allow the retry to commit.
      transactionMock
        .mockReset()
        .mockRejectedValueOnce(new Error("simulated DB rollback"))
        .mockImplementationOnce(async (operation) =>
          operation({
            sokoBotToolCall: { updateMany: toolCallUpdateManyMock },
            sokoBotAuthoritySpend: { updateMany: spendUpdateMany },
          }),
        );

      const svc = new SokoBotRuntimeService();
      svc.authorize = vi.fn().mockResolvedValue(ownerChat);
      const origCheck = svc["checkImageRequest"].bind(svc);
      svc["checkImageRequest"] = vi.fn(
        async (...args: Parameters<typeof origCheck>) => ({
          ...(await origCheck(...args)),
          authoritySpend: {
            sokoBotId: SCOPE.sokoBotId,
            workspaceId: SCOPE.workspaceId,
            turnId: SCOPE.turnId,
            toolCallId: `call-rb-${studioStatus}`,
            operationKey: null,
            capability: "generate_image" as const,
            projectId: request.projectId,
            images: 1,
            videos: 0,
            credits: 5,
            grants: [
              {
                grantId: "grant-rb",
                images: 1,
                maxMediaCredits: 5,
                targetScope: { kind: "workspace" as const },
              },
            ],
          },
        }),
      );
      return svc.executeTool({
        ...SCOPE,
        capability: "generate_image",
        toolCallId: `call-rb-${studioStatus}`,
        input: request,
      });
    };

    const refunded = await runCase("FAILED");
    expect(refunded).toMatchObject({ status: "FAILED" });
    expect(images.create).toHaveBeenCalledTimes(1);
    expect(transactionMock).toHaveBeenCalledTimes(2);
    expect(toolCallUpdateManyMock.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: "COMPLETED",
      disposition: "REJECTED",
      operationKey: null,
    });
    expect(spendUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: "RELEASED", operationKey: null },
      }),
    );

    const queued = await runCase("QUEUED");
    expect(queued).toMatchObject({ status: "QUEUED" });
    expect(images.create).toHaveBeenCalledTimes(1);
    expect(transactionMock).toHaveBeenCalledTimes(2);
    expect(toolCallUpdateManyMock.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: "COMPLETED",
      disposition: "APPLIED",
    });
    expect(spendUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: "SETTLED" },
      }),
    );
  });
});

describe("Content Studio video tools", () => {
  const ownerChat = {
    askedByKind: "OWNER",
    reader: { userId: SCOPE.userId, audience: "OWNER", sharedScope: null },
    turn: {
      id: SCOPE.turnId,
      actingUserId: SCOPE.userId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      source: "CHAT",
      chainDepth: 0,
    },
  };
  const service = new SokoBotRuntimeService();
  const generate = (authorized: unknown, input: unknown, callId: string) =>
    service["generateVideo"](authorized as never, input, callId);
  const request = {
    projectId: "project-1",
    prompt: "A product turning on a plinth",
    maxCredits: 100,
  };
  beforeEach(() => {
    images.access.mockResolvedValue({ organizationId: null });
    images.assetFindMany.mockResolvedValue([]);
    files.loadLive.mockResolvedValue([]);
    images.createCommercialVideo.mockReset();
    images.createShortVideo.mockReset();
    images.createVideo.mockReset();
    images.getJob.mockReset();
    toolCallCountMock.mockResolvedValue(0);
  });

  const cuso = {
    ...ownerChat,
    askedByKind: "TEAMMATE",
    turn: {
      ...ownerChat.turn,
      sokoBotId: SCOPE.sokoBotId,
      versionId: "cmo-v35",
    },
  };
  const commercial = {
    projectId: "project-1",
    maxCredits: 1500,
    edit: {
      kind: "commercial",
      prompt: "Show a designer freeing up her evening",
      angle: "Fewer emails",
      cta: "Book a slot",
      durationSeconds: 30,
      aspectRatio: "16:9",
    },
  };
  const edited = (authorized: unknown, input: unknown) =>
    service["generateEditedVideo"](authorized as never, input, "edit-1");

  it("starts one commercial in a direct Cuso chat under the caller's credit cap", async () => {
    images.createCommercialVideo.mockResolvedValue({
      id: "ad-1",
      status: "QUEUED",
    });
    const result = await edited(cuso, commercial);
    expect(result).toMatchObject({
      jobId: "ad-1",
      status: "QUEUED",
      projectId: "project-1",
    });
    expect(result.credits).toBeGreaterThan(0);
    expect(result.credits).toBeLessThanOrEqual(commercial.maxCredits);
    expect(images.createCommercialVideo).toHaveBeenCalledExactlyOnceWith({
      userId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      projectId: commercial.projectId,
      prompt: commercial.edit.prompt,
      angle: commercial.edit.angle,
      cta: commercial.edit.cta,
      durationSeconds: 30,
      aspectRatio: "16:9",
      maxCredits: 1500,
      idempotencyKey: `soko-bot:${SCOPE.turnId}:edit-1`,
    });
    expect(images.createVideo).not.toHaveBeenCalled();
  });

  it("routes Drive image file ids passed in commercial assetIds into commercial files with owner actor", async () => {
    const studioId = "11111111-1111-4111-8111-111111111111";
    const driveScreenshotId = "22222222-2222-4222-8222-222222222222";
    workspaceFindUniqueMock.mockResolvedValue({
      id: SCOPE.workspaceId,
      organizationId: null,
    });
    images.createCommercialVideo.mockResolvedValue({
      id: "ad-drive-1",
      status: "QUEUED",
    });
    images.assetFindMany.mockResolvedValueOnce([{ id: studioId }]);
    files.loadLive.mockResolvedValueOnce([
      {
        id: driveScreenshotId,
        sourceKind: "DRIVE_UPLOAD",
        mimeType: "image/png",
      },
    ]);
    const result = await edited(cuso, {
      ...commercial,
      edit: {
        ...commercial.edit,
        assetIds: [studioId, driveScreenshotId],
      },
    });
    expect(result).toMatchObject({ jobId: "ad-drive-1", status: "QUEUED" });
    expect(images.createCommercialVideo).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        assetIds: [studioId],
        files: {
          ids: [driveScreenshotId],
          actor: expect.objectContaining({
            userId: SCOPE.userId,
            kind: "soko_bot",
          }),
        },
      }),
    );
  });

  it("keeps non-image or non-DRIVE_UPLOAD ids in assetIds (failing closed downstream) and splits Drive images on 6-picture shorts", async () => {
    const pdfId = "33333333-3333-4333-8333-333333333333";
    const taskOutputId = "44444444-4444-4444-8444-444444444444";
    const driveIds = [
      "55555555-5555-4555-8555-555555555551",
      "55555555-5555-4555-8555-555555555552",
      "55555555-5555-4555-8555-555555555553",
      "55555555-5555-4555-8555-555555555554",
      "55555555-5555-4555-8555-555555555555",
      "55555555-5555-4555-8555-555555555556",
    ];
    workspaceFindUniqueMock.mockResolvedValue({
      id: SCOPE.workspaceId,
      organizationId: null,
    });
    images.createCommercialVideo.mockResolvedValue({
      id: "ad-fail-closed",
      status: "QUEUED",
    });
    images.assetFindMany.mockResolvedValueOnce([]);
    files.loadLive.mockResolvedValueOnce([
      { id: pdfId, sourceKind: "DRIVE_UPLOAD", mimeType: "application/pdf" },
      { id: taskOutputId, sourceKind: "TASK_OUTPUT", mimeType: "image/png" },
    ]);
    await edited(cuso, {
      ...commercial,
      edit: { ...commercial.edit, assetIds: [pdfId, taskOutputId] },
    });
    expect(images.createCommercialVideo).toHaveBeenCalledExactlyOnceWith(
      expect.not.objectContaining({ files: expect.anything() }),
    );
    expect(images.createCommercialVideo).toHaveBeenCalledWith(
      expect.objectContaining({ assetIds: [pdfId, taskOutputId] }),
    );

    images.createShortVideo.mockResolvedValue({
      id: "short-6-drive",
      status: "QUEUED",
    });
    images.assetFindMany.mockResolvedValueOnce([]);
    files.loadLive.mockResolvedValueOnce(
      driveIds.map((id) => ({
        id,
        sourceKind: "DRIVE_UPLOAD",
        mimeType: "image/jpeg",
      })),
    );
    const script =
      "Three emails to book a table? One link shows every free time. Pick yours.";
    await edited(
      {
        ...ownerChat,
        turn: {
          ...ownerChat.turn,
          versionId: "v45",
          sokoBotId: SCOPE.sokoBotId,
        },
      },
      {
        projectId: "project-1",
        maxCredits: 100,
        edit: {
          kind: "short",
          format: "voiceover",
          hookLine: "Three emails?",
          script,
          assetIds: driveIds,
        },
      },
    );
    expect(images.createShortVideo).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        pictures: {
          assetIds: [],
          fileIds: driveIds,
          actor: expect.objectContaining({
            userId: SCOPE.userId,
            kind: "soko_bot",
          }),
        },
      }),
    );
  });

  it("routes a TikTok through the short edit with its hook and real imagery", async () => {
    images.createShortVideo.mockResolvedValue({
      id: "short-1",
      status: "QUEUED",
    });
    const script =
      "Three emails to book a table? One link shows every free time. Pick yours.";
    const assetIds = ["11111111-1111-4111-8111-111111111111"];
    images.assetFindMany.mockResolvedValueOnce([{ id: assetIds[0] }]);
    const result = await edited(
      {
        ...ownerChat,
        turn: {
          ...ownerChat.turn,
          versionId: "v45",
          sokoBotId: SCOPE.sokoBotId,
        },
      },
      {
        projectId: "project-1",
        maxCredits: 100,
        edit: {
          kind: "short",
          format: "voiceover",
          hookLine: "Three emails?",
          script,
          assetIds,
        },
      },
    );
    expect(result).toMatchObject({ jobId: "short-1", status: "QUEUED" });
    expect(images.createShortVideo).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        script,
        hookLine: "Three emails?",
        format: "voiceover",
        pictures: { assetIds, fileIds: [] },
      }),
    );
    expect(images.createCommercialVideo).not.toHaveBeenCalled();
  });

  it.each([
    { source: "SCHEDULE" },
    { source: "EVENT" },
    { parentTurnId: "parent" },
    { chainDepth: 1 },
  ])("does not buy extra videos on automated turns %#", async (patch) => {
    await expect(
      edited({ ...cuso, turn: { ...cuso.turn, ...patch } }, commercial),
    ).rejects.toThrow("direct request");
    expect(images.createCommercialVideo).not.toHaveBeenCalled();
  });

  it("refuses an over-budget edit or a third video before submitting", async () => {
    await expect(
      edited(cuso, { ...commercial, maxCredits: 1 }),
    ).rejects.toThrow("more than the 1 allowed");
    toolCallCountMock.mockResolvedValue(2);
    await expect(edited(cuso, commercial)).rejects.toThrow("at most 2 videos");
    expect(images.createCommercialVideo).not.toHaveBeenCalled();
  });

  it.each([
    ["FAILED", /^Failed.*get_video/],
    ["SUCCEEDED", /^Ready.*get_video/],
  ] as const)(
    "reports synchronous video status %s without a polling loop",
    async (status, note) => {
      images.createVideo.mockResolvedValue({ id: "job-v", status });
      expect(await generate(ownerChat, request, "call-v")).toMatchObject({
        status,
        note: expect.stringMatching(note),
      });
    },
  );
  it("starts a 9:16 five second video on the default model, keyed to the call", async () => {
    images.createVideo.mockResolvedValue({ id: "job-v", status: "QUEUED" });
    const result = await generate(ownerChat, request, "call-v1");
    expect(images.createVideo).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project-1",
        modelId: "h3-max-turbo",
        settings: {
          aspectRatio: "9:16",
          durationSeconds: 5,
          resolution: "768P",
        },
        sourceAssetId: null,
        idempotencyKey: `soko-bot:${SCOPE.turnId}:call-v1`,
      }),
    );
    expect(result).toMatchObject({
      jobId: "job-v",
      status: "QUEUED",
      credits: 20,
      studioUrl: "/studio?projectId=project-1",
    });
  });

  it("uses the quality model when asked, and prices it before sending", async () => {
    await expect(
      generate(
        ownerChat,
        { ...request, quality: "high", durationSeconds: 15, maxCredits: 50 },
        "call-v2",
      ),
    ).rejects.toThrow("costs 120 credits, more than the 50 allowed");
    expect(images.createVideo).not.toHaveBeenCalled();
  });

  it("animates a finished image from this Project by its job id", async () => {
    images.getJob.mockResolvedValue({
      id: "job-i",
      status: "SUCCEEDED",
      assetId: "asset-i",
      video: null,
    });
    images.createVideo.mockResolvedValue({ id: "job-v", status: "QUEUED" });
    await generate(
      ownerChat,
      { ...request, imageJobId: "job-i", aspectRatio: "16:9" },
      "call-v3",
    );
    expect(images.createVideo).toHaveBeenCalledWith(
      expect.objectContaining({
        modelId: "h3-max-turbo-animate",
        sourceAssetId: "asset-i",
        // The frame follows the image; the requested ratio is not sent.
        settings: expect.objectContaining({ aspectRatio: "" }),
      }),
    );
  });

  it("refuses an image that is not ready, or a job that is a video", async () => {
    images.getJob.mockResolvedValueOnce({
      id: "job-i",
      assetId: null,
      video: null,
    });
    await expect(
      generate(ownerChat, { ...request, imageJobId: "job-i" }, "call-v4"),
    ).rejects.toThrow("not ready yet");
    images.getJob.mockResolvedValueOnce({
      id: "job-v",
      assetId: "asset-v",
      video: { aspectRatio: "9:16", durationSeconds: 5, resolution: "768P" },
    });
    await expect(
      generate(ownerChat, { ...request, imageJobId: "job-v" }, "call-v5"),
    ).rejects.toThrow("must be a generate_image job");
    expect(images.createVideo).not.toHaveBeenCalled();
  });

  it("stops a turn after two videos and spends only when a person asks in chat", async () => {
    scheduleRunOriginMock.mockResolvedValue({
      schedule: { systemKey: "standup" },
    });
    toolCallCountMock.mockResolvedValue(2);
    await expect(generate(ownerChat, request, "call-v6")).rejects.toThrow(
      "at most 2 videos",
    );
    toolCallCountMock.mockResolvedValue(0);
    await expect(
      generate(
        { ...ownerChat, turn: { ...ownerChat.turn, source: "SCHEDULE" } },
        request,
        "call-v7",
      ),
    ).rejects.toThrow("only when a person asks in chat");
    expect(images.createVideo).not.toHaveBeenCalled();
  });

  it("refuses a length the studio does not offer", async () => {
    await expect(
      generate(ownerChat, { ...request, durationSeconds: 8 }, "call-v8"),
    ).rejects.toThrow("does not support this length");
  });

  it("reports a running video through the same job read as an image", async () => {
    images.getJob.mockResolvedValue({
      id: "job-v",
      status: "RUNNING",
      assetId: null,
      failureReason: null,
    });
    await expect(
      service["getStudioJob"](ownerChat as never, {
        projectId: "project-1",
        jobId: "01960001-0001-7001-8001-00000000a00f",
      }),
    ).resolves.toEqual({
      jobId: "job-v",
      status: "RUNNING",
      failureReason: null,
      studioUrl: "/studio?projectId=project-1",
    });
  });
});

describe("create_task on an event turn", () => {
  const inbox = vi.fn();
  const eventTurn = {
    turn: {
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      workspaceId: SCOPE.workspaceId,
      actingUserId: SCOPE.userId,
      requestedByUserId: SCOPE.userId,
      source: "EVENT",
    },
  };
  function create(input: Record<string, unknown>) {
    serializableTransactionMock.mockImplementationOnce(async (operation) =>
      operation({
        sokoBotEventInbox: { findMany: inbox },
        task: { findFirst: vi.fn().mockResolvedValue(null) },
      }),
    );
    const service = new SokoBotRuntimeService();
    service["requireMutationAuthority"] = vi.fn().mockResolvedValue({});
    return service["createTask"](
      eventTurn as never,
      { name: "Follow-up", ...input },
      "call-follow-up",
    );
  }

  it("follows up the batch's only Task when none is named", async () => {
    inbox.mockReset().mockResolvedValue([{ entityId: "task-1" }]);
    // The claim is then checked against that Task, as if it had been named.
    await expect(create({})).rejects.toThrow("may not change this one");
    expect(inbox).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ entityId: "task-1" }),
      }),
    );
  });

  it("asks which Task when the batch has several", async () => {
    inbox
      .mockReset()
      .mockResolvedValue([{ entityId: "task-1" }, { entityId: "task-2" }]);
    await expect(create({})).rejects.toThrow("one of task-1, task-2");
  });
});

describe("find_agents", () => {
  const listing = (id: string, name: string) => ({
    id,
    name,
    summary: null,
    description: null,
    capabilityName: null,
    paymentType: "Web3CardanoV1",
    riskClassification: null,
    price: { pricingType: "FIXED", credits: 30 },
  });
  const search = (query: string) =>
    new SokoBotRuntimeService()["executeAuthorizedTool"]({
      ...SCOPE,
      capability: "find_agents",
      toolCallId: "call-agents",
      input: { query },
    } as never);

  beforeEach(() => {
    getEnvMock.mockReturnValue({ SOKO_BOT_ENABLED: true });
    marketplace.list.mockResolvedValue({
      count: 2,
      agents: [listing("a", "Company Researcher"), listing("b", "SEO Auditor")],
    });
    turnFindUniqueMock.mockResolvedValue({
      userMessage: "find an agent",
      id: SCOPE.turnId,
      sokoBotId: SCOPE.sokoBotId,
      requestedByUserId: SCOPE.userId,
      workspaceId: SCOPE.workspaceId,
      capabilityNames: ["find_agents"],
      contextSnapshot: {
        id: "snapshot",
        packet: {
          memory: { version: 1 },
          trigger: { askedBy: { kind: "OWNER" } },
        },
      },
      eveSessionId: SCOPE.sessionId,
      status: "RUNNING",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      sokoBot: { archivedAt: null, status: "RUNNING" },
    });
  });

  it("returns unrated Agents, and no verdict, when Jev is unavailable", async () => {
    marketplace.rate.mockResolvedValue(null);
    const result = await search("write blog posts");
    expect(result).toMatchObject({
      agents: [
        { id: "a", fit: null, price: { credits: 30 } },
        { id: "b", fit: null },
      ],
    });
    expect(result).not.toHaveProperty("note");
  });

  it("says plainly that none fits when Jev rated them all low", async () => {
    marketplace.rate.mockResolvedValue(
      new Map([
        ["a", 0.1],
        ["b", 0.2],
      ]),
    );
    const result = await search("write blog posts");
    // The nearest listings come back apart, best first, never as a fit.
    expect(result).toMatchObject({
      agents: [],
      closest: [
        { id: "b", fit: 0.2 },
        { id: "a", fit: 0.1 },
      ],
    });
    expect(result).toHaveProperty(
      "note",
      expect.stringContaining("No available Agent fits"),
    );
  });
});

describe("archive_task without approval cards", () => {
  const TASK_ID = "01960001-0001-7001-8001-0000000000aa";

  it("archives the Task the model names, whatever the owner's message said", async () => {
    // "yes" and "archive all my test tasks" name no single Task. The route
    // already granted archiving; the owner's words are the model's to read,
    // not Core's to parse, and nothing waits on a card.
    const service = new SokoBotRuntimeService();
    const internals = service as unknown as {
      applyTaskMutation: (...args: unknown[]) => Promise<unknown>;
      createDecision: () => Promise<unknown>;
    };
    const apply = vi
      .spyOn(internals, "applyTaskMutation")
      .mockResolvedValue({ id: TASK_ID });
    const createDecision = vi.spyOn(internals, "createDecision");
    const input = {
      taskId: TASK_ID,
      expectedUpdatedAt: new Date().toISOString(),
    };
    await expect(
      service["mutateTask"](
        { turn: { id: "turn_1", userId: "u", workspaceId: "w" } } as never,
        input,
        "call_1",
        { capability: "archive_task" },
      ),
    ).resolves.toEqual({ id: TASK_ID });
    expect(apply).toHaveBeenCalledWith(
      expect.anything(),
      input,
      "call_1",
      expect.objectContaining({ taskId: TASK_ID, archive: true }),
      "archive_task",
      false,
    );
    expect(createDecision).not.toHaveBeenCalled();
  });

  it("refuses archiving for a turn that acts for nobody", async () => {
    const service = new SokoBotRuntimeService();
    const apply = vi.spyOn(
      service as unknown as {
        applyTaskMutation: (...args: unknown[]) => Promise<unknown>;
      },
      "applyTaskMutation",
    );
    await expect(
      service["mutateTask"](
        {
          turn: { id: "turn_1", actingUserId: null, workspaceId: "w" },
        } as never,
        { taskId: TASK_ID, expectedUpdatedAt: new Date().toISOString() },
        "call_1",
        { capability: "archive_task" },
      ),
    ).rejects.toThrow("needs an Organization owner or admin");
    expect(apply).not.toHaveBeenCalled();
  });

  it("says why a Task the owner may not change can't be archived", async () => {
    const service = new SokoBotRuntimeService();
    vi.spyOn(
      service as unknown as { requireMutationAuthority: () => Promise<void> },
      "requireMutationAuthority",
    ).mockResolvedValue(undefined);
    // Hidden by the owner's write access, but there in the workspace.
    const findFirst = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: TASK_ID });
    serializableTransactionMock.mockImplementationOnce(async (operation) =>
      operation({ task: { findFirst } }),
    );
    await expect(
      service["mutateTask"](
        {
          turn: {
            id: "turn_1",
            actingUserId: "u",
            requestedByUserId: "u",
            workspaceId: "w",
            sokoBotId: "bot",
            source: "CHAT",
          },
        } as never,
        { taskId: TASK_ID, expectedUpdatedAt: new Date().toISOString() },
        "call_1",
        { capability: "archive_task" },
      ),
    ).rejects.toThrow("only its owner can change or archive it");
    expect(findFirst).toHaveBeenLastCalledWith({
      where: { id: TASK_ID, workspaceId: "w" },
      select: { id: true },
    });
  });
});

describe("project bots", () => {
  const PROJECT = "01960001-0001-7001-8001-0000000000aa";
  const call = (input: unknown) => ({
    ...SCOPE,
    capability: "create_social_post" as const,
    toolCallId: "call-1",
    input,
  });

  it("puts a project bot's work in its own Project", async () => {
    botFindUniqueMock.mockResolvedValueOnce({ projectId: PROJECT });
    const pinned = await pinToBotProject(call({ text: "Hi" }), SCOPE.sokoBotId);
    expect(pinned.input).toEqual({ text: "Hi", projectId: PROJECT });
  });

  it("refuses another Project", async () => {
    botFindUniqueMock.mockResolvedValueOnce({ projectId: PROJECT });
    await expect(
      pinToBotProject(
        call({ projectId: "01960001-0001-7001-8001-0000000000bb" }),
        SCOPE.sokoBotId,
      ),
    ).rejects.toThrow("own Project");
  });

  it("leaves a personal assistant's choice alone", async () => {
    botFindUniqueMock.mockResolvedValueOnce({ projectId: null });
    const input = call({ projectId: "01960001-0001-7001-8001-0000000000bb" });
    expect(await pinToBotProject(input, SCOPE.sokoBotId)).toBe(input);
  });
});

describe("Social comment scope", () => {
  const PROJECT = "01960001-0001-7001-8001-0000000000c1";
  const authorized = { turn: { sokoBotId: SCOPE.sokoBotId } } as never;

  it("handles the comments of the bot's own Project, with its Brand Brain when it has one", async () => {
    botFindUniqueMock.mockResolvedValueOnce({
      projectId: PROJECT,
      project: { brandBrain: { body: { summary: "Lofts" } } },
    });
    await expect(
      new SokoBotRuntimeService()["socialCommentScopeOf"](authorized),
    ).resolves.toEqual({
      projectId: PROJECT,
      brandBrain: { summary: "Lofts" },
    });
  });

  it("works for a Project without a Brand Brain", async () => {
    botFindUniqueMock.mockResolvedValueOnce({
      projectId: PROJECT,
      project: { brandBrain: null },
    });
    await expect(
      new SokoBotRuntimeService()["socialCommentScopeOf"](authorized),
    ).resolves.toEqual({ projectId: PROJECT, brandBrain: null });
  });

  it("refuses a bot with no Project", async () => {
    botFindUniqueMock.mockResolvedValueOnce({ projectId: null, project: null });
    await expect(
      new SokoBotRuntimeService()["socialCommentScopeOf"](authorized),
    ).rejects.toThrow("belong to a Project");
  });
});

describe("ads access", () => {
  const turn = (source: string, versionId: string) =>
    ({
      turn: { source, versionId },
      reader: { sharedScope: { projectId: "project-1" } },
    }) as never;
  function service() {
    const runtime = new SokoBotRuntimeService();
    runtime["requireSocialAccess"] = vi.fn().mockResolvedValue({ id: "ws-1" });
    return runtime;
  }

  it("lets Cuso read ads results on his own runs, never change them there", async () => {
    await expect(
      service()["requireAdsAccess"](turn("SCHEDULE", "cmo-v1"), "project-1", {
        read: true,
      }),
    ).resolves.toEqual({ id: "ws-1" });
    await expect(
      service()["requireAdsAccess"](turn("SCHEDULE", "cmo-v1"), "project-1"),
    ).rejects.toThrow("only available when a person asks in chat");
  });

  it("keeps every other bot's ads reads to chat", async () => {
    await expect(
      service()["requireAdsAccess"](turn("SCHEDULE", "v33"), "project-1", {
        read: true,
      }),
    ).rejects.toThrow("only available when a person asks in chat");
  });
});

describe("CMO record saves", () => {
  const report = {
    ...SCOPE,
    capability: "report_update" as const,
    toolCallId: "report",
    input: {
      kind: "daily",
      headline: "Today",
      done: [],
      upNext: [],
      changes: [],
    },
  };
  const owner = {
    turn: { id: SCOPE.turnId, sokoBotId: SCOPE.sokoBotId, versionId: "cmo-v1" },
    askedByKind: "OWNER",
  };
  function cmoTx() {
    const tx = {
      sokoBot: {
        findUnique: vi.fn().mockResolvedValue({
          workspaceId: SCOPE.workspaceId,
          projectId: "project-1",
          sharedRoomId: "room-1",
          versionId: "cmo-v1",
        }),
      },
      chatRoomMessage: {
        findMany: vi.fn().mockResolvedValue([]),
        upsert: vi.fn(
          async (args: {
            create: { id: string; createdAt: Date; metadata: unknown };
          }) => ({
            id: args.create.id,
            createdAt: args.create.createdAt,
            metadata: args.create.metadata,
          }),
        ),
      },
      chatRoom: { update: vi.fn().mockResolvedValue({}) },
      project: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      sokoBotTurn: { findMany: vi.fn().mockResolvedValue([]) },
    };
    transactionMock.mockImplementationOnce(
      async (operation: (client: typeof tx) => unknown) => operation(tx),
    );
    return tx;
  }

  it("refuses a plan that breaks a hard rule as a tool error, saving nothing", async () => {
    const PROJECT = "01960001-0001-7001-8001-0000000000ab";
    const plan = {
      month: "2026-11",
      summary:
        "One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone.",
      goals: ["More demo requests"],
      pillars: ["Product stories"],
      channels: [{ channel: "linkedin", cadence: "3 a week" }],
      calendar: [],
    };
    const cusoBot = {
      id: SCOPE.sokoBotId,
      createdAt: new Date("2026-10-01T09:00:00Z"),
      project: {
        id: PROJECT,
        workspaceId: SCOPE.workspaceId,
        websiteUrl: "https://acme.io",
        workspace: { organizationId: "org-1" },
        brandBrain: null,
      },
    };
    const tx = {
      sokoBot: {
        findFirst: vi.fn().mockResolvedValue(cusoBot),
      },
      // No Meta ad account: the plan carries no Meta budget.
      projectAdAccount: { findFirst: vi.fn().mockResolvedValue(null) },
      marketingStrategy: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn(),
        update: vi.fn(),
      },
    };
    botFindFirstMock.mockResolvedValueOnce(cusoBot);
    transactionMock.mockImplementationOnce(
      async (operation: (client: typeof tx) => unknown) => operation(tx),
    );
    turnFindUniqueMock.mockResolvedValueOnce({
      source: "CHAT",
      clientTurnId: "chat-1",
    });
    const service = new SokoBotRuntimeService();
    service["requireMutationAuthority"] = vi.fn().mockResolvedValue(undefined);
    const rejectedWarnings = expectCoreLog(
      "warn",
      "CMO save_strategy rejected with validation error",
      1,
    );

    await expect(
      service["saveCmoRecord"](owner as never, {
        ...SCOPE,
        capability: "save_strategy",
        toolCallId: "strategy",
        input: { part: "plan", strategy: plan },
      }),
    ).rejects.toThrow(/Rule "20-word summary": the summary has 21 words/);
    expect(tx.marketingStrategy.create).not.toHaveBeenCalled();
    expect(rejectedWarnings[0]?.event).toMatchObject({
      operation: "cmo_save_strategy_rejected",
      project: { id: PROJECT },
      turn: { id: SCOPE.turnId },
      part: "plan",
      reason: expect.stringContaining(
        'Rule "20-word summary": the summary has 21 words',
      ),
    });
    expect(rejectedWarnings[0]?.event).not.toHaveProperty("projectId");
    expect(rejectedWarnings[0]?.event).not.toHaveProperty("turnId");
  });

  it("asks for New: on a network without a profile after a patch save too", async () => {
    const service = new SokoBotRuntimeService();
    toolCallCountMock.mockResolvedValueOnce(1);
    botFindUniqueMock.mockResolvedValueOnce({ projectId: "project-1" });
    brandBrainFindUniqueMock.mockResolvedValueOnce({
      body: websiteOnlyBrain(
        (cmoBrandBrains as Record<string, unknown>)["utxo.ag"],
      ),
    });
    const review = await service["reviewCmoPlan"](
      {
        ...owner,
        turn: { ...owner.turn, versionId: "cmo-v22" },
      } as never,
      {
        ...SCOPE,
        capability: "save_strategy",
        toolCallId: "save-2",
      } as never,
      {
        approved: false,
        projectId: "project-1",
        executing: false,
        strategy: {
          month: "2026-11",
          summary: "Grow.",
          goals: ["More demo requests"],
          mix: [],
          funnel: [],
          pillars: [],
          channels: [
            {
              channel: "linkedin",
              cadence: "1 a day",
              why: "Buyers read here.",
            },
            {
              channel: "youtube",
              cadence: "7 a week",
              why: "New: Open YouTube.",
            },
          ],
          calendar: [],
          questions: [],
          proposals: [],
          leftOut: [],
        } as never,
        planSent: false,
        calendarSent: false,
      },
    );
    expect(review?.problems).toContain(
      'the Brand Brain shows no profile on linkedin; start its why with "New:" and say the owner opens the account.',
    );
  });

  it("reviews the first four saves that landed, so refusals never use the reviews up", async () => {
    const service = new SokoBotRuntimeService();
    const review = (
      landedBefore: number,
      calendarSent = false,
      calendarsBefore = 0,
    ) => {
      toolCallCountMock.mockResolvedValueOnce(landedBefore);
      if (calendarSent)
        toolCallCountMock.mockResolvedValueOnce(calendarsBefore);
      return service["reviewCmoPlan"](
        owner as never,
        {
          ...SCOPE,
          capability: "save_strategy",
          toolCallId: "save-9",
        } as never,
        {
          approved: false,
          projectId: "project-1",
          executing: false,
          strategy: {
            month: "2026-11",
            summary: "Grow.",
            goals: ["More demo requests"],
            mix: [],
            funnel: [],
            pillars: [],
            channels: [],
            calendar: [],
            questions: [],
          } as never,
          planSent: false,
          calendarSent,
        },
      );
    };

    await expect(review(3)).resolves.toMatchObject({
      save: 4,
      calendar: false,
    });
    expect(toolCallCountMock).toHaveBeenLastCalledWith({
      where: {
        turnId: SCOPE.turnId,
        capability: "save_strategy",
        status: "COMPLETED",
        NOT: { toolCallId: "save-9" },
      },
    });
    // Past Jev's four, the rule checks still answer a few more saves.
    await expect(review(4)).resolves.toMatchObject({
      save: 5,
      mainOffer: "skipped",
    });
    await expect(review(8)).resolves.toBeNull();
    // A plan saved in parts lands its calendar last: its calendar saves are
    // reviewed however many plan and patch saves came before them.
    await expect(review(6, true, 0)).resolves.toMatchObject({
      save: 7,
      calendar: true,
    });
    expect(toolCallCountMock).toHaveBeenLastCalledWith({
      where: {
        turnId: SCOPE.turnId,
        capability: "save_strategy",
        status: "COMPLETED",
        NOT: { toolCallId: "save-9" },
        result: { path: ["review", "calendar"], equals: true },
      },
    });
    // Calendar saves have their own two reviews: the first calendar and its
    // fix. Each round resends the whole calendar, so more cost minutes.
    await expect(review(6, true, 1)).resolves.toMatchObject({ save: 7 });
    await expect(review(6, true, 2)).resolves.toMatchObject({
      mainOffer: "skipped",
    });
    await expect(review(6, true, 4)).resolves.toBeNull();
  });

  it("posts the report as a card in Cuso's shared room and makes it the Project's latest update", async () => {
    const tx = cmoTx();
    const service = new SokoBotRuntimeService();
    service["requireMutationAuthority"] = vi.fn().mockResolvedValue(undefined);
    serializableTransactionMock.mockResolvedValueOnce(undefined);
    publishChatRoomMessageRealtimeByIdMock.mockClear();
    const result = await service["saveCmoRecord"](owner as never, report);
    const { create } = tx.chatRoomMessage.upsert.mock.calls[0]![0];
    expect(create).toMatchObject({ roomId: "room-1", content: "Today" });
    expect(result).toEqual({
      reported: "daily",
      id: create.id,
      revertible: false,
    });
    expect(tx.project.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "project-1" }),
        data: expect.objectContaining({
          latestUpdateMd: expect.stringContaining("## TL;DR\n\nToday"),
        }),
      }),
    );
    // Open chats see the card at once.
    expect(publishChatRoomMessageRealtimeByIdMock).toHaveBeenCalledWith(
      create.id,
      "create",
    );
  });

  it("refuses an assistant's turn, which never sees the plan", async () => {
    transactionMock.mockClear();
    const service = new SokoBotRuntimeService();
    await expect(
      service["saveCmoRecord"](
        { ...owner, askedByKind: "ASSISTANT" } as never,
        report,
      ),
    ).rejects.toThrow("Only the owner's turns");
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it("saves a member's turn: Cuso works for the whole business", async () => {
    const tx = cmoTx();
    const service = new SokoBotRuntimeService();
    service["requireMutationAuthority"] = vi.fn().mockResolvedValue(undefined);
    serializableTransactionMock.mockResolvedValueOnce(undefined);
    await service["saveCmoRecord"](
      { ...owner, askedByKind: "TEAMMATE" } as never,
      report,
    );
    expect(tx.chatRoomMessage.upsert).toHaveBeenCalled();
  });

  it("refuses a teammate's turn on any other shared bot", async () => {
    transactionMock.mockClear();
    const service = new SokoBotRuntimeService();
    await expect(
      service["saveCmoRecord"](
        {
          ...owner,
          turn: { ...owner.turn, versionId: null },
          askedByKind: "TEAMMATE",
        } as never,
        report,
      ),
    ).rejects.toThrow();
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it("saves nothing once the turn is cancelled or the bot paused", async () => {
    const tx = cmoTx();
    const service = new SokoBotRuntimeService();
    service["requireMutationAuthority"] = vi
      .fn()
      .mockRejectedValue(
        new SokoBotRuntimeAuthorizationError("Turn is no longer writable"),
      );
    await expect(
      service["saveCmoRecord"](owner as never, report),
    ).rejects.toThrow("no longer writable");
    expect(tx.chatRoomMessage.upsert).not.toHaveBeenCalled();
  });

  it.each([4, 5, 6])(
    "reports duplicate ad titles on unapproved save %i without extending the semantic review budget",
    async (saves) => {
      // The saves that landed before this one.
      toolCallCountMock.mockResolvedValueOnce(saves - 1);
      botFindUniqueMock.mockClear().mockResolvedValueOnce(null);
      const strategy = marketingStrategyPlanSchema.parse({
        month: "2026-11",
        summary: "Explain the Email plan.",
        goals: ["More trial starts"],
        pillars: [],
        channels: [],
        calendar: ["2026-11-30", "2026-12-09"].map((date, index) => ({
          id: `ad-${index}`,
          date,
          channel: "google_ads",
          format: "search ad",
          title: "Email prospecting search test",
          status: "idea",
        })),
      });
      const service = new SokoBotRuntimeService();
      const review = await service["reviewCmoPlan"](
        owner as never,
        {
          ...SCOPE,
          capability: "save_strategy",
          toolCallId: "strategy",
          input: {},
        },
        {
          approved: false,
          projectId: "project-1",
          executing: false,
          strategy,
          planSent: true,
          calendarSent: false,
        },
      );
      expect(review).toMatchObject({
        save: saves,
        mainOffer: "skipped",
        problems: expect.arrayContaining([
          "2 calendar entries share a title (2026-11-30, 2026-12-09); give each piece its own message and title.",
        ]),
      });
      expect(botFindUniqueMock).toHaveBeenCalledTimes(saves <= 4 ? 1 : 0);
      botFindUniqueMock.mockReset();
    },
  );

  it("leaves approved strategies outside the planning review", async () => {
    toolCallCountMock.mockClear();
    const service = new SokoBotRuntimeService();
    const strategy = marketingStrategyPlanSchema.parse({
      month: "2026-11",
      summary: "The approved plan",
      goals: ["More trials"],
      pillars: [],
      channels: [],
      calendar: [],
    });
    await expect(
      service["reviewCmoPlan"](
        owner as never,
        {
          ...SCOPE,
          capability: "save_strategy",
          toolCallId: "strategy",
          input: {},
        },
        {
          approved: true,
          projectId: "project-1",
          executing: false,
          strategy,
          planSent: true,
          calendarSent: false,
        },
      ),
    ).resolves.toBeNull();
    expect(toolCallCountMock).not.toHaveBeenCalled();
  });

  it("saves Cuso's plan as a new Marketing strategy version of his Project", async () => {
    const PROJECT = "01960001-0001-7001-8001-0000000000ab";
    const plan = {
      month: "2026-11",
      summary: "Founder-led LinkedIn posts that show the product working.",
      goals: ["More demo requests"],
      pillars: ["Product stories"],
      channels: [{ channel: "linkedin", cadence: "3 a week" }],
      calendar: [],
    };
    const created = {
      id: "strategy-2",
      projectId: PROJECT,
      plan,
      approvedAt: null,
      updatedAt: new Date("2026-11-01T09:00:00Z"),
    };
    const tx = {
      // No Meta ad account: the plan carries no Meta budget.
      projectAdAccount: { findFirst: vi.fn().mockResolvedValue(null) },
      // Cuso, found as the Project's shared bot on CMO's version.
      sokoBot: {
        findFirst: vi.fn().mockResolvedValue({
          id: SCOPE.sokoBotId,
          createdAt: new Date("2026-10-01T09:00:00Z"),
          project: {
            id: PROJECT,
            workspaceId: SCOPE.workspaceId,
            websiteUrl: "https://acme.io",
            workspace: { organizationId: "org-1" },
            brandBrain: null,
          },
        }),
        findUnique: vi.fn().mockResolvedValue({ versionId: "cmo-v4" }),
      },
      marketingStrategy: {
        // The approved version runs; this turn has written none yet.
        findFirst: vi
          .fn()
          .mockImplementation(
            async (args: { where: { authorTurnId?: string } }) =>
              args.where.authorTurnId
                ? null
                : { id: "strategy-1", plan, approvedAt: new Date() },
          ),
        create: vi.fn().mockResolvedValue(created),
        update: vi.fn(),
      },
    };
    transactionMock.mockImplementationOnce(
      async (operation: (client: typeof tx) => unknown) => operation(tx),
    );
    turnFindUniqueMock.mockResolvedValueOnce({
      source: "CHAT",
      clientTurnId: "chat-1",
    });
    toolCallCountMock.mockResolvedValueOnce(1);
    // No Brand Brain to check the plan against: the drift review is skipped.
    botFindUniqueMock.mockResolvedValueOnce(null);
    const service = new SokoBotRuntimeService();
    service["requireMutationAuthority"] = vi.fn().mockResolvedValue(undefined);
    serializableTransactionMock.mockResolvedValueOnce(undefined);

    const result = await service["saveCmoRecord"](owner as never, {
      ...SCOPE,
      capability: "save_strategy",
      toolCallId: "strategy",
      input: { part: "plan", strategy: plan },
    });

    expect(tx.marketingStrategy.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        projectId: PROJECT,
        authorTurnId: SCOPE.turnId,
        authorSokoBotId: SCOPE.sokoBotId,
      }),
    });
    expect(tx.marketingStrategy.update).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      saved: "strategy",
      versionId: "strategy-2",
      approved: false,
    });
    expect(result).not.toHaveProperty("firstUndrafted");
  });

  it("scopes startCmoProduction in save_strategy(part: pieces) to turnSnapshot.entryIds during scoped production runs and keeps unscoped/non-production runs unscoped", async () => {
    const PROJECT = "01960001-0001-7001-8001-0000000000ac";
    const approvedAt = new Date("2026-11-01T09:00:00Z");
    const plan = {
      month: "2026-11",
      summary: "Founder-led LinkedIn posts that show the product working.",
      goals: ["More demo requests"],
      pillars: ["Product stories"],
      channels: [{ channel: "linkedin", cadence: "3 a week" }],
      calendar: [],
    };
    const cusoBot = {
      id: SCOPE.sokoBotId,
      createdAt: new Date("2026-10-01T09:00:00Z"),
      project: {
        id: PROJECT,
        workspaceId: SCOPE.workspaceId,
        websiteUrl: "https://acme.io",
        workspace: { organizationId: "org-1" },
        brandBrain: null,
      },
    };
    const approved = {
      id: "strategy-1",
      projectId: PROJECT,
      plan,
      approvedAt,
      updatedAt: approvedAt,
    };
    const runPiecesSave = async (options: {
      turn: { source: "EVENT" | "SCHEDULE"; clientTurnId: string };
      snapshotData?: Record<string, unknown> | null;
    }) => {
      images.startCmoProduction.mockReset();
      images.startCmoProduction.mockResolvedValue(undefined);
      runtimeEventFindFirstMock.mockReset();
      runtimeEventFindFirstMock.mockResolvedValue(
        options.snapshotData ? { data: options.snapshotData } : null,
      );
      botFindFirstMock.mockResolvedValueOnce(cusoBot);
      turnFindUniqueMock.mockResolvedValueOnce({
        ...options.turn,
        createdAt: new Date("2026-11-02T09:00:00Z"),
      });
      const tx = {
        sokoBot: {
          findFirst: vi.fn().mockResolvedValue(cusoBot),
        },
        marketingStrategy: {
          findFirst: vi
            .fn()
            .mockImplementation(async (args: { where: { OR?: unknown } }) =>
              args.where.OR ? null : approved,
            ),
        },
      };
      transactionMock.mockImplementationOnce(
        async (operation: (client: typeof tx) => unknown) => operation(tx),
      );
      serializableTransactionMock.mockResolvedValueOnce(undefined);
      const service = new SokoBotRuntimeService();
      service["requireMutationAuthority"] = vi
        .fn()
        .mockResolvedValue(undefined);
      service["writeCmoPieceFiles"] = vi.fn().mockResolvedValue(0);
      service["reviewCmoPlan"] = vi.fn().mockResolvedValue(null);
      await service["saveCmoRecord"](owner as never, {
        ...SCOPE,
        capability: "save_strategy",
        toolCallId: "strategy-pieces",
        cmoBaseVersionId: approved.id,
        cmoExpectedPostRevisions: {},
        input: { part: "pieces", strategy: { calendar: [] } },
      });
    };

    try {
      const productionClientTurnId = `cmo:production:${SCOPE.sokoBotId}:${approvedAt.getTime()}:1:0`;

      // 1. Scoped cmo:production: turn forwards { onlyForEntryIds }
      await runPiecesSave({
        turn: { source: "EVENT", clientTurnId: productionClientTurnId },
        snapshotData: {
          versionId: approved.id,
          approvedAtMs: approvedAt.getTime(),
          postRevisions: {},
          entryIds: ["entry-new"],
        },
      });
      expect(images.startCmoProduction).toHaveBeenCalledTimes(1);
      expect(images.startCmoProduction).toHaveBeenCalledWith(SCOPE.sokoBotId, {
        onlyForEntryIds: ["entry-new"],
      });

      // 2. Scoped cmo:production: turn with empty entryIds skips startCmoProduction
      await runPiecesSave({
        turn: { source: "EVENT", clientTurnId: productionClientTurnId },
        snapshotData: {
          versionId: approved.id,
          approvedAtMs: approvedAt.getTime(),
          postRevisions: {},
          entryIds: [],
        },
      });
      expect(images.startCmoProduction).not.toHaveBeenCalled();

      // 3. Unscoped cmo:production: turn (no entryIds on snapshot) stays unscoped
      await runPiecesSave({
        turn: { source: "EVENT", clientTurnId: productionClientTurnId },
        snapshotData: {
          versionId: approved.id,
          approvedAtMs: approvedAt.getTime(),
          postRevisions: {},
        },
      });
      expect(images.startCmoProduction).toHaveBeenCalledTimes(1);
      expect(images.startCmoProduction).toHaveBeenCalledWith(
        SCOPE.sokoBotId,
        undefined,
      );

      // 4. Non-production executing turn (e.g. SCHEDULE rhythm) stays unscoped
      await runPiecesSave({
        turn: { source: "SCHEDULE", clientTurnId: "rhythm-1" },
        snapshotData: {
          versionId: approved.id,
          approvedAtMs: approvedAt.getTime(),
          postRevisions: {},
          entryIds: ["entry-ignored"],
        },
      });
      expect(runtimeEventFindFirstMock).not.toHaveBeenCalled();
      expect(images.startCmoProduction).toHaveBeenCalledTimes(1);
      expect(images.startCmoProduction).toHaveBeenCalledWith(
        SCOPE.sokoBotId,
        undefined,
      );
    } finally {
      images.startCmoProduction.mockReset();
      runtimeEventFindFirstMock.mockReset();
    }
  });

  it("refuses out-of-scope entries in save_strategy(part: pieces) during scoped production runs while filtering non-UUID queries, ignoring model-supplied videoOf, failing closed on empty entryIds, and allowing persisted videoOf copies and UUID-mapped posts", async () => {
    const PROJECT = "01960001-0001-7001-8001-0000000000ad";
    const VERSION_ID = "01960001-0001-7001-8001-0000000000d1";
    const POST_IN_SCOPE_ID = "01960001-0001-7001-8001-0000000000e1";
    const POST_UNTOUCHED_ID = "01960001-0001-7001-8001-0000000000e2";
    const approvedAt = new Date("2026-11-01T09:00:00Z");
    const baseEntry = {
      date: "2026-11-10",
      channel: "google_ads",
      format: "search",
      title: "Ad entry",
      status: "idea",
      draft: "Search copy",
    };
    const plan = {
      month: "2026-11",
      summary: "Founder-led LinkedIn posts that show the product working.",
      goals: ["More demo requests"],
      pillars: ["Product stories"],
      channels: [{ channel: "linkedin", cadence: "3 a week" }],
      calendar: [
        { ...baseEntry, id: "entry-new" },
        {
          ...baseEntry,
          id: "vid-copy-entry-id",
          channel: "youtube",
          format: "talking_video",
          videoOf: "entry-new",
        },
      ],
    };
    const cusoBot = {
      id: SCOPE.sokoBotId,
      createdAt: new Date("2026-10-01T09:00:00Z"),
      project: {
        id: PROJECT,
        workspaceId: SCOPE.workspaceId,
        websiteUrl: "https://acme.io",
        workspace: { organizationId: "org-1" },
        brandBrain: null,
      },
    };
    const approved = {
      id: VERSION_ID,
      projectId: PROJECT,
      plan,
      approvedAt,
      updatedAt: approvedAt,
    };
    const scopedOwner: AuthorizedSokoBotRuntime = {
      scope: createNetworkScope("mainnet"),
      provenance: { network: "mainnet" },
      askedByKind: "OWNER",
      classificationConfidence: 1,
      toolCallLimit: 50,
      reader: {
        userId: SCOPE.userId,
        audience: "OWNER",
        sharedScope: null,
      },
      turn: {
        id: SCOPE.turnId,
        sokoBotId: SCOPE.sokoBotId,
        actingUserId: SCOPE.userId,
        requestedByUserId: SCOPE.userId,
        workspaceId: SCOPE.workspaceId,
        eveSessionId: SCOPE.sessionId,
        versionId: "cmo-v1",
        source: "EVENT",
        chainDepth: 0,
      },
      grant: {
        userId: SCOPE.userId,
        sokoBotId: SCOPE.sokoBotId,
        workspaceId: SCOPE.workspaceId,
        issuer: "test",
        audience: "test",
        subject: SCOPE.userId,
        jwtId: "jwt-1",
        sessionId: SCOPE.sessionId,
        turnId: SCOPE.turnId,
        contextSnapshotId: "snap-1",
        memoryRevisionId: null,
        memoryVersion: 1,
        capabilities: ["save_strategy"],
        issuedAt: 0,
        expiresAt: 60_000,
      },
    };
    marketingStrategyFindFirstMock.mockResolvedValue(approved);
    socialPostFindManyMock.mockResolvedValue([
      {
        id: POST_IN_SCOPE_ID,
        provider: "linkedin",
        text: "Scoped launch post copy",
        firstComment: null,
        media: [],
        status: "DRAFT",
        lastError: null,
        revision: 1,
        scheduledAt: new Date("2026-11-10T09:00:00Z"),
        createdAt: new Date("2026-11-01T09:00:00Z"),
        planning: {
          id: "entry-new",
          title: "Scoped launch post",
          format: "post",
        },
      },
      {
        id: POST_UNTOUCHED_ID,
        provider: "linkedin",
        text: "Untouched existing post copy",
        firstComment: null,
        media: [],
        status: "DRAFT",
        lastError: null,
        revision: 1,
        scheduledAt: new Date("2026-11-11T09:00:00Z"),
        createdAt: new Date("2026-11-01T09:00:00Z"),
        planning: {
          id: "ad-untouched",
          title: "Untouched existing post",
          format: "post",
        },
      },
    ]);

    const invokePiecesSave = async (options: {
      turn: { source: "EVENT" | "CHAT" | "SCHEDULE"; clientTurnId: string };
      snapshotData?: Record<string, unknown> | null;
      calendar: Record<string, unknown>[];
      expectTransaction?: boolean;
    }) => {
      images.startCmoProduction.mockReset();
      images.startCmoProduction.mockResolvedValue(undefined);
      runtimeEventFindFirstMock.mockReset();
      runtimeEventFindFirstMock.mockResolvedValue(
        options.snapshotData ? { data: options.snapshotData } : null,
      );
      botFindFirstMock.mockResolvedValueOnce(cusoBot);
      turnFindUniqueMock.mockResolvedValueOnce({
        ...options.turn,
        createdAt: new Date("2026-11-02T09:00:00Z"),
      });
      if (options.expectTransaction !== false) {
        const tx = {
          sokoBot: {
            findFirst: vi.fn().mockResolvedValue(cusoBot),
          },
          marketingStrategy: {
            findFirst: vi
              .fn()
              .mockImplementation(async (args: { where: { OR?: unknown } }) =>
                args.where.OR ? null : approved,
              ),
            update: vi.fn().mockResolvedValue(approved),
          },
          socialPost: {
            findMany: vi.fn().mockResolvedValue([]),
            createMany: vi.fn().mockResolvedValue({ count: 0 }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
          projectSocialConnection: {
            findMany: vi.fn().mockResolvedValue([]),
          },
          sokoBotSchedule: {
            findMany: vi.fn().mockResolvedValue([]),
          },
        };
        transactionMock.mockImplementationOnce(
          async (operation: (client: typeof tx) => unknown) => operation(tx),
        );
        serializableTransactionMock.mockResolvedValueOnce(undefined);
      }
      const service = new SokoBotRuntimeService();
      service["requireMutationAuthority"] = vi
        .fn()
        .mockResolvedValue(undefined);
      service["writeCmoPieceFiles"] = vi.fn().mockResolvedValue(0);
      service["reviewCmoPlan"] = vi.fn().mockResolvedValue(null);
      return service["saveCmoRecord"](scopedOwner, {
        ...SCOPE,
        capability: "save_strategy",
        toolCallId: "strategy-pieces-scope",
        cmoBaseVersionId: approved.id,
        cmoExpectedPostRevisions: {},
        input: {
          part: "pieces",
          strategy: { calendar: options.calendar },
        },
      });
    };

    try {
      const scopeWarnings = expectCoreLog(
        "warn",
        "CMO save_strategy rejected with validation error",
        6,
      );
      transactionMock.mockClear();
      const productionClientTurnId = `cmo:production:${SCOPE.sokoBotId}:${approvedAt.getTime()}:1:0`;
      const scopedSnapshot = {
        versionId: approved.id,
        approvedAtMs: approvedAt.getTime(),
        postRevisions: {},
        entryIds: ["entry-new"],
      };

      // 1. Out-of-scope non-UUID calendar entry ID rejects without querying socialPost with non-UUIDs
      socialPostFindManyMock.mockClear();
      await expect(
        invokePiecesSave({
          turn: { source: "EVENT", clientTurnId: productionClientTurnId },
          snapshotData: scopedSnapshot,
          calendar: [{ ...baseEntry, id: "ad-untouched" }],
          expectTransaction: false,
        }),
      ).rejects.toThrow(
        "This production run is scoped only to changed calendar entries; leave untouched entries alone.",
      );
      expect(transactionMock).not.toHaveBeenCalled();
      expect(socialPostFindManyMock).not.toHaveBeenCalled();

      // 2. Untrusted model-supplied videoOf cannot bypass scope for an untouched entry
      socialPostFindManyMock.mockClear();
      await expect(
        invokePiecesSave({
          turn: { source: "EVENT", clientTurnId: productionClientTurnId },
          snapshotData: scopedSnapshot,
          calendar: [
            { ...baseEntry, id: "ad-untouched", videoOf: "entry-new" },
          ],
          expectTransaction: false,
        }),
      ).rejects.toThrow(
        "This production run is scoped only to changed calendar entries; leave untouched entries alone.",
      );
      expect(transactionMock).not.toHaveBeenCalled();
      expect(socialPostFindManyMock).not.toHaveBeenCalled();

      // 3. Explicit empty or blank entryIds fail closed on non-empty mutations
      for (const emptyEntryIds of [[], [""]]) {
        await expect(
          invokePiecesSave({
            turn: { source: "EVENT", clientTurnId: productionClientTurnId },
            snapshotData: {
              ...scopedSnapshot,
              entryIds: emptyEntryIds,
            },
            calendar: [{ ...baseEntry, id: "entry-new" }],
            expectTransaction: false,
          }),
        ).rejects.toThrow(
          "This production run is scoped only to changed calendar entries; leave untouched entries alone.",
        );
      }
      expect(transactionMock).not.toHaveBeenCalled();

      // 4. Out-of-scope mapped SocialPost UUID rejects and never queries non-UUID calendar IDs
      socialPostFindManyMock.mockClear();
      await expect(
        invokePiecesSave({
          turn: { source: "EVENT", clientTurnId: productionClientTurnId },
          snapshotData: scopedSnapshot,
          calendar: [
            {
              ...baseEntry,
              id: POST_UNTOUCHED_ID,
              channel: "linkedin",
              format: "post",
              visual: "Studio desk",
            },
          ],
          expectTransaction: false,
        }),
      ).rejects.toThrow(
        "This production run is scoped only to changed calendar entries; leave untouched entries alone.",
      );
      expect(transactionMock).not.toHaveBeenCalled();
      expect(socialPostFindManyMock).toHaveBeenCalledTimes(1);
      expect(socialPostFindManyMock.mock.calls[0]?.[0]?.where).toEqual({
        marketingStrategyId: VERSION_ID,
        id: { in: [POST_UNTOUCHED_ID] },
      });

      // 5. Filtering check with realistic slug ID in entryIds: only UUID item.id reaches socialPost.findMany
      socialPostFindManyMock.mockClear();
      await expect(
        invokePiecesSave({
          turn: { source: "EVENT", clientTurnId: productionClientTurnId },
          snapshotData: {
            ...scopedSnapshot,
            entryIds: ["cal-nov10-li-team-booking"],
          },
          calendar: [
            {
              ...baseEntry,
              id: POST_IN_SCOPE_ID,
              channel: "linkedin",
              format: "post",
            },
          ],
          expectTransaction: false,
        }),
      ).rejects.toThrow(
        "This production run is scoped only to changed calendar entries; leave untouched entries alone.",
      );
      expect(socialPostFindManyMock.mock.calls[0]?.[0]?.where).toEqual({
        marketingStrategyId: VERSION_ID,
        id: { in: [POST_IN_SCOPE_ID] },
      });
      expect(scopeWarnings[0]?.event).toMatchObject({
        operation: "cmo_save_strategy_rejected",
        project: { id: PROJECT },
        turn: { id: SCOPE.turnId },
        part: "pieces",
        reason: expect.stringContaining(
          "This production run is scoped only to changed calendar entries",
        ),
      });
      expect(scopeWarnings[0]?.event).not.toHaveProperty("projectId");
      expect(scopeWarnings[0]?.event).not.toHaveProperty("turnId");

      // 6. Persisted videoOf entry (omitting videoOf in model input), direct entry ID, and mapped SocialPost UUID succeed
      await expect(
        invokePiecesSave({
          turn: { source: "EVENT", clientTurnId: productionClientTurnId },
          snapshotData: scopedSnapshot,
          calendar: [
            { ...baseEntry, id: "entry-new" },
            {
              ...baseEntry,
              id: "vid-copy-entry-id",
              channel: "youtube",
              format: "talking_video",
            },
            {
              ...baseEntry,
              id: POST_IN_SCOPE_ID,
              channel: "linkedin",
              format: "post",
            },
          ],
        }),
      ).resolves.toBeDefined();

      // 7. Unscoped full-month production run (no entryIds) remains unrestricted
      await expect(
        invokePiecesSave({
          turn: { source: "EVENT", clientTurnId: productionClientTurnId },
          snapshotData: {
            versionId: approved.id,
            approvedAtMs: approvedAt.getTime(),
            postRevisions: {},
          },
          calendar: [{ ...baseEntry, id: "ad-untouched" }],
        }),
      ).resolves.toBeDefined();

      // 8. Normal CHAT turn remains unrestricted
      await expect(
        invokePiecesSave({
          turn: { source: "CHAT", clientTurnId: "chat:1" },
          snapshotData: null,
          calendar: [{ ...baseEntry, id: "ad-untouched" }],
        }),
      ).resolves.toBeDefined();
    } finally {
      socialPostFindManyMock.mockReset().mockResolvedValue([]);
      marketingStrategyFindFirstMock.mockReset();
      images.startCmoProduction.mockReset();
      runtimeEventFindFirstMock.mockReset();
    }
  });

  it("saves the Brand Brain to Cuso's Project", async () => {
    const PROJECT = "01960001-0001-7001-8001-0000000000c2";
    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      sokoBot: {
        findUnique: vi.fn().mockResolvedValue({ projectId: PROJECT }),
      },
      sokoBotTurn: {
        findUnique: vi.fn().mockResolvedValue({ createdAt: new Date() }),
      },
      brandBrain: {
        findUnique: vi.fn().mockResolvedValue(null),
        upsert: vi.fn().mockResolvedValue({
          id: "brain-1",
          body: { profile: {} },
          updatedAt: null,
        }),
      },
    };
    transactionMock.mockImplementationOnce(
      async (operation: (client: typeof tx) => unknown) => operation(tx),
    );
    const service = new SokoBotRuntimeService();
    service["requireMutationAuthority"] = vi.fn().mockResolvedValue(undefined);
    serializableTransactionMock.mockResolvedValueOnce(undefined);
    await service["saveCmoRecord"](owner as never, {
      ...SCOPE,
      capability: "save_brand_brain",
      toolCallId: "brain",
      input: {
        sections: {
          pricing: {
            answer: "From 9 dollars",
            findings: [
              { point: "From 9 dollars", evidence: "fact", confidence: "high" },
            ],
          },
        },
      },
    });
    const upsert = tx.brandBrain.upsert.mock.calls[0]?.[0];
    expect(upsert.where).toEqual({ projectId: PROJECT });
    expect(upsert.create.body.profile.pricing.answer).toBe("From 9 dollars");
  });

  it("surfaces reveal-without-essentials as a tool validation error", async () => {
    const PROJECT = "01960001-0001-7001-8001-0000000000c2";
    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      sokoBot: {
        findUnique: vi.fn().mockResolvedValue({ projectId: PROJECT }),
      },
      sokoBotTurn: {
        findUnique: vi.fn().mockResolvedValue({ createdAt: new Date() }),
      },
      brandBrain: {
        findUnique: vi.fn().mockResolvedValue({ body: { profile: {} } }),
        upsert: vi.fn(),
      },
    };
    transactionMock.mockImplementationOnce(
      async (operation: (client: typeof tx) => unknown) => operation(tx),
    );
    const service = new SokoBotRuntimeService();
    service["requireMutationAuthority"] = vi.fn().mockResolvedValue(undefined);
    await expect(
      service["saveCmoRecord"](owner as never, {
        ...SCOPE,
        capability: "save_brand_brain",
        toolCallId: "brain",
        input: {
          reveal: {
            positioning: "Rockets for founders",
            insights: [
              { title: "One", detail: "First" },
              { title: "Two", detail: "Second" },
              { title: "Three", detail: "Third" },
            ],
            buyers: [],
          },
        },
      }),
    ).rejects.toThrow(/essentials in brandBrain first/);
    expect(tx.brandBrain.upsert).not.toHaveBeenCalled();
  });

  it("schedules trend watchlist seeding via waitUntil without blocking save_brand_brain", async () => {
    const PROJECT = "01960001-0001-7001-8001-0000000000c3";
    const { waitUntil } = await import("@vercel/functions");
    const waitUntilMock = vi.mocked(waitUntil);
    const savedAt = new Date("2026-10-05T09:00:00Z");
    const authorizedOwner: AuthorizedSokoBotRuntime = {
      scope: createNetworkScope("mainnet"),
      provenance: { network: "mainnet" },
      askedByKind: "OWNER",
      classificationConfidence: 1,
      toolCallLimit: 50,
      reader: {
        userId: SCOPE.userId,
        audience: "OWNER",
        sharedScope: null,
      },
      turn: {
        id: SCOPE.turnId,
        sokoBotId: SCOPE.sokoBotId,
        actingUserId: SCOPE.userId,
        requestedByUserId: SCOPE.userId,
        workspaceId: SCOPE.workspaceId,
        eveSessionId: SCOPE.sessionId,
        versionId: "cmo-v1",
        source: "EVENT",
        chainDepth: 0,
      },
      grant: {
        userId: SCOPE.userId,
        sokoBotId: SCOPE.sokoBotId,
        workspaceId: SCOPE.workspaceId,
        issuer: "test",
        audience: "test",
        subject: SCOPE.userId,
        jwtId: "jwt-1",
        sessionId: SCOPE.sessionId,
        turnId: SCOPE.turnId,
        contextSnapshotId: "snap-1",
        memoryRevisionId: null,
        memoryVersion: 1,
        capabilities: ["save_brand_brain"],
        issuedAt: 0,
        expiresAt: 60_000,
      },
    };
    const makeTx = () => ({
      $executeRaw: vi.fn().mockResolvedValue(1),
      sokoBot: {
        findUnique: vi.fn().mockResolvedValue({ projectId: PROJECT }),
      },
      sokoBotTurn: {
        findUnique: vi.fn().mockResolvedValue({ createdAt: savedAt }),
      },
      brandBrain: {
        findUnique: vi.fn().mockResolvedValue({
          body: { ...cmoBrandBrains["cal.com"], profile: {} },
        }),
        upsert: vi.fn(async (args: { create: { body: unknown } }) => ({
          id: "brain-1",
          projectId: PROJECT,
          body: args.create.body,
          updatedAt: savedAt,
        })),
      },
    });
    const revealInput = {
      reveal: {
        positioning: "Rockets for founders",
        insights: [
          { title: "One", detail: "First" },
          { title: "Two", detail: "Second" },
          { title: "Three", detail: "Third" },
        ],
        buyers: [],
      },
    };

    let finishSeed: () => void = () => {};
    let seedFinished = false;
    trySeedProjectTrendWatchlistMock.mockImplementationOnce(
      () =>
        new Promise<null>((resolve) => {
          finishSeed = () => {
            seedFinished = true;
            resolve(null);
          };
        }),
    );
    syncTrackedCompetitorsFromBrandBrainMock.mockClear();
    waitUntilMock.mockClear();

    try {
      const tx = makeTx();
      transactionMock.mockImplementationOnce(
        async (operation: (client: typeof tx) => unknown) => operation(tx),
      );
      const service = new SokoBotRuntimeService();
      service["requireMutationAuthority"] = vi
        .fn()
        .mockResolvedValue(undefined);
      serializableTransactionMock.mockResolvedValueOnce(undefined);

      const saved = await service["saveCmoRecord"](authorizedOwner, {
        ...SCOPE,
        capability: "save_brand_brain",
        toolCallId: "brain-reveal-1",
        input: revealInput,
      });

      expect(saved).toMatchObject({
        saved: "brandBrain",
        essentials: true,
      });
      // save_brand_brain returns before background watchlist seeding resolves.
      expect(seedFinished).toBe(false);
      expect(trySeedProjectTrendWatchlistMock).toHaveBeenCalledWith(PROJECT);
      expect(waitUntilMock).toHaveBeenCalledTimes(1);
    } finally {
      finishSeed();
    }
    await waitUntilMock.mock.calls[0]?.[0];
    expect(seedFinished).toBe(true);

    // A rejected background seed warns without failing save_brand_brain or waitUntil.
    const warnings = expectCoreLog(
      "warn",
      "Could not auto-seed Trend Radar watchlist",
    );
    trySeedProjectTrendWatchlistMock.mockRejectedValueOnce(
      new Error("watchlist offline"),
    );
    waitUntilMock.mockClear();
    const tx2 = makeTx();
    transactionMock.mockImplementationOnce(
      async (operation: (client: typeof tx2) => unknown) => operation(tx2),
    );
    const service2 = new SokoBotRuntimeService();
    service2["requireMutationAuthority"] = vi.fn().mockResolvedValue(undefined);
    serializableTransactionMock.mockResolvedValueOnce(undefined);

    await expect(
      service2["saveCmoRecord"](authorizedOwner, {
        ...SCOPE,
        capability: "save_brand_brain",
        toolCallId: "brain-reveal-2",
        input: revealInput,
      }),
    ).resolves.toMatchObject({
      saved: "brandBrain",
      essentials: true,
    });
    expect(waitUntilMock).toHaveBeenCalledTimes(1);
    await waitUntilMock.mock.calls[0]?.[0];
    expect(warnings[0]?.event).toMatchObject({
      operation: "trend_watchlist_auto_seed",
      project: { id: PROJECT },
      failure: { errorName: "Error" },
    });
  });

  it("checks the turn's authority inside the transaction that writes", async () => {
    const tx = cmoTx();
    const service = new SokoBotRuntimeService();
    const authority = vi.fn().mockResolvedValue(undefined);
    service["requireMutationAuthority"] = authority;
    serializableTransactionMock.mockResolvedValueOnce(undefined);
    await service["saveCmoRecord"](owner as never, report);
    expect(authority.mock.calls[0]?.[0]).toBe(tx);
    expect(authority.mock.invocationCallOrder[0]).toBeLessThan(
      tx.chatRoomMessage.upsert.mock.invocationCallOrder[0] ?? 0,
    );
  });
});

describe("personAssignee", () => {
  it("hands a Task to a teammate, the owner, or nobody", () => {
    expect(personAssignee({ memberId: "user_shiv" }, "owner")).toBe(
      "user_shiv",
    );
    expect(personAssignee({ assignToOwner: true }, "owner")).toBe("owner");
    expect(personAssignee({}, "owner")).toBeNull();
    expect(() =>
      personAssignee({ assignToOwner: true, memberId: "user_shiv" }, "owner"),
    ).toThrow("not both");
  });
});
