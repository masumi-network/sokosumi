import type {
  ProjectSocialConnection,
  SocialPost,
  SocialPostMediaRef,
} from "@sokosumi/core-client";
import {
  CORE_API_ERROR_KINDS,
  SOCIAL_POST_TEXT_LIMITS,
  SOCIAL_PUBLIC_PROVIDERS,
  socialPostProviderLabel,
} from "@sokosumi/utils";
import {
  act,
  fireEvent,
  render as renderUi,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useQueryState } from "nuqs";
import { NuqsTestingAdapter, type UrlUpdateEvent } from "nuqs/adapters/testing";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectSocialPosts } from "@/app/projects/components/social-posts/project-social-posts";
import {
  SocialComposeProvider,
  useSocialCompose,
} from "@/app/social/components/social-compose-context";
import { SOCIAL_POST_PROVIDERS } from "@/components/social-platform-filter";
import { SocialProviderAvailabilityProvider } from "@/contexts/social-provider-availability-context";
import { completeComposioAuthCallbackAction } from "@/lib/actions/composio/action";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import {
  approveProjectSocialPost,
  cancelProjectSocialPost,
  createProjectSocialPost,
  duplicateProjectSocialPost,
  finalizeProjectSocialConnection,
  initiateProjectSocialConnection,
  publishProjectSocialPost,
  queueProjectSocialPost,
  refreshProjectSocialPostStatistics,
  resumeProjectSocialPostThread,
  scheduleProjectSocialPost,
  updateProjectSocialPost,
} from "@/lib/actions/project/action";
import { formatTimezoneLabel } from "@/lib/schedules/timezones";
import { writeSocialComposePrefill } from "@/lib/social-compose-prefill";
import enMessages from "@/messages/en.json";
import { createTestFormatter } from "@/test/intl-formatter";
import { TestQueryProvider } from "@/test/query-provider";
import { stubLoadedImage } from "@/test/stub-pending-image-load";
import { loadMoreSocialPosts, loadSocialPostQuoteCandidates } from "./actions";
import { writeRememberedComposerAccounts } from "./social-post-composer-accounts";

// happy-dom has no layout for next/image to measure a `fill` parent by.
vi.mock("next/image", () => import("@/test/next-image"));

vi.mock("@/lib/clients/core.browser.client", () => ({
  coreClient: {
    getProjectsByIdSocialConnections: (...args: unknown[]) =>
      getSocialConnectionsMock(...args),
    getProjectsByIdSocialConnectionsByConnectionIdSuggestedTimes: (
      ...args: unknown[]
    ) => getSuggestedTimesMock(...args),
    getProjectsByIdSocialConnectionsByConnectionIdTiktokCreator: async (
      _project: string,
      account: string,
    ) => ({
      data: {
        creator_nickname: "Sandbox creator",
        privacy_level_options: [
          account === "public-account" ? "PUBLIC_TO_EVERYONE" : "SELF_ONLY",
        ],
        comment_disabled: true,
        duet_disabled: false,
        stitch_disabled: true,
        max_video_post_duration_sec: 10,
      },
    }),
    getProjectsByIdSocialConnectionsByConnectionIdSubscription: (
      ...args: unknown[]
    ) => getSubscriptionMock(...args),
  },
}));

vi.mock("./actions", () => ({
  loadMoreSocialPosts: vi.fn(),
  loadSocialPostQuoteCandidates: vi.fn(),
}));

const {
  pushMock,
  refreshMock,
  toastErrorMock,
  toastSuccessMock,
  uploadDriveFileMock,
  drivePickerFile,
  drivePickerVideoFile,
  getSocialConnectionsMock,
  getSuggestedTimesMock,
  getSubscriptionMock,
} = vi.hoisted(() => ({
  pushMock: vi.fn(),
  refreshMock: vi.fn(),
  toastErrorMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  uploadDriveFileMock: vi.fn(),
  getSocialConnectionsMock: vi.fn(),
  getSuggestedTimesMock: vi.fn(),
  getSubscriptionMock: vi.fn(),
  drivePickerFile: {
    name: "launch.png",
    fileUrl:
      "https://store.public.blob.vercel-storage.com/drive/users/user_1/launch.png",
    pathname: "drive/users/user_1/launch.png",
    size: 2048,
    uploadedAt: new Date("2026-09-14T10:00:00.000Z"),
  },
  drivePickerVideoFile: {
    name: "clip.mp4",
    fileUrl:
      "https://store.public.blob.vercel-storage.com/drive/users/user_1/clip.mp4",
    pathname: "drive/users/user_1/clip.mp4",
    size: 4096,
    uploadedAt: new Date("2026-09-14T10:00:00.000Z"),
  },
}));

const MESSAGES: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(enMessages.App.Projects.SocialPosts.quote).map(
      ([key, value]) => [`quote.${key}`, value],
    ),
  ),
  ...enMessages.App.Projects.SocialPosts.humanReview,
  ...enMessages.App.Projects.SocialPosts.thread,
  ...Object.fromEntries(
    Object.entries(enMessages.App.Projects.SocialPosts.thread).map(
      ([key, value]) => [`thread.${key}`, value],
    ),
  ),
  "actions.approve": "Approve",
  "toasts.approved": "Post approved.",
  title: "Social posts",
  comingSoon: "Coming soon",
  "failures.providerComingSoon":
    "{provider} is coming soon. Available now: {providers}.",
  tryAgain: "Try again",
  help: "Everything else still works. Check your connection and try again.",
  "title.drafts": "Couldn't load drafts",
  "title.attention": "Couldn't load posts that need attention",
  "title.accounts": "Couldn't load accounts",
  "title.calendar": "Couldn't load the calendar",
  "title.post": "Couldn't open that post",
  loadMore: "Load more",
  loadMoreError: "Couldn't load more.",
  loadMoreOffline: "You're offline.",
  loadMoreTimeout: "Timed out.",
  loading: "Loading…",
  description: "Draft text posts for X and schedule them from this Project.",
  newPost: "New post",
  moreActions: "Post actions",
  moreActionsNamed: "Post actions for {handle}",
  editNamed: "Edit {handle}",
  thisDraft: "this draft",
  noAccount: "No account",
  needsReconnect: "Account needs reconnecting",
  needsReconnectLink: "Reconnect the account",
  reconnect: "Reconnect",
  "reconnection.accounts": "Accounts needing attention",
  "reconnection.title": "{account} needs reconnecting",
  "reconnection.affected": "{count} posts affected",
  "reconnection.retryTitle": "Retry failed posts?",
  "reconnection.retryDescription": "Retry {count} failed posts?",
  "reconnection.later": "Later",
  viewPost: "View post",
  publishedAt: "Published {date}",
  failedAt: "Failed {date}",
  attempts: "{count} attempts",
  "actions.publishNow": "Post now",
  "actions.retry": "Retry",
  "actions.duplicate": "Duplicate as draft",
  "actions.dismiss": "Dismiss",
  "actions.discardDraft": "Discard draft",
  "filters.platform": "Platform",
  "sections.calendar": "Calendar",
  "sections.drafts": "Drafts",
  "sections.attention": "Needs attention",
  "sections.accounts": "Accounts",
  "sections.statistics": "Performance",
  "statistics.refresh": "Refresh statistics",
  "statistics.refreshFailed":
    "Failed to refresh statistics. Previous results are retained.",
  "connectPrompt.title": "Connect an account to start posting",
  "connectPrompt.body": "Posts go out from this project's accounts.",
  "connectPrompt.action": "Connect account",
  "reconnectPrompt.title": "Reconnect to post",
  "reconnectPrompt.body": "Sign in again on a connected account.",
  "reconnectPrompt.action": "Reconnect",
  selectedPost: "Selected post",
  "empty.drafts": "No drafts yet.",
  "empty.more": "More posts are available.",
  "emptyHint.drafts": "Save a draft to finish later.",
  "status.DRAFT": "Draft",
  "status.NEEDS_APPROVAL": "Needs approval",
  "status.SCHEDULED": "Scheduled",
  "quote.waiting": "Waiting for the quoted post",
  "status.PUBLISHING": "Publishing…",
  "status.PUBLISHED": "Published",
  "status.FAILED": "Failed",
  "status.MISSED": "Missed",
  "status.CANCELED": "Canceled",
  "creator.user": "User",
  "creator.coworker": "Coworker",
  "creator.sokoBot": "Soko Bot",
  "composer.newTitle": "New post",
  "composer.editTitle": "Edit post",
  "composer.scheduleTitle": "Schedule post",
  "composer.rescheduleTitle": "Reschedule post",
  "composer.description":
    "Write the text, pick the account, and choose when it goes out.",
  "composer.text": "Text",
  "composer.textPlaceholder": "What do you want to post?",
  "composer.firstComment": "First comment",
  "composer.firstCommentPlaceholder": "Hashtags or a call to action",
  "composer.firstCommentTooLong": "First comment is too long.",
  "composer.textForAccount": "Text for this account",
  "composer.characters": "{count} / {limit}",
  "composer.media.addFromDrive": "Add from Drive",
  "composer.media.drop": "Drop files to attach",
  "composer.media.upload": "Upload",
  "composer.media.remove": "Remove {name}",
  "composer.media.unsupported": "Use a JPG, PNG, WebP, GIF, or MP4 file.",
  "composer.media.alreadyAttached": "That file is already attached.",
  "composer.media.uploadDuplicate":
    "A file with this name already exists in the Drive. Rename it and try again.",
  "composer.media.uploadFailed": "The upload failed. Try again.",
  "composer.media.errors.too_many_images":
    "{provider} allows at most {max} images per post.",
  "composer.media.errors.too_many_gifs": "X allows one GIF per post.",
  "composer.media.errors.too_many_videos": "X allows one video per post.",
  "composer.media.errors.mixed_media":
    "Use images, one GIF, or one video — not a mix.",
  "composer.media.errors.unsupported_type":
    "Use a JPG, PNG, WebP, GIF, or MP4 file.",
  "composer.media.errors.too_large": "A file is too large for X.",
  "composer.account": "Account",
  "composer.accounts": "Post to",
  "composer.addToQueue": "Add to queue",
  "composer.queueEmptyHint": "Add queue times in accounts.",
  "toasts.queued": "Added to the queue.",
  "composer.publishNow": "Post now",
  "composer.pickAccount": "Pick an account to post to.",
  "composer.tooLong": "Text length is over the limit.",
  "composer.requirements.text_or_media_required": "Add text or media.",
  "composer.requirements.text_required": "{provider} requires text.",
  "composer.requirements.media_required":
    "{provider} requires at least one image or video.",
  "composer.requirements.video_required": "{provider} requires a video.",
  "toasts.publishedMany": "Post published.",
  "composer.platforms": "Limits per platform",
  "composer.platformLimit": "{provider} {format} · {count} / {limit}",
  "composer.formats.post": "post",
  "composer.formats.mediaPost": "image or video post",
  "composer.formats.video": "video",
  "composer.accountOption": "{provider} {handle}",
  "composer.noAccountsTitle": "No account connected yet",
  "composer.noAccounts":
    "Connect one to post or schedule. You can still save a draft.",
  "composer.reconnectAccount":
    "Reconnect to post or schedule. You can still save a draft.",
  "composer.unknownHandle": "Unknown X account",
  "composer.scheduledAt": "Scheduled time",
  "composer.saveDraft": "Save draft",
  "toasts.draftTimeNotKept":
    "Draft saved without its time. Edit it to pick the time again.",
  "composer.keptOnDraft":
    "Save draft keeps this time. Connect an account to schedule it.",
  plannedFor: "Planned for {date}",
  "composer.save": "Save",
  "composer.schedule": "Schedule",
  "composer.reschedule": "Reschedule",
  "composer.cancel": "Cancel post",
  "composer.edit": "Edit",
  "composer.close": "Close",
  "composer.dismiss": "Cancel",
  "composer.discardTitle": "Discard changes?",
  "composer.discardDescription": "Your changes will be lost.",
  "composer.discard": "Discard",
  "composer.keepEditing": "Keep editing",
  "composer.when": "When",
  "composer.scheduleFor": "Schedule for {date}",
  "composer.rescheduleFor": "Reschedule for {date}",
  "composer.connectAccount": "Connect account",
  "composer.previewEmpty": "Your post shows here as you write.",
  now: "Now",
  accountFallback: "Your account",
  label: "{provider} preview",
  "cancelDialog.title": "Cancel this post?",
  "cancelDialog.description":
    "The post will not be published. This cannot be undone.",
  "cancelDialog.confirm": "Cancel post",
  "discardDraftDialog.title": "Discard this draft?",
  "discardDraftDialog.description":
    "It won't be posted. This cannot be undone.",
  "discardDraftDialog.confirm": "Discard draft",
  "dismissDialog.title": "Dismiss this post?",
  "dismissDialog.description": "It leaves Needs attention.",
  "dismissDialog.confirm": "Dismiss",
  "publishDialog.title": "Post this now?",
  "publishDialog.description":
    "The post goes out to X right away instead of waiting for its scheduled time.",
  "publishDialog.confirm": "Post now",
  "retryDialog.title": "Retry this post?",
  "retryDialog.description": "The post goes out now.",
  "retryDialog.confirm": "Retry",
  "bulkRetry.selectPost": "Select this post",
  "bulkRetry.selectAll": "Select all posts that can be retried",
  "bulkRetry.selected": "{count} selected",
  "bulkRetry.retrySelected": "Retry selected",
  "bulkRetry.title": "Retry these posts now?",
  "bulkRetry.description":
    "Each selected post goes out right away. You will see which ones published and which still need attention.",
  "bulkRetry.confirm": "Retry selected",
  "bulkRetry.resultsTitle": "Retry results",
  "bulkRetry.published": "Published",
  "toasts.published": "Post published.",
  "toasts.publishFailed": "Publishing failed: {error}",
  "toasts.publishFailedItem": "{account} — {error}",
  "toasts.created": "Draft saved.",
  "toasts.scheduled": "Post scheduled.",
  "toasts.updated": "Post updated.",
  "toasts.canceled": "Post canceled.",
  "toasts.draftDiscarded": "Draft discarded.",
  "toasts.duplicated": "Draft created.",
  "toasts.dismissed": "Post dismissed.",
  "toasts.conflict":
    "This post was changed elsewhere. Reloading the latest version.",
  "toasts.failed": "Something went wrong. Try again.",
  "toasts.offline": "You're offline. Try again.",
  "toasts.timeout": "Timed out. Try again.",
  "toasts.missingPost": "Couldn't open this post.",
  "composer.scheduledAtTooSoon": "Choose a time at least one minute from now.",
  "composer.timezone.yours": "Times are in your time zone, {zone}.",
  "composer.timezone.goesOut": "Goes out {date} · {zone}",
  "composer.timezone.postZone": "Scheduled as {date} · {zone}",
  quickPicks: "Quick picks",
  "quick.inAnHour": "In an hour ({time})",
  "quick.tomorrowMorning": "Tomorrow {time}",
  "quick.nextMonday": "Monday {time}",
  pickDate: "Pick a date",
  pickTime: "Pick a time",
  dateSelected: "Date: {date}",
  timeSelected: "Time: {time}",
  times: "Times",
  suggestedTimes: "Suggested times",
  suggested: "Best {time}",
  "toasts.unauthenticated": "Please log in to continue.",
  "toasts.unauthenticatedAction": "Log in",
  "preview.open": "Preview",
  "preview.openNamed": "Preview {handle}",
  "preview.accounts": "Preview account",
  "preview.as": "Preview as {provider} {handle}",
  "preview.dialogTitle": "Post preview",
  "outcomes.authorizationRevoked":
    "Coworker scheduling access was revoked. Reschedule this post to publish it.",
  "outcomes.connectionInactive": "Account disconnected. Reconnect to retry.",
  "outcomes.missed": "Missed the scheduled time.",
  "failures.generic": "Couldn't publish. Open the post for details.",
  "failures.rateLimited": "Rate limited. Try again later.",
  "failures.timeout": "Timed out. Try again.",
  "failures.unauthorized": "Reconnect the account.",
  "failures.unavailable": "The platform is down. Try again later.",
  "failures.rejected": "The platform rejected this post.",
  "failures.mediaMissing": "A file is missing.",
  "failures.mediaType": "That file type is not allowed.",
};

vi.mock("next-intl", async () => {
  const { createTestFormatter } = await import("@/test/intl-formatter");
  const { createTranslator } =
    await vi.importActual<typeof import("next-intl")>("next-intl");
  return {
    useFormatter: () => createTestFormatter(),
    useLocale: () => "en",
    useTimeZone: () => "UTC",
    useTranslations: (namespace: string) =>
      Object.assign(
        (key: string, values?: Record<string, string | number>) => {
          if (key.startsWith("composer.tt")) {
            const messages = Object.fromEntries(
              Object.entries(
                enMessages.App.Projects.SocialPosts.composer,
              ).filter(
                (entry): entry is [string, string] =>
                  typeof entry[1] === "string",
              ),
            );
            return createTranslator({ locale: "en", messages })(
              key.slice("composer.".length),
              values,
            );
          }
          if (key.startsWith("bulkApprove.")) {
            const messages: Record<string, string> =
              enMessages.App.Projects.SocialPosts.bulkApprove;
            return createTranslator({ locale: "en", messages })(
              key.slice("bulkApprove.".length),
              values,
            );
          }
          if (namespace === "App.Projects.SocialPosts.toasts") {
            const messages: Record<string, string> =
              enMessages.App.Projects.SocialPosts.toasts;
            return createTranslator({ locale: "en", messages })(key, values);
          }
          const message =
            MESSAGES[
              namespace === "App.Projects.SocialPosts.quote"
                ? `quote.${key}`
                : key
            ] ?? key;
          if (!values) return message;
          return Object.entries(values).reduce(
            (text, [name, value]) =>
              text.replaceAll(`{${name}}`, String(value)),
            message,
          );
        },
        {
          rich: createTranslator({
            locale: "en",
            messages: enMessages.App.Projects.SocialPosts,
          }).rich,
        },
      ),
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, refresh: refreshMock }),
}));

vi.mock("sonner", () => ({
  toast: {
    error: (...args: unknown[]) => toastErrorMock(...args),
    success: (...args: unknown[]) => toastSuccessMock(...args),
  },
}));

vi.mock("@/lib/actions/project/action", () => ({
  finalizeProjectSocialConnection: vi.fn(),
  initiateProjectSocialConnection: vi.fn(),
  approveProjectSocialPost: vi.fn(),
  resumeProjectSocialPostThread: vi.fn(),
  cancelProjectSocialPost: vi.fn(),
  createProjectSocialPost: vi.fn(),
  duplicateProjectSocialPost: vi.fn(),
  publishProjectSocialPost: vi.fn(),
  queueProjectSocialPost: vi.fn(),
  refreshProjectSocialPostStatistics: vi.fn(),
  scheduleProjectSocialPost: vi.fn(),
  updateProjectSocialPost: vi.fn(),
}));

vi.mock("@/lib/actions/composio/action", () => ({
  completeComposioAuthCallbackAction: vi.fn(),
}));
vi.mock("@/lib/composio/use-composio-oauth-popup", () => ({
  useComposioOAuthPopup: () => ({
    runPopupOAuth: async (
      run: (flow: {
        navigate: (url: string) => void;
        waitForCallback: () => Promise<unknown>;
      }) => Promise<void>,
    ) => {
      const value = await run({
        navigate: vi.fn(),
        waitForCallback: async () => ({
          kind: "callback",
          payload: {
            status: "success",
            connectionId: "ca-1",
            sessionUri: "https://backend.composio.dev/session/reconnect",
          },
        }),
      });
      return { kind: "completed", value };
    },
  }),
}));

vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: {
      user: { id: "user-1" },
      session: { activeOrganizationId: "org_1" },
    },
  }),
}));

vi.mock("@/lib/utils/drive-file-upload.client", () => ({
  uploadDriveFile: (...args: unknown[]) => uploadDriveFileMock(...args),
}));

vi.mock("@/components/drive/drive-file-picker", () => ({
  DriveFilePicker: ({
    open,
    onSelect,
  }: {
    open: boolean;
    onSelect: (file: unknown) => void;
  }) =>
    open ? (
      <div data-testid="drive-file-picker-stub">
        <button
          type="button"
          onClick={() => onSelect(drivePickerFile)}
        >{`pick ${drivePickerFile.name}`}</button>
        <button
          type="button"
          onClick={() => onSelect(drivePickerVideoFile)}
        >{`pick ${drivePickerVideoFile.name}`}</button>
      </div>
    ) : null,
}));

const PROJECT_ID = "project-1";

function buildConnection(
  overrides: Partial<ProjectSocialConnection> = {},
): ProjectSocialConnection {
  return {
    personalProfile: false,
    id: "connection-1",
    provider: "x",
    externalHandle: "sokosumi",
    displayName: null,
    avatarUrl: null,
    subscriptionType: null,
    status: "active",
    connectedAt: new Date("2026-09-03T10:00:00.000Z"),
    disconnectedAt: null,
    ...overrides,
  };
}

function buildPost(overrides: Partial<SocialPost> = {}): SocialPost {
  return {
    id: "post-draft",
    projectId: PROJECT_ID,
    provider: "x",
    text: "Draft text",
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
    socialConnection: null,
    creator: { kind: "user", id: "user-1", name: "Alice" },
    scheduledByUserId: null,
    canceledAt: null,
    publishedAt: null,
    publishedExternalId: null,
    publishedUrl: null,
    lastError: null,
    attemptCount: 0,
    nextAttemptAt: null,
    lastAttemptAt: null,
    lastAttempt: null,
    revision: 0,
    createdAt: new Date("2026-09-01T10:00:00.000Z"),
    updatedAt: new Date("2026-09-01T10:00:00.000Z"),
    canEdit: true,
    canSchedule: true,
    canCancel: false,
    canPublishNow: true,
    canApprove: false,
    canReject: false,
    canDuplicate: false,
    connectionNeedsReconnect: false,
    ...overrides,
  };
}

function buildThread(overrides: Partial<SocialPost> = {}): SocialPost {
  return buildPost({
    text: "Thread opener",
    threadPartCount: 3,
    threadParts: [
      {
        id: "part-2",
        position: 2,
        text: "Second part",
        media: [],
        externalPostId: null,
        publishedAt: null,
        error: null,
      },
      {
        id: "part-3",
        position: 3,
        text: "Third part",
        media: [],
        externalPostId: null,
        publishedAt: null,
        error: null,
      },
    ],
    ...overrides,
  });
}

const SCHEDULED_POST = buildPost({
  id: "post-scheduled",
  text: "Scheduled text",
  status: "SCHEDULED",
  scheduledAt: new Date("2026-10-01T10:00:00.000Z"),
  timezone: "UTC",
  socialConnection: {
    personalProfile: false,
    id: "connection-1",
    externalHandle: "sokosumi",
    displayName: null,
    avatarUrl: null,
    subscriptionType: null,
    status: "active",
  },
  creator: { kind: "coworker", id: "coworker-1", name: "Scout" },
  revision: 2,
  canEdit: true,
  canSchedule: true,
  canCancel: true,
});

const PUBLISHED_POST = buildPost({
  id: "post-published",
  text: "Published text",
  status: "PUBLISHED",
  publishedAt: new Date("2026-08-01T10:00:00.000Z"),
  publishedExternalId: "1234567890",
  publishedUrl: "https://x.com/sokosumi/status/1234567890",
  attemptCount: 1,
  lastAttemptAt: new Date("2026-08-01T10:00:00.000Z"),
  lastAttempt: {
    attempt: 1,
    trigger: "scheduler",
    outcome: "succeeded",
    errorKind: null,
    providerOutcome: "201 created",
    finishedAt: new Date("2026-08-01T10:00:00.000Z"),
  },
  creator: { kind: "sokoBot", id: "bot-1", name: null },
  canEdit: false,
  canSchedule: false,
  canCancel: false,
  canPublishNow: false,
  canDuplicate: true,
});

const FAILED_POST = buildPost({
  id: "post-failed",
  text: "Failed text",
  status: "FAILED",
  scheduledAt: new Date("2026-09-10T10:00:00.000Z"),
  timezone: "UTC",
  socialConnection: {
    personalProfile: false,
    id: "connection-1",
    externalHandle: "sokosumi",
    displayName: null,
    avatarUrl: null,
    subscriptionType: null,
    status: "active",
  },
  lastError: "X rejected the post (403 forbidden)",
  attemptCount: 3,
  lastAttemptAt: new Date("2026-09-10T10:05:00.000Z"),
  lastAttempt: {
    attempt: 3,
    trigger: "scheduler",
    outcome: "failed_permanent",
    errorKind: "provider_rejected",
    providerOutcome: "403 forbidden",
    finishedAt: new Date("2026-09-10T10:05:00.000Z"),
  },
  revision: 5,
  canEdit: true,
  canSchedule: true,
  canCancel: true,
  canPublishNow: true,
  canDuplicate: true,
});

const PUBLISHING_POST = buildPost({
  id: "post-publishing",
  text: "Publishing text",
  status: "PUBLISHING",
  scheduledAt: new Date("2026-09-15T09:00:00.000Z"),
  timezone: "UTC",
  socialConnection: {
    personalProfile: false,
    id: "connection-1",
    externalHandle: "sokosumi",
    displayName: null,
    avatarUrl: null,
    subscriptionType: null,
    status: "active",
  },
  attemptCount: 1,
  lastAttemptAt: new Date("2026-09-15T09:00:00.000Z"),
  canEdit: false,
  canSchedule: false,
  canCancel: false,
  canPublishNow: false,
});

const IMAGE_REF: SocialPostMediaRef = {
  pathname: "drive/users/user_1/launch.png",
  fileUrl:
    "https://store.public.blob.vercel-storage.com/drive/users/user_1/launch.png",
  name: "launch.png",
  size: 2048,
  mimeType: "image/png",
  kind: "image",
};

const GIF_REF: SocialPostMediaRef = {
  pathname: "drive/users/user_1/loop.gif",
  fileUrl:
    "https://store.public.blob.vercel-storage.com/drive/users/user_1/loop.gif",
  name: "loop.gif",
  size: 4096,
  mimeType: "image/gif",
  kind: "gif",
};

/** A fixed local "now" for the schedule picker, and its "In an hour" slot. */
const NOW = new Date(2026, 8, 20, 10, 3);
const IN_AN_HOUR = new Date(2026, 8, 20, 11, 15);

function freezeClock(now: Date = NOW) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
}

async function pickInAnHour(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
) {
  await user.click(within(dialog).getByRole("button", { name: /^In an hour/ }));
}

async function openRowMenu(
  user: ReturnType<typeof userEvent.setup>,
  postId: string,
) {
  const row = screen.getByTestId(`social-post-${postId}`);
  await user.click(within(row).getByRole("button", { name: /^Post actions/ }));
}

/** Tabs carry a count after the label, so match on how the name starts. */
function getTab(label: string) {
  return screen.getByRole("tab", { name: new RegExp(`^${label}`) });
}

async function openTab(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
) {
  await user.click(getTab(label));
}

// Social's top-level New post menu stands in as a plain button here; it opens
// the composer through the same context.
function NewPostButton() {
  const compose = useSocialCompose();
  return (
    <button type="button" onClick={() => compose?.setOpen(true)}>
      New post
    </button>
  );
}

function ComposeHarness({
  children,
  searchParams,
}: {
  children: React.ReactNode;
  searchParams?: string;
}) {
  return (
    <TestQueryProvider>
      <NuqsTestingAdapter searchParams={searchParams}>
        <SocialComposeProvider>
          <NewPostButton />
          {children}
        </SocialComposeProvider>
      </NuqsTestingAdapter>
    </TestQueryProvider>
  );
}

function render(ui: React.ReactElement, searchParams?: string) {
  return renderUi(ui, {
    wrapper: ({ children }) => (
      <ComposeHarness searchParams={searchParams}>{children}</ComposeHarness>
    ),
  });
}

describe("ProjectSocialPosts", () => {
  it("selects only the matching failed posts when searching before a bulk retry", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          { ...FAILED_POST, id: "shown", text: "Launch day" },
          { ...FAILED_POST, id: "hidden", text: "Sunday update" },
        ]}
        projectId={PROJECT_ID}
        searchQuery="launch"
      />,
      "?tab=attention",
    );
    await user.click(
      screen.getByRole("checkbox", {
        name: "Select all posts that can be retried",
      }),
    );
    expect(screen.getByText("1 selected")).toBeVisible();
    expect(screen.queryByTestId("social-post-select-hidden")).toBeNull();
  });

  it("shows waiting in the list and preview for a due quote", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          {
            ...SCHEDULED_POST,
            status: "PUBLISHING",
            waitingForQuotedPost: true,
          },
        ]}
        projectId={PROJECT_ID}
        selectedPostId="post-scheduled"
      />,
    );
    expect(
      within(screen.getByRole("dialog")).getByText(
        "Waiting for the quoted post",
      ),
    ).toBeVisible();
    await user.keyboard("{Escape}");
    expect(
      within(screen.getByTestId("social-post-post-scheduled")).getByText(
        "Waiting for the quoted post",
      ),
    ).toBeVisible();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    sessionStorage.clear();
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: true,
    });
  });

  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    vi.mocked(loadSocialPostQuoteCandidates).mockReset();
    vi.mocked(loadSocialPostQuoteCandidates).mockResolvedValue({
      posts: [],
      nextCursor: null,
    });
    getSocialConnectionsMock.mockRejectedValue(
      new Error("photo lookup unavailable"),
    );
    getSuggestedTimesMock.mockResolvedValue({ data: { hours: [] } });
    getSubscriptionMock
      .mockReset()
      .mockRejectedValue(new Error("subscription lookup unavailable"));
    vi.mocked(createProjectSocialPost).mockReset();
    vi.mocked(createProjectSocialPost).mockResolvedValue({
      ok: true,
      value: buildPost({ id: "post-new", text: "Fresh" }),
    });
    vi.mocked(updateProjectSocialPost).mockReset();
    vi.mocked(updateProjectSocialPost).mockResolvedValue({
      ok: true,
      value: buildPost({ text: "Edited", revision: 1 }),
    });
    vi.mocked(scheduleProjectSocialPost).mockReset();
    vi.mocked(scheduleProjectSocialPost).mockResolvedValue({
      ok: true,
      value: SCHEDULED_POST,
    });
    vi.mocked(cancelProjectSocialPost).mockReset();
    vi.mocked(cancelProjectSocialPost).mockResolvedValue({
      ok: true,
      value: { ...SCHEDULED_POST, status: "CANCELED", revision: 3 },
    });
    vi.mocked(publishProjectSocialPost).mockReset();
    vi.mocked(publishProjectSocialPost).mockResolvedValue({
      ok: true,
      value: { ...PUBLISHED_POST, id: "post-draft", text: "Draft text" },
    });
  });

  it("keeps attention ordered by failure time after edits and loading another page", async () => {
    const user = userEvent.setup();
    const recent = { ...FAILED_POST, id: "recent" };
    const edited = {
      ...FAILED_POST,
      id: "edited",
      lastAttemptAt: new Date("2026-09-08T10:00:00.000Z"),
      updatedAt: new Date("2026-09-12T10:00:00.000Z"),
    };
    vi.mocked(loadMoreSocialPosts).mockResolvedValue({
      posts: [
        {
          ...FAILED_POST,
          id: "middle",
          lastAttemptAt: new Date("2026-09-09T10:00:00.000Z"),
          updatedAt: new Date("2026-09-13T10:00:00.000Z"),
        },
      ],
      nextCursor: null,
    });
    renderUi(
      <TestQueryProvider>
        <NuqsTestingAdapter searchParams="?tab=attention">
          <ProjectSocialPosts
            connections={[buildConnection()]}
            nextCursors={{ attention: "next-page" }}
            posts={[recent, edited]}
            projectId={PROJECT_ID}
          />
        </NuqsTestingAdapter>
      </TestQueryProvider>,
    );
    const rows = () =>
      within(screen.getByTestId("social-posts-section-attention"))
        .getAllByRole("listitem")
        .map((row) => row.id);
    expect(rows()).toEqual(["social-post-recent", "social-post-edited"]);
    await user.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() =>
      expect(rows()).toEqual([
        "social-post-recent",
        "social-post-middle",
        "social-post-edited",
      ]),
    );
  });

  it("shows a broken account without failed posts in Needs attention", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        projectId={PROJECT_ID}
        connections={[]}
        managedConnections={[
          buildConnection({ status: "reauthorization_required" }),
        ]}
        affectedPosts={[SCHEDULED_POST]}
        posts={[]}
      />,
    );
    expect(getTab("Needs attention")).toHaveTextContent("Needs attention 1");
    await openTab(user, "Needs attention");
    const row = screen.getByTestId("social-reconnect-connection-1");
    expect(within(row).getByText("@sokosumi needs reconnecting")).toBeVisible();
    expect(within(row).getByText("1 posts affected")).toBeVisible();
  });

  it("hides the generic banner only while per-account reconnect items render", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        projectId={PROJECT_ID}
        connections={[]}
        managedConnections={[
          buildConnection({ status: "reauthorization_required" }),
        ]}
        accountCount={1}
        accounts={<p>Accounts panel</p>}
        calendar={<p>Calendar panel</p>}
        posts={[]}
      />,
    );
    expect(screen.getByTestId("social-reconnect-prompt")).toBeVisible();
    await openTab(user, "Needs attention");
    expect(screen.getByTestId("social-reconnect-connection-1")).toBeVisible();
    expect(
      screen.queryByTestId("social-reconnect-prompt"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/posts affected/)).not.toBeInTheDocument();
    await openTab(user, "Calendar");
    expect(screen.getByTestId("social-reconnect-prompt")).toBeVisible();
  });

  it("offers retry only after successful reconnect and reuses the publish action", async () => {
    const user = userEvent.setup();
    const failed = {
      ...FAILED_POST,
      connectionNeedsReconnect: true,
      lastError: "Social connection needs reconnecting",
    };
    vi.mocked(initiateProjectSocialConnection).mockResolvedValue({
      ok: true,
      value: {
        connectionId: "ca-1",
        redirectUrl: "https://connect.composio.dev/reconnect",
      },
    });
    vi.mocked(completeComposioAuthCallbackAction).mockResolvedValue({
      ok: true,
      value: undefined,
    });
    vi.mocked(finalizeProjectSocialConnection).mockResolvedValue({
      ok: true,
      value: buildConnection({ connectedAt: new Date("2026-10-14") }),
    });
    vi.mocked(publishProjectSocialPost).mockResolvedValue({
      ok: true,
      value: { ...PUBLISHED_POST, id: failed.id },
    });
    render(
      <ProjectSocialPosts
        projectId={PROJECT_ID}
        connections={[]}
        managedConnections={[
          buildConnection({ status: "reauthorization_required" }),
        ]}
        affectedPosts={[
          failed,
          SCHEDULED_POST,
          {
            ...FAILED_POST,
            id: "bad-media",
            lastError: "upload X image failed (400)",
            connectionNeedsReconnect: true,
          },
        ]}
        posts={[failed]}
      />,
    );
    await openTab(user, "Needs attention");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    const row = screen.getByTestId("social-reconnect-connection-1");
    expect(within(row).getByText("2 posts affected")).toBeVisible();
    await user.click(within(row).getByRole("button", { name: "Reconnect" }));
    expect(initiateProjectSocialConnection).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      action: "reconnect",
      socialConnectionId: "connection-1",
      accountChoice: true,
    });
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Retry 1 failed posts?")).toBeVisible();
    expect(publishProjectSocialPost).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(publishProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        postId: failed.id,
        revision: failed.revision,
      }),
    );
    expect(publishProjectSocialPost).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(
      screen.queryByTestId("social-reconnect-connection-1"),
    ).not.toBeInTheDocument();
  });

  it("does not offer retry when reconnect fails", async () => {
    const user = userEvent.setup();
    vi.mocked(initiateProjectSocialConnection).mockResolvedValue({
      ok: true,
      value: {
        connectionId: "ca-1",
        redirectUrl: "https://connect.composio.dev/reconnect",
      },
    });
    vi.mocked(completeComposioAuthCallbackAction).mockResolvedValue({
      ok: true,
      value: undefined,
    });
    vi.mocked(finalizeProjectSocialConnection).mockResolvedValue({
      ok: false,
      error: {
        code: CommonErrorCode.INTERNAL_SERVER_ERROR,
        message: "Reconnect failed",
      },
    });
    render(
      <ProjectSocialPosts
        projectId={PROJECT_ID}
        connections={[]}
        managedConnections={[
          buildConnection({ status: "reauthorization_required" }),
        ]}
        posts={[FAILED_POST]}
      />,
    );
    await openTab(user, "Needs attention");
    await user.click(
      within(screen.getByTestId("social-reconnect-connection-1")).getByRole(
        "button",
        { name: "Reconnect" },
      ),
    );
    await waitFor(() =>
      expect(finalizeProjectSocialConnection).toHaveBeenCalled(),
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(
      screen.getByTestId("social-reconnect-connection-1"),
    ).toBeInTheDocument();
    expect(publishProjectSocialPost).not.toHaveBeenCalled();
  });

  it("lists drafts in a tab and leaves scheduled and published posts to the calendar", () => {
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[buildPost(), SCHEDULED_POST, PUBLISHED_POST]}
        projectId={PROJECT_ID}
      />,
    );

    // Read as announced: the phone's corner count badge is aria-hidden.
    expect(screen.getAllByRole("tab")).toEqual(
      ["Drafts 1", "Performance"].map((name) =>
        screen.getByRole("tab", { name }),
      ),
    );
    expect(getTab("Drafts")).toHaveAttribute("aria-selected", "true");

    const drafts = screen.getByTestId("social-posts-section-drafts");
    const draftRow = within(drafts).getByTestId("social-post-post-draft");
    expect(within(draftRow).getByTestId("social-post-preview")).toBeVisible();
    expect(within(draftRow).getByText("Draft text")).toBeVisible();
    expect(
      within(draftRow).getByRole("button", { name: "Preview this draft" }),
    ).toBeVisible();
    expect(
      within(draftRow).getByRole("button", {
        name: "Post actions for this draft",
      }),
    ).toBeVisible();
    expect(screen.getByTestId("social-posts-drafts-grid")).toHaveClass(
      "items-stretch",
      "sm:grid-cols-2",
      "xl:grid-cols-3",
    );
    expect(
      within(draftRow).getByRole("button", { name: "Preview this draft" }),
    ).toHaveClass("size-11", "md:size-10");
    expect(
      within(draftRow).getByRole("button", {
        name: "Post actions for this draft",
      }),
    ).toHaveClass("size-11", "md:size-10");
    expect(
      screen.queryByTestId("social-post-post-scheduled"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("social-post-post-published"),
    ).not.toBeInTheDocument();
    expect(screen.getAllByRole("list")).toHaveLength(1);
  });

  it("narrows the draft list by platform and keeps the full tab count", () => {
    renderUi(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          buildPost(),
          buildPost({
            id: "post-li",
            provider: "linkedin",
            text: "LinkedIn draft",
          }),
        ]}
        projectId={PROJECT_ID}
      />,
      {
        wrapper: ({ children }) => (
          <TestQueryProvider>
            <NuqsTestingAdapter searchParams="?tab=drafts&provider=linkedin">
              <SocialComposeProvider>{children}</SocialComposeProvider>
            </NuqsTestingAdapter>
          </TestQueryProvider>
        ),
      },
    );

    const drafts = screen.getByTestId("social-posts-section-drafts");
    expect(within(drafts).getByText("LinkedIn draft")).toBeVisible();
    expect(
      within(drafts).queryByTestId("social-post-post-draft"),
    ).not.toBeInTheDocument();
    expect(getTab("Drafts")).toHaveTextContent("Drafts 2");
    expect(screen.getByTestId("social-posts-platform-filter")).toBeVisible();
  });

  it("narrows Needs attention by platform", () => {
    renderUi(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          FAILED_POST,
          buildPost({
            ...FAILED_POST,
            id: "post-failed-li",
            provider: "linkedin",
            text: "LinkedIn failed",
          }),
        ]}
        projectId={PROJECT_ID}
      />,
      {
        wrapper: ({ children }) => (
          <TestQueryProvider>
            <NuqsTestingAdapter searchParams="?tab=attention&provider=linkedin">
              <SocialComposeProvider>{children}</SocialComposeProvider>
            </NuqsTestingAdapter>
          </TestQueryProvider>
        ),
      },
    );

    const attention = screen.getByTestId("social-posts-section-attention");
    expect(within(attention).getByText("LinkedIn failed")).toBeVisible();
    expect(
      within(attention).queryByText("Failed text"),
    ).not.toBeInTheDocument();
    expect(getTab("Needs attention")).toHaveTextContent("Needs attention 2");
    expect(screen.getByTestId("social-posts-platform-filter")).toBeVisible();
  });

  it("narrows reconnect rows and attention posts by the same platform", () => {
    render(
      <ProjectSocialPosts
        connections={[]}
        managedConnections={[
          buildConnection({ status: "reauthorization_required" }),
          buildConnection({
            id: "connection-li",
            provider: "linkedin",
            status: "reauthorization_required",
          }),
        ]}
        posts={[
          FAILED_POST,
          buildPost({
            ...FAILED_POST,
            id: "post-failed-li",
            provider: "linkedin",
            text: "LinkedIn failed",
          }),
        ]}
        projectId={PROJECT_ID}
      />,
      "?tab=attention&provider=linkedin",
    );

    const attention = screen.getByTestId("social-posts-section-attention");
    expect(
      within(attention).getByTestId("social-reconnect-connection-li"),
    ).toBeVisible();
    expect(
      within(attention).queryByTestId("social-reconnect-connection-1"),
    ).not.toBeInTheDocument();
    expect(within(attention).getByText("LinkedIn failed")).toBeVisible();
    expect(
      within(attention).queryByText("Failed text"),
    ).not.toBeInTheDocument();
    expect(getTab("Needs attention")).toHaveTextContent("Needs attention 4");
  });

  it.each([false, true])(
    "cannot retry disabled-platform history after a filter change: %s",
    async (changeFilterAfterSelection) => {
      const user = userEvent.setup();
      const tiktokFailed = buildPost({
        ...FAILED_POST,
        id: "post-failed-tt",
        provider: "tiktok",
        text: "TikTok failed",
        revision: 7,
      });
      function FilterToTikTok() {
        const [, setProvider] = useQueryState("provider");
        return (
          <button type="button" onClick={() => void setProvider("tiktok")}>
            Filter to TikTok
          </button>
        );
      }
      render(
        <>
          <FilterToTikTok />
          <ProjectSocialPosts
            connections={[buildConnection()]}
            posts={[FAILED_POST, tiktokFailed]}
            projectId={PROJECT_ID}
          />
        </>,
        changeFilterAfterSelection
          ? "?tab=attention"
          : "?tab=attention&provider=tiktok",
      );
      if (changeFilterAfterSelection) {
        await user.click(screen.getByTestId("social-post-select-post-failed"));
        expect(screen.getByText("1 selected")).toBeVisible();
        await user.click(
          screen.getByRole("button", { name: "Filter to TikTok" }),
        );
      }
      const attention = screen.getByTestId("social-posts-section-attention");
      await waitFor(() =>
        expect(within(attention).getByText("TikTok failed")).toBeVisible(),
      );
      expect(
        within(attention).queryByTestId("social-post-post-failed"),
      ).toBeNull();
      expect(
        within(attention).queryByTestId("social-post-select-post-failed-tt"),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Retry selected" }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(publishProjectSocialPost).not.toHaveBeenCalled();
    },
  );

  it("hides the platform filter on the calendar tab", () => {
    render(
      <ProjectSocialPosts
        calendar={<p>Calendar panel</p>}
        connections={[buildConnection()]}
        posts={[buildPost()]}
        projectId={PROJECT_ID}
      />,
    );

    expect(
      screen.queryByTestId("social-posts-platform-filter"),
    ).not.toBeInTheDocument();
  });

  it("names Preview and Post actions with the account, or this draft", () => {
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection(),
          buildConnection({
            id: "connection-2",
            provider: "linkedin",
            externalHandle: null,
            displayName: "Sokosumi Co",
          }),
        ]}
        posts={[
          buildPost({
            id: "post-handle",
            socialConnection: {
              personalProfile: false,
              id: "connection-1",
              externalHandle: "sokosumi",
              displayName: "Sokosumi",
              avatarUrl: null,
              subscriptionType: null,
              status: "active",
            },
          }),
          buildPost({
            id: "post-name",
            provider: "linkedin",
            socialConnection: {
              personalProfile: false,
              id: "connection-2",
              externalHandle: null,
              displayName: "Sokosumi Co",
              avatarUrl: null,
              subscriptionType: null,
              status: "active",
            },
          }),
          buildPost({ id: "post-untitled" }),
        ]}
        projectId={PROJECT_ID}
      />,
    );

    expect(
      within(screen.getByTestId("social-post-post-handle")).getByRole(
        "button",
        { name: "Preview @sokosumi" },
      ),
    ).toBeVisible();
    expect(
      within(screen.getByTestId("social-post-post-handle")).getByRole(
        "button",
        { name: "Post actions for @sokosumi" },
      ),
    ).toBeVisible();
    expect(
      within(screen.getByTestId("social-post-post-name")).getByRole("button", {
        name: "Preview Sokosumi Co",
      }),
    ).toBeVisible();
    expect(
      within(screen.getByTestId("social-post-post-untitled")).getByRole(
        "button",
        { name: "Preview this draft" },
      ),
    ).toBeVisible();
  });

  it.each([false, true])(
    "offers post actions and the composer only off a CMO Project (readOnly %s)",
    async (readOnly) => {
      const user = userEvent.setup();
      const waiting = buildPost({
        id: "post-waiting",
        status: "NEEDS_APPROVAL",
        canApprove: true,
        canPublishNow: false,
      });
      render(
        <ProjectSocialPosts
          connections={[buildConnection()]}
          posts={[buildPost({ canApprove: true, canDuplicate: true }), waiting]}
          projectId={PROJECT_ID}
          readOnly={readOnly}
        />,
      );

      // Bulk approval follows the same rule as the row's Approve.
      expect(
        screen.queryByTestId(`social-post-select-${waiting.id}`) !== null,
      ).toBe(!readOnly);
      expect(screen.queryByTestId("social-bulk-approve") !== null).toBe(
        !readOnly,
      );

      const row = within(screen.getByTestId("social-post-post-draft"));
      // Reading stays: the preview opens either way.
      expect(
        row.getByRole("button", { name: "Preview this draft" }),
      ).toBeVisible();
      expect(row.queryByRole("button", { name: "Approve" }) !== null).toBe(
        !readOnly,
      );
      expect(
        row.queryByRole("button", { name: "Post actions for this draft" }) !==
          null,
      ).toBe(!readOnly);

      await user.click(screen.getByRole("button", { name: "New post" }));
      expect(screen.queryByRole("dialog") !== null).toBe(!readOnly);
    },
  );

  it("shows a draft's media in the platform preview, including a GIF badge", () => {
    const gif: SocialPostMediaRef = {
      pathname: "drive/users/user_1/loop.gif",
      fileUrl:
        "https://store.public.blob.vercel-storage.com/drive/users/user_1/loop.gif",
      name: "loop.gif",
      size: 1024,
      mimeType: "image/gif",
      kind: "gif",
    };
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          buildPost({
            socialConnection: {
              personalProfile: false,
              id: "connection-1",
              externalHandle: "sokosumi",
              displayName: "Sokosumi",
              avatarUrl: null,
              subscriptionType: null,
              status: "active",
            },
            media: [IMAGE_REF, gif],
          }),
        ]}
        projectId={PROJECT_ID}
      />,
    );

    const draft = screen.getByTestId("social-post-post-draft");
    const preview = within(draft).getByTestId("social-post-preview");
    expect(within(preview).getByAltText("launch.png")).toBeVisible();
    expect(within(preview).getByAltText("loop.gif")).toBeVisible();
    expect(
      within(preview).getByTestId("social-post-preview-gif"),
    ).toHaveTextContent("GIF");
  });

  it("caps tall media on a draft card and pins actions under it", () => {
    render(
      <ProjectSocialPosts
        connections={[buildConnection({ provider: "linkedin" })]}
        posts={[
          buildPost({
            provider: "linkedin",
            media: [IMAGE_REF],
            socialConnection: {
              personalProfile: false,
              id: "connection-1",
              externalHandle: "sokosumi",
              displayName: "Sokosumi",
              avatarUrl: null,
              subscriptionType: null,
              status: "active",
            },
          }),
        ]}
        projectId={PROJECT_ID}
      />,
    );

    const draft = screen.getByTestId("social-post-post-draft");
    expect(draft).toHaveClass("h-full");
    expect(
      within(draft).getByTestId("social-post-preview-media-compact"),
    ).toHaveClass("max-h-64");
    expect(
      within(draft).getByRole("button", { name: "Preview @sokosumi" })
        .parentElement?.parentElement,
    ).toHaveClass("mt-auto");
  });

  it("opens the preview dialog from see more on a long draft", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection({ provider: "linkedin" })]}
        posts={[
          buildPost({
            provider: "linkedin",
            text: "word ".repeat(80),
            socialConnection: {
              personalProfile: false,
              id: "connection-1",
              externalHandle: "sokosumi",
              displayName: "Sokosumi",
              avatarUrl: null,
              subscriptionType: null,
              status: "active",
            },
          }),
        ]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "linkedin.seeMore" }));
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(
      within(screen.getByRole("dialog")).getByText("Post preview"),
    ).toBeVisible();
  });

  it("opens the preview dialog from a draft card", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[buildPost()]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByTestId("social-post-preview-open-post-draft"));
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(
      within(screen.getByRole("dialog")).getByText("Post preview"),
    ).toBeVisible();
  });

  it("opens the editor from the ... at the top of a draft card", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[buildPost()]}
        projectId={PROJECT_ID}
      />,
    );

    const preview = within(
      screen.getByTestId("social-post-post-draft"),
    ).getByTestId("social-post-preview");
    await user.click(
      within(preview).getByRole("button", { name: "Edit this draft" }),
    );

    expect(
      within(screen.getByRole("dialog")).getByRole("heading", {
        name: "Edit post",
      }),
    ).toBeVisible();
  });

  it("keeps the ... at the top of a draft card inert when it cannot be edited", () => {
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[buildPost({ canEdit: false })]}
        projectId={PROJECT_ID}
      />,
    );

    const preview = within(
      screen.getByTestId("social-post-post-draft"),
    ).getByTestId("social-post-preview");
    expect(
      within(preview).queryByRole("button", { name: /^Edit / }),
    ).not.toBeInTheDocument();
  });

  it("keeps the reconnect warning on a draft card", () => {
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          buildPost({
            socialConnection: {
              personalProfile: false,
              id: "connection-1",
              externalHandle: "sokosumi",
              displayName: null,
              avatarUrl: null,
              subscriptionType: null,
              status: "reauthorization_required",
            },
            connectionNeedsReconnect: true,
          }),
        ]}
        projectId={PROJECT_ID}
      />,
    );

    const warning = within(
      screen.getByTestId("social-post-post-draft"),
    ).getByTestId("social-post-needs-reconnect");
    expect(warning).toHaveTextContent("Account needs reconnecting");
    expect(
      within(warning).getByRole("link", { name: "Reconnect the account" }),
    ).toHaveAttribute("href", "/social?projectId=project-1&tab=accounts");
  });

  it("keeps Needs attention as compact rows", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[FAILED_POST]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Needs attention");
    const row = screen.getByTestId("social-post-post-failed");
    expect(
      within(row).queryByTestId("social-post-preview"),
    ).not.toBeInTheDocument();
    expect(within(row).getByText("Failed text")).toBeVisible();
    expect(within(row).getByTestId("social-post-status-FAILED")).toBeVisible();
  });

  it("keeps a publishing post on Drafts until it finishes", () => {
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[buildPost(), PUBLISHING_POST, SCHEDULED_POST]}
        projectId={PROJECT_ID}
      />,
    );

    // Read as announced: the phone's corner count badge is aria-hidden.
    expect(screen.getAllByRole("tab")).toEqual(
      ["Drafts 2", "Performance"].map((name) =>
        screen.getByRole("tab", { name }),
      ),
    );
    const drafts = screen.getByTestId("social-posts-section-drafts");
    const publishing = within(drafts).getByTestId(
      "social-post-post-publishing",
    );
    expect(within(publishing).getByText("Publishing text")).toBeVisible();
    expect(
      within(publishing).getByTestId("social-post-status-PUBLISHING"),
    ).toHaveTextContent("Publishing…");
    expect(
      within(publishing).queryByRole("button", {
        name: "Post actions for this draft",
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("social-post-post-scheduled"),
    ).not.toBeInTheDocument();
  });

  it("keeps a draft on Drafts while publishing and removes it once published", () => {
    const draft = buildPost();
    const { rerender } = render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[draft]}
        projectId={PROJECT_ID}
      />,
    );

    expect(getTab("Drafts")).toHaveTextContent("Drafts 1");
    const drafts = screen.getByTestId("social-posts-section-drafts");
    const draftRow = within(drafts).getByTestId(`social-post-${draft.id}`);
    expect(within(draftRow).getByText(draft.text)).toBeVisible();

    rerender(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          buildPost({ ...PUBLISHING_POST, id: draft.id, text: draft.text }),
        ]}
        projectId={PROJECT_ID}
      />,
    );

    expect(getTab("Drafts")).toHaveTextContent("Drafts 1");
    const publishing = within(drafts).getByTestId(`social-post-${draft.id}`);
    expect(within(publishing).getByText(draft.text)).toBeVisible();
    expect(
      within(publishing).getByTestId("social-post-status-PUBLISHING"),
    ).toHaveTextContent("Publishing…");

    rerender(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          buildPost({ ...PUBLISHED_POST, id: draft.id, text: draft.text }),
        ]}
        projectId={PROJECT_ID}
      />,
    );

    expect(getTab("Drafts")).toHaveTextContent(/^Drafts$/);
    expect(
      within(drafts).queryByTestId(`social-post-${draft.id}`),
    ).not.toBeInTheDocument();
    expect(
      within(drafts).getByRole("heading", { name: "No drafts yet." }),
    ).toBeVisible();
  });

  it("moves a publishing post from Drafts to Needs attention when it fails", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[PUBLISHING_POST]}
        projectId={PROJECT_ID}
      />,
    );

    expect(getTab("Drafts")).toHaveTextContent("Drafts 1");
    const drafts = screen.getByTestId("social-posts-section-drafts");
    expect(
      within(drafts).getByTestId(`social-post-${PUBLISHING_POST.id}`),
    ).toBeVisible();
    expect(
      screen.queryByRole("tab", { name: /^Needs attention/ }),
    ).not.toBeInTheDocument();

    rerender(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          buildPost({
            ...FAILED_POST,
            id: PUBLISHING_POST.id,
            text: PUBLISHING_POST.text,
          }),
        ]}
        projectId={PROJECT_ID}
      />,
    );

    expect(getTab("Drafts")).toHaveTextContent(/^Drafts$/);
    expect(
      within(drafts).queryByTestId(`social-post-${PUBLISHING_POST.id}`),
    ).not.toBeInTheDocument();
    expect(getTab("Needs attention")).toHaveTextContent("Needs attention 1");

    await openTab(user, "Needs attention");
    const attention = screen.getByTestId("social-posts-section-attention");
    const failed = within(attention).getByTestId(
      `social-post-${PUBLISHING_POST.id}`,
    );
    expect(within(failed).getByText(PUBLISHING_POST.text)).toBeVisible();
    expect(
      within(failed).getByTestId("social-post-status-FAILED"),
    ).toBeVisible();
  });

  it("prefers the account name on an attention row and keeps the handle when there is no name", async () => {
    const user = userEvent.setup();
    const named = buildPost({
      status: "FAILED",
      socialConnection: {
        personalProfile: false,
        id: "connection-1",
        externalHandle: "sokosumi",
        displayName: "Sokosumi HQ",
        avatarUrl: null,
        subscriptionType: null,
        status: "active",
      },
    });
    const { rerender } = render(
      <ProjectSocialPosts
        connections={[buildConnection({ displayName: "Sokosumi HQ" })]}
        posts={[named]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Needs attention");
    const namedRow = screen.getByTestId("social-post-post-draft");
    expect(within(namedRow).getByText("Sokosumi HQ")).toBeVisible();
    expect(within(namedRow).queryByText("@sokosumi")).not.toBeInTheDocument();

    rerender(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          buildPost({
            status: "FAILED",
            socialConnection: {
              personalProfile: false,
              id: "connection-1",
              externalHandle: "sokosumi",
              displayName: null,
              avatarUrl: null,
              subscriptionType: null,
              status: "active",
            },
          }),
        ]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Needs attention");
    const handleRow = screen.getByTestId("social-post-post-draft");
    expect(within(handleRow).getByText("@sokosumi")).toBeVisible();
  });

  it("shows a named user author without the User prefix", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[buildPost({ status: "FAILED" })]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Needs attention");
    const draftRow = screen.getByTestId("social-post-post-draft");
    expect(within(draftRow).getByText("Alice")).toBeVisible();
    expect(
      within(draftRow).queryByText("User · Alice"),
    ).not.toBeInTheDocument();
    expect(within(draftRow).queryByText("User")).not.toBeInTheDocument();
  });

  it("keeps the kind prefix on coworker authors", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          buildPost({
            status: "FAILED",
            creator: { kind: "coworker", id: "coworker-1", name: "Scout" },
          }),
        ]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Needs attention");
    const draftRow = screen.getByTestId("social-post-post-draft");
    expect(within(draftRow).getByText("Coworker · Scout")).toBeVisible();
  });

  it("opens Social on its calendar, with Accounts as the last tab", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        accounts={<p>Accounts panel</p>}
        actions={<button type="button">Page action</button>}
        calendar={<p>Calendar panel</p>}
        connections={[buildConnection()]}
        posts={[buildPost()]}
        projectId={PROJECT_ID}
      />,
    );

    // Read as announced: the phone's corner count badge is aria-hidden.
    expect(screen.getAllByRole("tab")).toEqual(
      ["Calendar", "Drafts 1", "Performance", "Accounts 1"].map((name) =>
        screen.getByRole("tab", { name }),
      ),
    );
    expect(screen.getByText("Calendar panel")).toBeVisible();
    expect(screen.getByRole("button", { name: "Page action" })).toBeVisible();

    await openTab(user, "Accounts");
    expect(screen.getByText("Accounts panel")).toBeVisible();
    expect(screen.queryByText("Calendar panel")).not.toBeInTheDocument();
  });

  it("keeps Social up with a retry when a linked post failed", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        accounts={<p>Accounts panel</p>}
        calendar={<p>Calendar panel</p>}
        connections={[buildConnection()]}
        posts={[buildPost()]}
        projectId={PROJECT_ID}
        selectedPostFailed
      />,
    );

    expect(screen.getByText("Calendar panel")).toBeVisible();
    const failed = screen.getByTestId("social-selected-post-load-error");
    expect(failed).toHaveAttribute("role", "status");
    expect(within(failed).getByText("Couldn't open that post")).toBeVisible();
    await user.click(within(failed).getByRole("button", { name: "Try again" }));
    expect(refreshMock).toHaveBeenCalledOnce();
  });

  it("keeps Calendar open with a retry when the calendar failed", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        accounts={<p>Accounts panel</p>}
        calendarFailed
        connections={[buildConnection()]}
        posts={[buildPost()]}
        projectId={PROJECT_ID}
      />,
    );

    expect(getTab("Calendar")).toHaveAttribute("aria-selected", "true");
    const failed = screen.getByTestId("social-calendar-load-error");
    expect(
      within(failed).getByText("Couldn't load the calendar"),
    ).toBeVisible();
    expect(screen.queryByText("Calendar panel")).not.toBeInTheDocument();
    await user.click(within(failed).getByRole("button", { name: "Try again" }));
    expect(refreshMock).toHaveBeenCalledOnce();
  });

  it("sizes the tab row like Tasks: content-width pills, action on the right", () => {
    render(
      <ProjectSocialPosts
        accounts={<p>Accounts panel</p>}
        actions={<button type="button">Page action</button>}
        calendar={<p>Calendar panel</p>}
        connections={[buildConnection()]}
        posts={[FAILED_POST]}
        projectId={PROJECT_ID}
      />,
    );

    const tablist = screen.getByRole("tablist");
    expect(tablist).toHaveClass(
      "w-fit",
      "bg-card-background",
      "@max-[42rem]:w-full",
    );
    // A narrow row fits every tab as an icon instead of scrolling sideways.
    expect(tablist).not.toHaveClass("max-sm:overflow-x-auto");
    expect(tablist).not.toHaveClass("min-h-11", "flex-1");
    expect(tablist.parentElement).toHaveClass(
      "@container",
      "min-w-0",
      "flex-1",
    );
    expect(tablist.parentElement?.parentElement).toHaveClass("justify-between");
    for (const tab of screen.getAllByRole("tab")) {
      expect(tab).not.toHaveClass("min-h-11");
    }
    expect(screen.getByRole("button", { name: "Page action" })).toBeVisible();
  });

  it("opens a linked draft preview without changing the calendar tab", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        calendar={<p>Calendar panel</p>}
        connections={[buildConnection()]}
        posts={[buildPost()]}
        projectId={PROJECT_ID}
        selectedPostId="post-draft"
      />,
    );
    expect(screen.getByRole("dialog")).toBeVisible();
    await user.keyboard("{Escape}");
    expect(getTab("Calendar")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Calendar panel")).toBeVisible();
  });

  it("leads with connecting an account while the project has none", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        accounts={<p>Accounts panel</p>}
        calendar={<p>Calendar panel</p>}
        connections={[]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    const prompt = screen.getByTestId("social-connect-prompt");
    expect(
      within(prompt).getByText("Connect an account to start posting"),
    ).toBeVisible();
    expect(
      within(prompt).getByText("Posts go out from this project's accounts."),
    ).toBeVisible();
    expect(
      within(prompt).getByRole("button", {
        name: "Connect account",
      }),
    ).toHaveClass("h-11", "md:h-8");
    await user.click(
      within(prompt).getByRole("button", {
        name: "Connect account",
      }),
    );

    expect(getTab("Accounts")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Accounts panel")).toBeVisible();
    expect(
      screen.queryByTestId("social-connect-prompt"),
    ).not.toBeInTheDocument();
  });

  it("counts connected accounts on the Accounts tab and drops the prompt", () => {
    render(
      <ProjectSocialPosts
        accounts={<p>Accounts panel</p>}
        calendar={<p>Calendar panel</p>}
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    expect(getTab("Accounts")).toHaveTextContent("Accounts 1");
    expect(
      screen.queryByTestId("social-connect-prompt"),
    ).not.toBeInTheDocument();
  });

  it("counts expired accounts and asks to reconnect instead of connect", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        accountCount={2}
        accounts={<p>Accounts panel</p>}
        calendar={<p>Calendar panel</p>}
        connections={[]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    expect(getTab("Accounts")).toHaveTextContent("Accounts 2");
    expect(
      screen.queryByTestId("social-connect-prompt"),
    ).not.toBeInTheDocument();

    const prompt = screen.getByTestId("social-reconnect-prompt");
    expect(within(prompt).getByText("Reconnect to post")).toBeVisible();
    await user.click(within(prompt).getByRole("button", { name: "Reconnect" }));

    expect(getTab("Accounts")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Accounts panel")).toBeVisible();
    expect(
      screen.queryByTestId("social-reconnect-prompt"),
    ).not.toBeInTheDocument();
  });

  it("keeps Accounts open with a retry when the list failed", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        accounts={<p>Accounts panel</p>}
        accountsFailed
        calendar={<p>Calendar panel</p>}
        connections={[]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    expect(
      screen.queryByTestId("social-connect-prompt"),
    ).not.toBeInTheDocument();
    await openTab(user, "Accounts");
    const failed = screen.getByTestId("social-accounts-load-error");
    expect(within(failed).getByText("Couldn't load accounts")).toBeVisible();
    expect(screen.queryByText("Accounts panel")).not.toBeInTheDocument();
    await user.click(within(failed).getByRole("button", { name: "Try again" }));
    expect(refreshMock).toHaveBeenCalledOnce();
  });

  it("opens the tab the URL names", () => {
    renderUi(
      <NuqsTestingAdapter searchParams="?tab=drafts">
        <SocialComposeProvider>
          <ProjectSocialPosts
            accounts={<p>Accounts panel</p>}
            calendar={<p>Calendar panel</p>}
            connections={[buildConnection()]}
            posts={[buildPost()]}
            projectId={PROJECT_ID}
          />
        </SocialComposeProvider>
      </NuqsTestingAdapter>,
    );

    expect(getTab("Drafts")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("social-post-post-draft")).toBeVisible();
  });

  it("opens a linked scheduled post in a dialog without a Selected post section", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        calendar={<p>Calendar panel</p>}
        connections={[buildConnection()]}
        posts={[SCHEDULED_POST]}
        projectId={PROJECT_ID}
        selectedPostId="post-scheduled"
      />,
    );
    expect(
      within(screen.getByRole("dialog")).getByText("Scheduled text"),
    ).toBeVisible();
    expect(
      screen.queryByTestId("social-posts-selected"),
    ).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(getTab("Calendar")).toHaveAttribute("aria-selected", "true");
  });

  it("keeps Drafts open with a retry when the first page failed", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        failedSections={["drafts"]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    const drafts = screen.getByTestId("social-posts-load-error-drafts");
    expect(within(drafts).getByText("Couldn't load drafts")).toBeVisible();
    await user.click(within(drafts).getByRole("button", { name: "Try again" }));
    expect(refreshMock).toHaveBeenCalledOnce();
    expect(
      within(screen.getByTestId("social-posts-section-drafts")).queryByText(
        "No drafts yet.",
      ),
    ).not.toBeInTheDocument();
  });

  it("keeps the retry above a linked draft when the Drafts list failed", async () => {
    const user = userEvent.setup();
    const linked = buildPost({ id: "linked-draft", status: "DRAFT" });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        failedSections={["drafts"]}
        posts={[linked]}
        projectId={PROJECT_ID}
      />,
    );

    const failed = screen.getByTestId("social-posts-load-error-drafts");
    expect(failed).toHaveAttribute("role", "status");
    expect(within(failed).getByText("Couldn't load drafts")).toBeVisible();
    expect(
      within(screen.getByTestId("social-posts-drafts-grid")).getAllByRole(
        "listitem",
      ),
    ).not.toHaveLength(0);
    await user.click(within(failed).getByRole("button", { name: "Try again" }));
    expect(refreshMock).toHaveBeenCalledOnce();
  });

  it("keeps Needs attention so a failed first page can retry", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        failedSections={["attention"]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Needs attention");
    const attention = screen.getByTestId("social-posts-load-error-attention");
    expect(
      within(attention).getByText("Couldn't load posts that need attention"),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  });

  it("tells an empty tab how it fills", () => {
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    const drafts = screen.getByTestId("social-posts-section-drafts");
    expect(
      within(drafts).getByRole("heading", { name: "No drafts yet." }),
    ).toBeVisible();
    expect(
      within(drafts).getByText("Save a draft to finish later."),
    ).toBeVisible();
    expect(
      screen.queryByRole("tab", { name: /^Needs attention/ }),
    ).not.toBeInTheDocument();
  });

  it("tells a paged empty tab that more posts wait", () => {
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        nextCursors={{ drafts: "drafts-cursor" }}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    const drafts = screen.getByTestId("social-posts-section-drafts");
    expect(within(drafts).getByText("More posts are available.")).toBeVisible();
    expect(
      within(drafts).getByRole("button", { name: "Load more" }),
    ).toBeVisible();
    expect(
      within(drafts).queryByText("No drafts yet."),
    ).not.toBeInTheDocument();
  });

  it("keeps Needs attention when more pages wait with no rows yet", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        nextCursors={{ attention: "attn-cursor" }}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Needs attention");
    const attention = screen.getByTestId("social-posts-section-attention");
    expect(
      within(attention).getByText("More posts are available."),
    ).toBeVisible();
    expect(
      within(attention).getByRole("button", { name: "Load more" }),
    ).toBeVisible();
  });

  it("opens the composer when Social links here with ?compose=new", () => {
    renderUi(
      <TestQueryProvider>
        <NuqsTestingAdapter searchParams="?compose=new">
          <SocialComposeProvider>
            <ProjectSocialPosts
              connections={[buildConnection()]}
              posts={[]}
              projectId={PROJECT_ID}
            />
          </SocialComposeProvider>
        </NuqsTestingAdapter>
      </TestQueryProvider>,
    );

    expect(
      within(screen.getByRole("dialog")).getByRole("heading", {
        name: "New post",
      }),
    ).toBeInTheDocument();
  });

  it("opens the composer with a studio image and caption", () => {
    writeSocialComposePrefill(PROJECT_ID, {
      media: [IMAGE_REF],
      text: "Launch day.",
    });

    renderUi(
      <TestQueryProvider>
        <NuqsTestingAdapter searchParams="?compose=new">
          <SocialComposeProvider>
            <ProjectSocialPosts
              connections={[buildConnection()]}
              posts={[]}
              projectId={PROJECT_ID}
            />
          </SocialComposeProvider>
        </NuqsTestingAdapter>
      </TestQueryProvider>,
    );

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByLabelText("Text")).toHaveValue("Launch day.");
    expect(within(dialog).getByTestId("social-post-media")).toBeVisible();
    expect(
      within(dialog).getByTestId("social-post-media").querySelectorAll("img"),
    ).toHaveLength(1);
  });

  it("forgets the studio prefill when the composer closes", async () => {
    const user = userEvent.setup();
    writeSocialComposePrefill(PROJECT_ID, { media: [IMAGE_REF] });

    renderUi(
      <TestQueryProvider>
        <NuqsTestingAdapter searchParams="?compose=new">
          <SocialComposeProvider>
            <ProjectSocialPosts
              connections={[buildConnection()]}
              posts={[]}
              projectId={PROJECT_ID}
            />
          </SocialComposeProvider>
        </NuqsTestingAdapter>
      </TestQueryProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    // The attached image counts as unsaved work, so closing asks first.
    await user.click(await screen.findByRole("button", { name: "Discard" }));

    expect(
      sessionStorage.getItem(`sokosumi.social-compose.${PROJECT_ID}`),
    ).toBe(null);
  });

  it.each(["button", "meta", "ctrl"])(
    "saves a Studio draft with %s without choosing an account or publishing",
    async (submit) => {
      const user = userEvent.setup();
      writeRememberedComposerAccounts("org_1", PROJECT_ID, ["connection-1"]);
      writeSocialComposePrefill(PROJECT_ID, {
        media: [IMAGE_REF],
        text: "Launch day.",
      });
      render(
        <ProjectSocialPosts
          connections={[buildConnection()]}
          posts={[]}
          projectId={PROJECT_ID}
        />,
        "?compose=new",
      );
      const dialog = screen.getByRole("dialog");
      expect(
        within(dialog).getByRole("button", { name: "X @sokosumi" }),
      ).toHaveAttribute("aria-pressed", "false");
      expect(
        within(dialog).getByRole("button", { name: "Now" }),
      ).toHaveAttribute("aria-pressed", "false");
      expect(
        within(dialog).queryByRole("button", { name: "Post now" }),
      ).not.toBeInTheDocument();
      const save = within(dialog).getByRole("button", { name: "Save draft" });
      expect(save.querySelector("kbd")).toBeInTheDocument();

      if (submit === "button") await user.click(save);
      else {
        fireEvent.keyDown(within(dialog).getByLabelText("Text"), {
          key: "Enter",
          metaKey: submit === "meta",
          ctrlKey: submit === "ctrl",
        });
      }

      await waitFor(() => {
        expect(createProjectSocialPost).toHaveBeenCalledWith({
          projectId: PROJECT_ID,
          text: "Launch day.",
          media: [IMAGE_REF],
          socialConnectionId: null,
        });
      });
      expect(publishProjectSocialPost).not.toHaveBeenCalled();
      expect(scheduleProjectSocialPost).not.toHaveBeenCalled();
    },
  );

  it("requires an account and an explicit Now choice before publishing from Studio", async () => {
    const user = userEvent.setup();
    writeSocialComposePrefill(PROJECT_ID, {
      media: [IMAGE_REF],
      text: "Launch day.",
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
      "?compose=new",
    );
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "X @sokosumi" }),
    );
    expect(
      within(dialog).getByRole("button", { name: "Save draft" }),
    ).toBeEnabled();
    expect(
      within(dialog).queryByRole("button", { name: "Post now" }),
    ).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Now" }));
    await user.click(within(dialog).getByRole("button", { name: "Post now" }));

    await waitFor(() => {
      expect(publishProjectSocialPost).toHaveBeenCalledTimes(1);
    });
    expect(createProjectSocialPost).toHaveBeenCalledWith(
      expect.objectContaining({ socialConnectionId: "connection-1" }),
    );
  });

  it("schedules from Studio only after choosing a time and an account", async () => {
    freezeClock();
    const user = userEvent.setup();
    writeSocialComposePrefill(PROJECT_ID, {
      media: [IMAGE_REF],
      text: "Launch day.",
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
      "?compose=new",
    );
    const dialog = screen.getByRole("dialog");
    await pickInAnHour(user, dialog);
    expect(
      within(dialog).getByRole("button", { name: /^Schedule for / }),
    ).toBeDisabled();
    await user.click(
      within(dialog).getByRole("button", { name: "X @sokosumi" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: /^Schedule for / }),
    );

    await waitFor(() => {
      expect(createProjectSocialPost).toHaveBeenCalledWith(
        expect.objectContaining({
          scheduledAt: IN_AN_HOUR.toISOString(),
          socialConnectionId: "connection-1",
        }),
      );
    });
    expect(publishProjectSocialPost).not.toHaveBeenCalled();
  });

  it.each(["draft", "publish", "schedule"] as const)(
    "refreshes the X tier for a long Studio caption and respects the explicit %s action",
    async (action) => {
      freezeClock();
      getSubscriptionMock.mockResolvedValue({
        data: { subscriptionType: "Premium", textLimit: 25000 },
      });
      const user = userEvent.setup();
      const caption = "x".repeat(1000);
      writeRememberedComposerAccounts("org_1", PROJECT_ID, ["connection-1"]);
      writeSocialComposePrefill(PROJECT_ID, {
        media: [IMAGE_REF],
        text: caption,
      });
      render(
        <ProjectSocialPosts
          connections={[buildConnection()]}
          posts={[]}
          projectId={PROJECT_ID}
        />,
        "?compose=new",
      );
      const dialog = screen.getByRole("dialog");
      expect(getSubscriptionMock).not.toHaveBeenCalled();
      expect(within(dialog).getByLabelText("Text")).toHaveValue(caption);
      expect(
        within(dialog).getByRole("button", { name: "X @sokosumi" }),
      ).toHaveAttribute("aria-pressed", "false");
      expect(
        within(dialog).getByRole("button", { name: "Now" }),
      ).toHaveAttribute("aria-pressed", "false");

      await user.click(
        within(dialog).getByRole("button", { name: "X @sokosumi" }),
      );
      await waitFor(() =>
        expect(
          within(dialog).getByTestId("social-post-character-count"),
        ).toHaveTextContent("1000 / 25000"),
      );
      expect(getSubscriptionMock).toHaveBeenCalledExactlyOnceWith(
        PROJECT_ID,
        "connection-1",
      );
      expect(
        within(dialog).getByRole("button", { name: "Save draft" }),
      ).toBeEnabled();
      expect(
        within(dialog).queryByRole("button", { name: "Post now" }),
      ).not.toBeInTheDocument();

      if (action === "publish") {
        await user.click(within(dialog).getByRole("button", { name: "Now" }));
      } else if (action === "schedule") {
        await pickInAnHour(user, dialog);
      }
      fireEvent.keyDown(within(dialog).getByLabelText("Text"), {
        key: "Enter",
        ctrlKey: true,
      });

      await waitFor(() => {
        expect(createProjectSocialPost).toHaveBeenCalledExactlyOnceWith({
          projectId: PROJECT_ID,
          text: caption,
          media: [IMAGE_REF],
          socialConnectionId: "connection-1",
          ...(action === "schedule"
            ? {
                scheduledAt: IN_AN_HOUR.toISOString(),
                timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
              }
            : {}),
        });
      });
      if (action === "publish") {
        await waitFor(() =>
          expect(publishProjectSocialPost).toHaveBeenCalledExactlyOnceWith({
            projectId: PROJECT_ID,
            postId: "post-new",
            revision: 0,
          }),
        );
      } else {
        expect(publishProjectSocialPost).not.toHaveBeenCalled();
      }
      expect(scheduleProjectSocialPost).not.toHaveBeenCalled();
    },
  );

  it("preserves composer edits when the Studio prefill changes while it is open", async () => {
    const user = userEvent.setup();
    writeSocialComposePrefill(PROJECT_ID, {
      media: [IMAGE_REF],
      text: "First caption.",
    });
    const view = render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
      "?compose=new",
    );
    const text = within(screen.getByRole("dialog")).getByLabelText("Text");
    await user.clear(text);
    await user.type(text, "My edited post.");
    writeSocialComposePrefill(PROJECT_ID, {
      media: [IMAGE_REF],
      text: "Late caption.",
    });
    view.rerender(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    expect(text).toHaveValue("My edited post.");
  });

  it("says why Post now is off when the draft is empty", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    const postNow = within(dialog).getByRole("button", { name: "Post now" });
    const trigger = postNow.parentElement;
    if (!trigger) throw new Error("Post now has no tooltip trigger");
    expect(postNow).toBeDisabled();
    expect(postNow).toHaveAttribute("aria-describedby");
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

    act(() => trigger.focus());
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "Add text or media.",
    );

    await user.hover(trigger);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "Add text or media.",
    );
  });

  it("hides the Post now shortcut until the draft can post", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    const postNow = within(dialog).getByRole("button", { name: "Post now" });
    expect(postNow).toBeDisabled();
    expect(postNow.querySelector("kbd")).not.toBeInTheDocument();

    await user.type(within(dialog).getByLabelText("Text"), "Hello");
    const enabled = within(dialog).getByRole("button", {
      name: "Post now",
      busy: false,
    });
    expect(enabled).toBeEnabled();
    expect(enabled.querySelector("kbd")).toHaveTextContent("⌘↵");
  });

  it("says why Save draft is off when the draft is empty", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    const saveDraft = within(dialog).getByRole("button", {
      name: "Save draft",
    });
    const trigger = saveDraft.parentElement;
    if (!trigger) throw new Error("Save draft has no tooltip trigger");
    expect(saveDraft).toBeDisabled();
    expect(saveDraft).toHaveAttribute("aria-describedby");
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

    act(() => trigger.focus());
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "Add text or media.",
    );

    await user.hover(trigger);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "Add text or media.",
    );
  });

  it("offers only an untargeted draft when all connected platforms are disabled", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection({
            provider: "tiktok",
            externalHandle: "sokosumi.tiktok",
          }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );
    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    const account = within(dialog).getByRole("button", {
      name: "TikTok @sokosumi.tiktok",
    });
    expect(account).toBeDisabled();
    expect(account).toHaveAttribute("aria-pressed", "false");
    expect(
      within(dialog).queryByRole("button", { name: "Post now" }),
    ).toBeNull();
    await user.type(within(dialog).getByLabelText("Text"), "Saved for later");
    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );
    await waitFor(() =>
      expect(createProjectSocialPost).toHaveBeenCalledWith(
        expect.objectContaining({
          text: "Saved for later",
          socialConnectionId: null,
        }),
      ),
    );
  });

  it.each(SOCIAL_POST_PROVIDERS)(
    "lets a workspace pick %s in the composer once Core enables it",
    async (provider) => {
      const user = userEvent.setup();
      const connection = buildConnection({ provider });
      render(
        <SocialProviderAvailabilityProvider
          enabledProviders={SOCIAL_POST_PROVIDERS}
        >
          <ProjectSocialPosts
            connections={[connection]}
            posts={[]}
            projectId={PROJECT_ID}
          />
        </SocialProviderAvailabilityProvider>,
      );
      await user.click(screen.getByRole("button", { name: "New post" }));
      const dialog = screen.getByRole("dialog");
      const account = within(dialog).getByRole("button", {
        name: `${socialPostProviderLabel(provider)} @sokosumi`,
      });
      expect(account).toBeEnabled();
      expect(account).toHaveAttribute("aria-pressed", "true");
      expect(within(dialog).queryByText("Coming soon")).toBeNull();
    },
  );

  it("lists released Instagram and Facebook accounts before Coming soon accounts", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection({ id: "tiktok", provider: "tiktok" }),
          buildConnection({ id: "instagram", provider: "instagram" }),
          buildConnection({ id: "facebook", provider: "facebook" }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );
    await user.click(screen.getByRole("button", { name: "New post" }));
    const accounts = within(screen.getByRole("dialog")).getByRole("group", {
      name: "Post to",
    });
    expect(
      within(accounts)
        .getAllByRole("button")
        .map((account) => account.getAttribute("aria-label")),
    ).toEqual([
      "Instagram @sokosumi",
      "Facebook @sokosumi",
      "TikTok @sokosumi",
    ]);
    expect(
      within(accounts).getByRole("button", { name: "Instagram @sokosumi" }),
    ).toBeEnabled();
    expect(
      within(accounts).getByRole("button", { name: "Facebook @sokosumi" }),
    ).toBeEnabled();
    expect(
      within(accounts).getByRole("button", { name: "TikTok @sokosumi" }),
    ).toBeDisabled();
  });

  it.each(["youtube", "linkedin", "instagram", "facebook"] as const)(
    "picks an existing %s account in a public workspace",
    async (provider) => {
      const user = userEvent.setup();
      render(
        <ProjectSocialPosts
          connections={[buildConnection({ provider })]}
          posts={[]}
          projectId={PROJECT_ID}
        />,
      );
      await user.click(screen.getByRole("button", { name: "New post" }));
      const account = within(screen.getByRole("dialog")).getByRole("button", {
        name: `${socialPostProviderLabel(provider)} @sokosumi`,
      });
      expect(account).toBeEnabled();
      expect(account).toHaveAttribute("aria-pressed", "true");
    },
  );

  it.each([["tiktok", "TikTok"]] as const)(
    "shows %s with a disabled Coming soon badge and ignores remembered selections",
    async (provider, name) => {
      const user = userEvent.setup();
      writeRememberedComposerAccounts("org_1", PROJECT_ID, [
        "disabled-connection",
      ]);
      render(
        <ProjectSocialPosts
          connections={[
            buildConnection({
              id: "disabled-connection",
              provider,
              externalHandle: "future",
            }),
            buildConnection(),
          ]}
          posts={[]}
          projectId={PROJECT_ID}
        />,
      );
      await user.click(screen.getByRole("button", { name: "New post" }));
      const dialog = screen.getByRole("dialog");
      const accounts = within(dialog).getByRole("group", { name: "Post to" });
      const disabledAccount = within(accounts).getByRole("button", {
        name: `${name} @future`,
      });
      expect(disabledAccount).toBeDisabled();
      expect(disabledAccount).toHaveAttribute("aria-pressed", "false");
      expect(within(disabledAccount).getByText("Coming soon")).toHaveAttribute(
        "data-slot",
        "badge",
      );
      await user.click(disabledAccount);
      expect(disabledAccount).toHaveAttribute("aria-pressed", "false");
      expect(
        within(accounts).getByRole("button", { name: "X @sokosumi" }),
      ).toHaveAttribute("aria-pressed", "true");
      await user.type(
        within(dialog).getByLabelText("Text"),
        "Account-specific text",
      );
      await user.click(
        within(dialog).getByRole("button", { name: "Save draft" }),
      );
      await waitFor(() =>
        expect(createProjectSocialPost).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            socialConnectionId: "connection-1",
            text: "Account-specific text",
          }),
        ),
      );
    },
  );

  it("lets an existing disabled-provider draft move to X before saving", async () => {
    const user = userEvent.setup();
    const disabledConnection = buildConnection({
      id: "connection-tiktok",
      provider: "tiktok",
      externalHandle: "future",
    });
    const draft = buildPost({
      provider: "tiktok",
      socialConnection: disabledConnection,
    });
    render(
      <ProjectSocialPosts
        connections={[disabledConnection, buildConnection()]}
        posts={[draft]}
        projectId={PROJECT_ID}
      />,
    );
    await openTab(user, "Drafts");
    await openRowMenu(user, draft.id);
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByRole("button", { name: "TikTok @future" }),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: "Save draft" }),
    ).toBeDisabled();
    await user.click(
      within(dialog).getByRole("button", { name: "X @sokosumi" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );
    await waitFor(() =>
      expect(updateProjectSocialPost).toHaveBeenCalledWith(
        expect.objectContaining({
          postId: draft.id,
          socialConnectionId: "connection-1",
        }),
      ),
    );
    expect(updateProjectSocialPost).toHaveBeenCalledWith(
      expect.not.objectContaining({ text: expect.anything() }),
    );
  });

  it("moves a disabled draft onto X before scheduling edited content", async () => {
    freezeClock();
    const user = userEvent.setup();
    const disabledConnection = buildConnection({
      id: "connection-tiktok",
      provider: "tiktok",
      externalHandle: "future",
    });
    const draft = buildPost({
      provider: "tiktok",
      socialConnection: disabledConnection,
      revision: 4,
    });
    const text = "Move to X before scheduling";
    vi.mocked(updateProjectSocialPost).mockResolvedValueOnce({
      ok: true,
      value: buildPost({
        text,
        socialConnection: buildConnection(),
        revision: 5,
      }),
    });
    render(
      <ProjectSocialPosts
        connections={[disabledConnection, buildConnection()]}
        posts={[draft]}
        projectId={PROJECT_ID}
      />,
    );
    await openTab(user, "Drafts");
    await openRowMenu(user, draft.id);
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "X @sokosumi" }),
    );
    fireEvent.change(within(dialog).getByLabelText("Text"), {
      target: { value: text },
    });
    await pickInAnHour(user, dialog);
    await user.click(
      within(dialog).getByRole("button", { name: /^Schedule for / }),
    );
    await waitFor(() => {
      expect(updateProjectSocialPost).toHaveBeenCalledExactlyOnceWith({
        projectId: PROJECT_ID,
        postId: draft.id,
        text,
        firstComment: "",
        media: [],
        socialConnectionId: "connection-1",
        revision: 4,
      });
      expect(scheduleProjectSocialPost).toHaveBeenCalledExactlyOnceWith({
        projectId: PROJECT_ID,
        postId: draft.id,
        scheduledAt: IN_AN_HOUR.toISOString(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        socialConnectionId: "connection-1",
        revision: 5,
      });
    });
    expect(
      vi.mocked(updateProjectSocialPost).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(scheduleProjectSocialPost).mock.invocationCallOrder[0]!,
    );
  });

  it("lets a failed disabled-provider post be repaired as an X draft", async () => {
    const user = userEvent.setup();
    const disabledConnection = buildConnection({
      id: "connection-li",
      provider: "tiktok",
      externalHandle: "future",
    });
    const failed = buildPost({
      ...FAILED_POST,
      provider: "tiktok",
      socialConnection: disabledConnection,
      canEdit: true,
    });
    vi.mocked(updateProjectSocialPost).mockResolvedValueOnce({
      ok: true,
      value: buildPost({
        id: failed.id,
        text: failed.text,
        socialConnection: buildConnection(),
        revision: 6,
      }),
    });
    render(
      <ProjectSocialPosts
        connections={[disabledConnection, buildConnection()]}
        posts={[failed]}
        projectId={PROJECT_ID}
      />,
    );
    await openTab(user, "Needs attention");
    await openRowMenu(user, failed.id);
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByRole("button", { name: "TikTok @future" }),
    ).toBeDisabled();
    await user.click(
      within(dialog).getByRole("button", { name: "X @sokosumi" }),
    );
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(updateProjectSocialPost).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          postId: failed.id,
          socialConnectionId: "connection-1",
          revision: 5,
        }),
      ),
    );
    expect(updateProjectSocialPost).toHaveBeenCalledWith(
      expect.not.objectContaining({ text: expect.anything() }),
    );
    expect(scheduleProjectSocialPost).not.toHaveBeenCalled();
    expect(publishProjectSocialPost).not.toHaveBeenCalled();
  });

  it("hides the Post now hint once the draft can post", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.keyboard("Hello");
    const postNow = within(dialog).getByRole("button", { name: "Post now" });
    expect(postNow).toBeEnabled();
    expect(postNow).not.toHaveAttribute("aria-describedby");
    await user.hover(postNow);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("cannot schedule onto a disabled platform even with content and a future time", async () => {
    freezeClock();
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection({ provider: "tiktok", externalHandle: "future" }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );
    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Text"), "Ready to schedule");
    await pickInAnHour(user, dialog);
    const schedule = within(dialog).getByRole("button", {
      name: /^Schedule for /,
    });
    expect(schedule).toBeDisabled();
    await user.click(schedule);
    expect(scheduleProjectSocialPost).not.toHaveBeenCalled();
    expect(createProjectSocialPost).not.toHaveBeenCalled();
  });

  it.each(["publish", "schedule"] as const)(
    "allows an Instagram draft without media but blocks %s with the media requirement",
    async (action) => {
      freezeClock();
      const user = userEvent.setup();
      render(
        <ProjectSocialPosts
          connections={[buildConnection({ provider: "instagram" })]}
          posts={[]}
          projectId={PROJECT_ID}
        />,
      );
      await user.click(screen.getByRole("button", { name: "New post" }));
      const dialog = screen.getByRole("dialog");
      expect(
        within(dialog).getByRole("button", { name: "Instagram @sokosumi" }),
      ).toBeEnabled();
      await user.type(within(dialog).getByLabelText("Text"), "Caption draft");
      if (action === "schedule") await pickInAnHour(user, dialog);
      const primary = within(dialog).getByRole("button", {
        name: action === "publish" ? "Post now" : /^Schedule for /,
      });
      expect(primary).toBeDisabled();
      expect(primary).toHaveAccessibleDescription(
        "Instagram requires at least one image or video.",
      );
      await user.click(primary);
      expect(publishProjectSocialPost).not.toHaveBeenCalled();
      expect(scheduleProjectSocialPost).not.toHaveBeenCalled();
      expect(createProjectSocialPost).not.toHaveBeenCalled();
      const saveDraft = within(dialog).getByRole("button", {
        name: "Save draft",
      });
      expect(saveDraft).toBeEnabled();
      await user.click(saveDraft);
      await waitFor(() =>
        expect(createProjectSocialPost).toHaveBeenCalledWith(
          expect.objectContaining({
            text: "Caption draft",
            media: [],
            socialConnectionId: "connection-1",
          }),
        ),
      );
      expect(publishProjectSocialPost).not.toHaveBeenCalled();
      expect(scheduleProjectSocialPost).not.toHaveBeenCalled();
    },
  );

  it("opens the composer from New post and blocks over-limit text", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByRole("heading", { name: "New post" }),
    ).toBeVisible();

    const saveDraft = within(dialog).getByRole("button", {
      name: "Save draft",
    });
    expect(saveDraft).toBeDisabled();

    const textarea = within(dialog).getByLabelText("Text");
    fireEvent.change(textarea, { target: { value: "x".repeat(281) } });
    expect(screen.getByTestId("social-post-character-count")).toHaveTextContent(
      "281 / 280",
    );
    expect(
      screen.getByTestId("social-post-character-count").className,
    ).toContain("text-destructive");
    const tooLong = within(dialog).getByTestId("social-post-too-long");
    expect(tooLong).toHaveTextContent("Text length is over the limit.");
    expect(
      screen.getByTestId("social-post-character-count").parentElement,
    ).toContainElement(tooLong);
    expect(textarea).toHaveAttribute(
      "aria-describedby",
      `${tooLong.id}-count ${tooLong.id}`,
    );
    expect(saveDraft).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: "Post now" }),
    ).toBeDisabled();

    await user.type(textarea, "{backspace}");
    expect(screen.getByTestId("social-post-character-count")).toHaveTextContent(
      "280 / 280",
    );
    expect(
      within(dialog).queryByTestId("social-post-too-long"),
    ).not.toBeInTheDocument();
    expect(saveDraft).toBeEnabled();
  });

  it("uses the Premium X account limit in the counter and platform list", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection({ subscriptionType: "Premium" }),
          buildConnection({
            id: "linkedin",
            provider: "linkedin",
            externalHandle: "sokosumi-co",
          }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );
    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Text"), {
      target: { value: "x".repeat(1000) },
    });
    expect(
      within(dialog).getByTestId("social-post-character-count"),
    ).toHaveTextContent("1000 / 25000");
    expect(
      within(dialog).queryByTestId("social-post-too-long"),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Save draft" }),
    ).toBeEnabled();
    expect(
      within(dialog).getByRole("button", { name: "Post now" }),
    ).toBeEnabled();
    await user.click(
      within(dialog).getByRole("button", { name: "LinkedIn @sokosumi-co" }),
    );
    expect(
      within(dialog).getByTestId("social-post-platform-x"),
    ).toHaveTextContent("X post · 1000 / 25000");
    expect(
      within(dialog).getByRole("button", { name: "Save draft" }),
    ).toBeEnabled();
  });

  it.each([
    [null, "Premium", 280, 25000],
    ["Premium", "None", 25000, 280],
  ] as const)(
    "refreshes the stored %s tier to %s after the subscription endpoint returns",
    async (stored, fresh, oldLimit, newLimit) => {
      const lookup = Promise.withResolvers<{
        data: { subscriptionType: string | null; textLimit: number };
      }>();
      getSubscriptionMock.mockReturnValueOnce(lookup.promise);
      const user = userEvent.setup();
      render(
        <ProjectSocialPosts
          connections={[buildConnection({ subscriptionType: stored })]}
          posts={[]}
          projectId={PROJECT_ID}
        />,
      );
      await user.click(screen.getByRole("button", { name: "New post" }));
      const dialog = screen.getByRole("dialog");
      fireEvent.change(within(dialog).getByLabelText("Text"), {
        target: { value: "x".repeat(5000) },
      });
      fireEvent.change(
        within(dialog).getByTestId("social-post-first-comment"),
        { target: { value: "x".repeat(5000) } },
      );
      expect(
        within(dialog).getByTestId("social-post-character-count"),
      ).toHaveTextContent(`5000 / ${oldLimit}`);
      await act(async () =>
        lookup.resolve({
          data: { subscriptionType: fresh, textLimit: newLimit },
        }),
      );
      await waitFor(() =>
        expect(
          within(dialog).getByTestId("social-post-character-count"),
        ).toHaveTextContent(`5000 / ${newLimit}`),
      );
      expect(
        within(dialog).getByTestId("social-post-first-comment-count"),
      ).toHaveTextContent(`5000 / ${newLimit}`);
      const save = within(dialog).getByRole("button", { name: "Save draft" });
      if (newLimit > 5000) expect(save).toBeEnabled();
      else expect(save).toBeDisabled();
      expect(getSubscriptionMock).toHaveBeenCalledExactlyOnceWith(
        PROJECT_ID,
        "connection-1",
      );
    },
  );

  it("refreshes an X account once per open when selected, including deselecting and reselecting", async () => {
    getSubscriptionMock.mockResolvedValue({
      data: { subscriptionType: "Basic", textLimit: 25000 },
    });
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection({
            id: "linkedin",
            provider: "linkedin",
            externalHandle: "team",
          }),
          buildConnection(),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );
    await user.click(screen.getByRole("button", { name: "New post" }));
    let dialog = screen.getByRole("dialog");
    expect(getSubscriptionMock).not.toHaveBeenCalled();
    await user.click(
      within(dialog).getByRole("button", { name: "X @sokosumi" }),
    );
    await waitFor(() => expect(getSubscriptionMock).toHaveBeenCalledTimes(1));
    await user.click(
      within(dialog).getByRole("button", { name: "X @sokosumi" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "X @sokosumi" }),
    );
    expect(getSubscriptionMock).toHaveBeenCalledTimes(1);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "New post" }));
    dialog = screen.getByRole("dialog");
    const account = within(dialog).getByRole("button", { name: "X @sokosumi" });
    if (account.getAttribute("aria-pressed") !== "true")
      await user.click(account);
    await waitFor(() => expect(getSubscriptionMock).toHaveBeenCalledTimes(2));
  });

  it("keeps the stored Premium limit silently when the refresh fails", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection({ subscriptionType: "Premium" })]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );
    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Text"), {
      target: { value: "x".repeat(5000) },
    });
    await waitFor(() => expect(getSubscriptionMock).toHaveBeenCalledOnce());
    expect(
      within(dialog).getByTestId("social-post-character-count"),
    ).toHaveTextContent("5000 / 25000");
    expect(
      within(dialog).getByRole("button", { name: "Save draft" }),
    ).toBeEnabled();
    expect(toastErrorMock).not.toHaveBeenCalled();
    await user.click(
      within(dialog).getByRole("button", { name: "X @sokosumi" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "X @sokosumi" }),
    );
    expect(getSubscriptionMock).toHaveBeenCalledOnce();
  });

  it("counts URLs, CJK, and emoji by X weights in the text, reply, and platform counters", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection(),
          buildConnection({
            id: "linkedin",
            provider: "linkedin",
            externalHandle: "team",
          }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );
    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    const text = `${"界".repeat(100)} 👨‍👩‍👧‍👦 https://example.com/${"p".repeat(200)}`;
    fireEvent.change(within(dialog).getByLabelText("Text"), {
      target: { value: text },
    });
    fireEvent.change(within(dialog).getByTestId("social-post-first-comment"), {
      target: { value: text },
    });
    expect(
      within(dialog).getByTestId("social-post-character-count"),
    ).toHaveTextContent("227 / 280");
    expect(
      within(dialog).getByTestId("social-post-first-comment-count"),
    ).toHaveTextContent("227 / 280");
    expect(
      within(dialog).getByRole("button", { name: "Save draft" }),
    ).toBeEnabled();
    await user.click(
      within(dialog).getByRole("button", { name: "LinkedIn @team" }),
    );
    expect(
      within(dialog).getByTestId("social-post-platform-x"),
    ).toHaveTextContent("227 / 280");
    expect(
      within(dialog).getByTestId("social-post-platform-linkedin"),
    ).toHaveTextContent(`${text.length} / 3000`);
  });

  it("closes an empty composer without asking", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it.each(["Text", "First comment"])(
    "asks before discarding an unsaved new post's %s",
    async (fieldLabel) => {
      const user = userEvent.setup();
      render(
        <ProjectSocialPosts
          connections={[buildConnection()]}
          posts={[]}
          projectId={PROJECT_ID}
        />,
      );

      await user.click(screen.getByRole("button", { name: "New post" }));
      const dialog = screen.getByRole("dialog");
      await user.type(within(dialog).getByLabelText(fieldLabel), "Unsaved");
      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

      const alert = screen.getByRole("alertdialog");
      expect(within(alert).getByText("Discard changes?")).toBeVisible();
      expect(
        within(alert).getByText("Your changes will be lost."),
      ).toBeVisible();
      expect(dialog).toBeVisible();

      await user.click(
        within(alert).getByRole("button", { name: "Keep editing" }),
      );
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(within(dialog).getByLabelText(fieldLabel)).toHaveValue("Unsaved");

      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await user.click(
        within(screen.getByRole("alertdialog")).getByRole("button", {
          name: "Discard",
        }),
      );
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    },
  );

  it("closes after a successful save without asking", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Text"), "Saved draft");
    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );

    await waitFor(() => {
      expect(createProjectSocialPost).toHaveBeenCalled();
    });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it.each(["Text", "First comment"])(
    "asks before discarding an edited post's %s",
    async (fieldLabel) => {
      const user = userEvent.setup();
      render(
        <ProjectSocialPosts
          connections={[buildConnection()]}
          posts={[buildPost()]}
          projectId={PROJECT_ID}
        />,
      );

      await openTab(user, "Drafts");
      await openRowMenu(user, "post-draft");
      await user.click(screen.getByRole("menuitem", { name: "Edit" }));

      const dialog = screen.getByRole("dialog");
      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

      await openRowMenu(user, "post-draft");
      await user.click(screen.getByRole("menuitem", { name: "Edit" }));
      const editor = screen.getByRole("dialog");
      fireEvent.change(within(editor).getByLabelText(fieldLabel), {
        target: { value: "Changed draft" },
      });
      await user.click(within(editor).getByRole("button", { name: "Cancel" }));
      expect(screen.getByRole("alertdialog")).toBeVisible();
      expect(editor).toBeVisible();
    },
  );

  it.each(["FAILED", "MISSED"] as const)(
    "closes an unchanged past-due %s editor without asking to discard",
    async (status) => {
      freezeClock();
      const user = userEvent.setup();
      render(
        <ProjectSocialPosts
          connections={[buildConnection()]}
          posts={[{ ...FAILED_POST, status }]}
          projectId={PROJECT_ID}
        />,
      );

      await openTab(user, "Needs attention");
      await openRowMenu(user, "post-failed");
      await user.click(screen.getByRole("menuitem", { name: "Edit" }));
      const dialog = screen.getByRole("dialog");
      expect(
        within(dialog).getByRole("button", { name: "Save" }),
      ).toBeEnabled();
      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(updateProjectSocialPost).not.toHaveBeenCalled();
      expect(scheduleProjectSocialPost).not.toHaveBeenCalled();
    },
  );

  it("shows where the post goes at the top of the composer", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection(),
          buildConnection({
            id: "connection-2",
            provider: "linkedin",
            externalHandle: "sokosumi-co",
          }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    const accounts = within(dialog).getByRole("group", { name: "Post to" });
    // Before the text: the reader picks where it goes first.
    expect(
      accounts.compareDocumentPosition(within(dialog).getByLabelText("Text")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      within(accounts).getByRole("button", { name: "X @sokosumi" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      within(accounts).getByRole("button", { name: "X @sokosumi" }),
    ).toHaveClass("h-11", "md:h-8");
    expect(
      within(accounts).getByRole("button", {
        name: "LinkedIn @sokosumi-co",
      }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(
      within(dialog).queryByRole("button", { name: "Reconnect" }),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).queryByTestId("social-post-no-accounts"),
    ).not.toBeInTheDocument();
  });

  it("puts the editor above the preview on a phone", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByTestId("social-post-composer-editor"),
    ).toHaveClass("order-1");
    expect(within(dialog).getByRole("complementary")).toHaveClass("order-2");
    expect(within(dialog).getByTestId("social-post-composer-when")).toHaveClass(
      "order-3",
    );
  });

  it("remembers the accounts a New post used last time", async () => {
    const user = userEvent.setup();
    const connections = [
      buildConnection(),
      buildConnection({
        id: "connection-2",
        provider: "x",
        externalHandle: "sokosumi-co",
      }),
    ];
    const { rerender } = render(
      <ProjectSocialPosts
        connections={connections}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const first = screen.getByRole("dialog");
    await user.click(
      within(first).getByRole("button", { name: "X @sokosumi-co" }),
    );
    await user.type(within(first).getByLabelText("Text"), "Hello both");
    await user.click(within(first).getByRole("button", { name: "Save draft" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    rerender(
      <ProjectSocialPosts
        connections={connections}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );
    await user.click(screen.getByRole("button", { name: "New post" }));
    const again = screen.getByRole("dialog");
    const accounts = within(again).getByRole("group", { name: "Post to" });
    expect(
      within(accounts).getByRole("button", { name: "X @sokosumi" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      within(accounts).getByRole("button", {
        name: "X @sokosumi-co",
      }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("drops a remembered account that is no longer connected", async () => {
    const user = userEvent.setup();
    writeRememberedComposerAccounts("org_1", PROJECT_ID, [
      "connection-1",
      "connection-2",
    ]);
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection(),
          buildConnection({
            id: "connection-2",
            provider: "linkedin",
            externalHandle: "sokosumi-co",
            status: "disconnected",
          }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const accounts = within(screen.getByRole("dialog")).getByRole("group", {
      name: "Post to",
    });
    expect(
      within(accounts).getByRole("button", { name: "X @sokosumi" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      within(accounts).queryByRole("button", {
        name: "LinkedIn @sokosumi-co",
      }),
    ).not.toBeInTheDocument();
    expect(
      within(screen.getByRole("dialog")).getByText(
        "sokosumi-co needs reconnecting",
      ),
    ).toBeVisible();
  });

  it("falls back to the first account when nothing remembered still connects", async () => {
    const user = userEvent.setup();
    writeRememberedComposerAccounts("org_1", PROJECT_ID, ["gone"]);
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection(),
          buildConnection({
            id: "connection-2",
            provider: "linkedin",
            externalHandle: "sokosumi-co",
          }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const accounts = within(screen.getByRole("dialog")).getByRole("group", {
      name: "Post to",
    });
    expect(
      within(accounts).getByRole("button", { name: "X @sokosumi" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      within(accounts).getByRole("button", {
        name: "LinkedIn @sokosumi-co",
      }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps an edited post on its own account even when another set is remembered", async () => {
    const user = userEvent.setup();
    writeRememberedComposerAccounts("org_1", PROJECT_ID, [
      "connection-1",
      "connection-2",
    ]);
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection(),
          buildConnection({
            id: "connection-2",
            provider: "x",
            externalHandle: "sokosumi-co",
          }),
        ]}
        posts={[
          buildPost({
            socialConnection: {
              personalProfile: false,
              id: "connection-2",
              externalHandle: "sokosumi-co",
              displayName: null,
              avatarUrl: null,
              subscriptionType: null,
              status: "active",
            },
          }),
        ]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Drafts");
    await openRowMenu(user, "post-draft");
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    const accounts = within(screen.getByRole("dialog")).getByRole("group", {
      name: "Account",
    });
    expect(
      within(accounts).getByRole("button", {
        name: "X @sokosumi-co",
      }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      within(accounts).getByRole("button", { name: "X @sokosumi" }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("names the missing account next to the chips when none are selected", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Text"), "Hello");
    await user.click(
      within(dialog).getByRole("button", { name: "X @sokosumi" }),
    );

    const accounts = within(dialog).getByRole("group", { name: "Post to" });
    expect(accounts).toHaveAttribute("aria-invalid", "true");
    expect(
      within(accounts).getByTestId("social-post-pick-account"),
    ).toHaveTextContent("Pick an account to post to.");
    expect(
      within(dialog).getByRole("button", { name: "Post now" }),
    ).toBeDisabled();
  });

  it("labels composer chips with the account name when it has one", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection({ displayName: "Sokosumi HQ" }),
          buildConnection({
            id: "connection-2",
            provider: "linkedin",
            externalHandle: "sokosumi-co",
            displayName: null,
          }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const accounts = within(screen.getByRole("dialog")).getByRole("group", {
      name: "Post to",
    });
    expect(
      within(accounts).getByRole("button", { name: "X Sokosumi HQ" }),
    ).toBeVisible();
    expect(
      within(accounts).getByRole("button", { name: "LinkedIn @sokosumi-co" }),
    ).toBeVisible();
    expect(
      within(accounts).queryByRole("button", { name: "X @sokosumi" }),
    ).not.toBeInTheDocument();
  });

  it("keeps the X text limit when a disabled platform is clicked", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection(),
          buildConnection({
            id: "connection-2",
            provider: "tiktok",
            externalHandle: "sokosumi-co",
          }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "TikTok @sokosumi-co" }),
    );
    fireEvent.change(within(dialog).getByLabelText("Text"), {
      target: { value: "a".repeat(300) },
    });

    expect(
      within(dialog).getByTestId("social-post-character-count"),
    ).toHaveTextContent("300 / 280");
    expect(
      within(dialog).queryByTestId("social-post-platform-tiktok"),
    ).toBeNull();
    expect(
      within(dialog).getByRole("button", { name: "Save draft" }),
    ).toBeDisabled();
  });

  it("saves different text and the first comment for each picked account", async () => {
    const user = userEvent.setup();
    vi.mocked(createProjectSocialPost)
      .mockResolvedValueOnce({
        ok: true,
        value: buildPost({ id: "post-x", text: "Short for X" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        value: buildPost({
          id: "post-second-x",
          provider: "x",
          text: "Other for X",
        }),
      });
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection(),
          buildConnection({
            id: "connection-2",
            provider: "x",
            externalHandle: "sokosumi-co",
          }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "X @sokosumi-co" }),
    );
    fireEvent.change(within(dialog).getByLabelText("Text"), {
      target: { value: "Short for X" },
    });
    await user.click(
      within(dialog).getByRole("button", {
        name: "Preview as X @sokosumi-co",
      }),
    );
    fireEvent.change(within(dialog).getByLabelText("Text"), {
      target: { value: "Other for X" },
    });
    fireEvent.change(within(dialog).getByLabelText("First comment"), {
      target: { value: " #launch " },
    });
    expect(within(dialog).getByTestId("social-post-preview")).toHaveTextContent(
      "Other for X",
    );
    expect(
      within(dialog).getAllByTestId("social-post-platform-x")[0],
    ).toHaveTextContent("X post · 11 / 280");
    expect(
      within(dialog).getAllByTestId("social-post-platform-x")[1],
    ).toHaveTextContent("X post · 11 / 280");

    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );
    await waitFor(() => {
      expect(createProjectSocialPost).toHaveBeenCalledTimes(2);
    });
    expect(createProjectSocialPost).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        projectId: PROJECT_ID,
        text: "Short for X",
        firstComment: "#launch",
        socialConnectionId: "connection-1",
      }),
    );
    expect(createProjectSocialPost).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        projectId: PROJECT_ID,
        text: "Other for X",
        firstComment: "#launch",
        socialConnectionId: "connection-2",
      }),
    );
  });

  it("requires every selected X account copy to fit 280 characters", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection(),
          buildConnection({
            id: "connection-2",
            provider: "x",
            externalHandle: "sokosumi-co",
          }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "X @sokosumi-co" }),
    );
    fireEvent.change(within(dialog).getByLabelText("Text"), {
      target: { value: "a".repeat(300) },
    });
    expect(
      within(dialog).getByRole("button", { name: "Save draft" }),
    ).toBeDisabled();

    fireEvent.change(within(dialog).getByLabelText("Text"), {
      target: { value: "a".repeat(280) },
    });
    expect(screen.getByTestId("social-post-character-count")).toHaveTextContent(
      "280 / 280",
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: "Preview as X @sokosumi-co",
      }),
    );
    fireEvent.change(within(dialog).getByLabelText("Text"), {
      target: { value: "b".repeat(280) },
    });
    expect(screen.getByTestId("social-post-character-count")).toHaveTextContent(
      "280 / 280",
    );
    expect(
      within(dialog).getAllByTestId("social-post-platform-x")[0],
    ).toHaveTextContent("X post · 280 / 280");
    expect(
      within(dialog).getAllByTestId("social-post-platform-x")[1],
    ).toHaveTextContent("X post · 280 / 280");
    expect(
      within(dialog).queryByTestId("social-post-too-long"),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Save draft" }),
    ).toBeEnabled();
  });

  it("ignores disabled platforms when every account is deselected", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection(),
          buildConnection({
            id: "connection-2",
            provider: "tiktok",
            externalHandle: "sokosumi-co",
          }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "X @sokosumi" }),
    );
    fireEvent.change(within(dialog).getByLabelText("Text"), {
      target: { value: "a".repeat(300) },
    });

    expect(
      within(dialog).getByTestId("social-post-character-count"),
    ).toHaveTextContent("300 / 280");
    expect(
      within(dialog).queryByTestId("social-post-platform-tiktok"),
    ).toBeNull();
  });

  it("posts to X in one go: open, type, Post now", async () => {
    const user = userEvent.setup();
    vi.mocked(createProjectSocialPost).mockResolvedValue({
      ok: true,
      value: buildPost({ id: "post-now", text: "Shipping today", revision: 0 }),
    });
    vi.mocked(publishProjectSocialPost).mockResolvedValue({
      ok: true,
      value: { ...PUBLISHED_POST, id: "post-now", text: "Shipping today" },
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    // The account is picked already, so typing starts in the text.
    await waitFor(() =>
      expect(within(dialog).getByLabelText("Text")).toHaveFocus(),
    );
    await user.keyboard("Shipping today");
    const postNow = within(dialog).getByRole("button", { name: "Post now" });
    await user.click(postNow);

    await waitFor(() => {
      expect(publishProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        postId: "post-now",
        revision: 0,
      });
    });
    expect(createProjectSocialPost).toHaveBeenCalledWith(
      expect.objectContaining({
        socialConnectionId: "connection-1",
        text: "Shipping today",
      }),
    );
    expect(createProjectSocialPost).not.toHaveBeenCalledWith(
      expect.objectContaining({ scheduledAt: expect.anything() }),
    );
    expect(toastSuccessMock).toHaveBeenCalledWith("Post published.");
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("keeps a post that fails to publish now, with the reason", async () => {
    const user = userEvent.setup();
    vi.mocked(createProjectSocialPost).mockResolvedValue({
      ok: true,
      value: buildPost({ id: "post-now", text: "Hi", revision: 0 }),
    });
    vi.mocked(publishProjectSocialPost).mockResolvedValue({
      ok: true,
      value: {
        ...FAILED_POST,
        id: "post-now",
        lastError: "X rejected the post",
      },
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Text"), "Hi");
    await user.click(within(dialog).getByRole("button", { name: "Post now" }));

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledWith(
        "Publishing failed: The platform rejected this post.",
      );
    });
    expect(toastErrorMock).not.toHaveBeenCalledWith(
      "Publishing failed: X rejected the post",
    );
    expect(getTab("Needs attention")).toHaveAttribute("aria-selected", "true");
  });

  it("schedules the remaining short replies when a published X thread root exceeds the current tier limit", async () => {
    freezeClock();
    const user = userEvent.setup();
    const connection = buildConnection({ subscriptionType: "None" });
    const post = buildThread({
      status: "FAILED",
      text: "x".repeat(500),
      publishedExternalId: "thread-root",
      publishedThreadPartCount: 1,
      partiallyPublished: true,
      failedThreadPartPosition: 2,
      socialConnection: connection,
      canEdit: false,
      canSchedule: true,
    });
    render(
      <ProjectSocialPosts
        connections={[connection]}
        posts={[post]}
        projectId={PROJECT_ID}
      />,
    );
    await openTab(user, "Needs attention");
    await openRowMenu(user, post.id);
    await user.click(screen.getByRole("menuitem", { name: "Reschedule" }));
    const dialog = screen.getByRole("dialog");
    await pickInAnHour(user, dialog);
    const schedule = within(dialog).getByRole("button", {
      name: /^Schedule for /,
    });
    expect(schedule).toBeEnabled();
    await user.click(schedule);
    await waitFor(() =>
      expect(scheduleProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        postId: post.id,
        scheduledAt: IN_AN_HOUR.toISOString(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        socialConnectionId: connection.id,
        revision: post.revision,
      }),
    );
    expect(updateProjectSocialPost).not.toHaveBeenCalled();
  });

  it("blocks scheduling an existing Instagram draft without media with a clear requirement", async () => {
    freezeClock();
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection({ provider: "instagram" })]}
        posts={[
          buildPost({
            provider: "instagram",
            text: "Caption draft",
            media: [],
          }),
        ]}
        projectId={PROJECT_ID}
      />,
    );
    await openRowMenu(user, "post-draft");
    await user.click(screen.getByRole("menuitem", { name: "Schedule" }));
    const dialog = screen.getByRole("dialog");
    await pickInAnHour(user, dialog);
    const schedule = within(dialog).getByRole("button", {
      name: /^Schedule for /,
    });
    expect(schedule).toBeDisabled();
    expect(schedule).toHaveAccessibleDescription(
      "Instagram requires at least one image or video.",
    );
    await user.click(schedule);
    expect(scheduleProjectSocialPost).not.toHaveBeenCalled();
    expect(createProjectSocialPost).not.toHaveBeenCalled();
  });

  it("keeps a picked time on a draft saved with no account, without scheduling it", async () => {
    freezeClock();
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts connections={[]} posts={[]} projectId={PROJECT_ID} />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Text"), "Fresh");
    await pickInAnHour(user, dialog);
    expect(
      within(dialog).getByTestId("social-post-kept-on-draft"),
    ).toHaveTextContent(
      "Save draft keeps this time. Connect an account to schedule it.",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );

    await waitFor(() => {
      expect(updateProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        postId: "post-new",
        scheduledAt: IN_AN_HOUR.toISOString(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        revision: 0,
      });
    });
    // Created as a draft first: a time on create would schedule it.
    expect(createProjectSocialPost).toHaveBeenCalledWith(
      expect.not.objectContaining({ scheduledAt: expect.anything() }),
    );
    expect(scheduleProjectSocialPost).not.toHaveBeenCalled();
    expect(publishProjectSocialPost).not.toHaveBeenCalled();
  });

  it.each([
    [
      "fails",
      () =>
        vi.mocked(updateProjectSocialPost).mockResolvedValueOnce({
          ok: false,
          error: { code: "INTERNAL_ERROR", message: "Core down" },
        }),
    ],
    [
      "rejects",
      () =>
        vi
          .mocked(updateProjectSocialPost)
          .mockRejectedValueOnce(new Error("network")),
    ],
  ])(
    "saves a timed draft once when its time %s, so Save draft never makes a copy",
    async (_outcome, failTime) => {
      freezeClock();
      failTime();
      const user = userEvent.setup();
      render(
        <ProjectSocialPosts
          connections={[]}
          posts={[]}
          projectId={PROJECT_ID}
        />,
      );

      await user.click(screen.getByRole("button", { name: "New post" }));
      const dialog = screen.getByRole("dialog");
      await user.type(within(dialog).getByLabelText("Text"), "Fresh");
      await pickInAnHour(user, dialog);
      await user.click(
        within(dialog).getByRole("button", { name: "Save draft" }),
      );

      // The draft exists: the composer closes and lists it, and says its
      // time is missing, so there is no Save draft left to press twice.
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      });
      expect(createProjectSocialPost).toHaveBeenCalledTimes(1);
      expect(updateProjectSocialPost).toHaveBeenCalledWith(
        expect.objectContaining({ postId: "post-new" }),
      );
      expect(toastErrorMock).toHaveBeenCalledWith(
        "Draft saved without its time. Edit it to pick the time again.",
      );
      expect(toastSuccessMock).toHaveBeenCalledWith("Draft saved.");
      expect(screen.getByTestId("social-post-post-new")).toBeInTheDocument();
      expect(scheduleProjectSocialPost).not.toHaveBeenCalled();
    },
  );

  it("shows a draft's kept time and restores it when scheduling", async () => {
    const user = userEvent.setup();
    const keptAt = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          buildPost({
            scheduledAt: keptAt,
            socialConnection: SCHEDULED_POST.socialConnection,
          }),
        ]}
        projectId={PROJECT_ID}
      />,
    );

    expect(
      screen.getByTestId("social-post-planned-post-draft"),
    ).toHaveTextContent(
      `Planned for ${createTestFormatter().dateTime(keptAt, "dateTime")}`,
    );
    await openRowMenu(user, "post-draft");
    await user.click(screen.getByRole("menuitem", { name: "Schedule" }));
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByRole("button", {
        name: `Schedule for ${createTestFormatter().dateTime(keptAt, "dateTime")}`,
      }),
    ).toBeEnabled();
    expect(scheduleProjectSocialPost).not.toHaveBeenCalled();
  });

  it("keeps the time on an edited draft when saving", async () => {
    const user = userEvent.setup();
    const keptAt = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    keptAt.setSeconds(0, 0);
    render(
      <ProjectSocialPosts
        connections={[]}
        posts={[buildPost({ scheduledAt: keptAt })]}
        projectId={PROJECT_ID}
      />,
    );

    await openRowMenu(user, "post-draft");
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Text"), "!");
    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );

    await waitFor(() => {
      expect(updateProjectSocialPost).toHaveBeenCalledWith(
        expect.objectContaining({
          postId: "post-draft",
          scheduledAt: keptAt.toISOString(),
        }),
      );
    });
    expect(scheduleProjectSocialPost).not.toHaveBeenCalled();
  });

  it("never saves a new draft with ⌘Enter in the schedule dialog", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[buildPost({ socialConnection: null })]}
        projectId={PROJECT_ID}
      />,
    );

    await openRowMenu(user, "post-draft");
    await user.click(screen.getByRole("menuitem", { name: "Schedule" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.keyDown(
      within(dialog).getByRole("heading", { name: "Schedule post" }),
      { key: "Enter", metaKey: true },
    );

    // No time yet, so nothing happens; it never falls back to Save draft.
    expect(createProjectSocialPost).not.toHaveBeenCalled();
    expect(scheduleProjectSocialPost).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("posts again only to the accounts a Post now missed", async () => {
    const user = userEvent.setup();
    vi.mocked(createProjectSocialPost)
      .mockResolvedValueOnce({
        ok: true,
        value: buildPost({ id: "post-x", text: "Hi", revision: 0 }),
      })
      .mockResolvedValueOnce({
        ok: false,
        error: { code: "BAD_INPUT", message: "X refused it" },
      });
    vi.mocked(publishProjectSocialPost).mockResolvedValue({
      ok: true,
      value: { ...PUBLISHED_POST, id: "post-x", text: "Hi" },
    });
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection(),
          buildConnection({
            id: "connection-2",
            provider: "x",
            externalHandle: "sokosumi-co",
          }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "X @sokosumi-co" }),
    );
    await user.type(within(dialog).getByLabelText("Text"), "Hi");
    await user.click(within(dialog).getByRole("button", { name: "Post now" }));

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledWith(
        "@sokosumi-co — X refused it",
      );
    });
    // X is live already, so it leaves the selection.
    expect(
      within(dialog).getByRole("button", { name: "X @sokosumi" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(
      within(dialog).getByRole("button", { name: "X @sokosumi-co" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("names every account when Post now fails for more than one", async () => {
    const user = userEvent.setup();
    vi.mocked(createProjectSocialPost)
      .mockResolvedValueOnce({
        ok: true,
        value: buildPost({ id: "post-x", text: "Hi", revision: 0 }),
      })
      .mockResolvedValueOnce({
        ok: true,
        value: buildPost({
          id: "post-second-x",
          provider: "x",
          text: "Hi",
          revision: 0,
        }),
      });
    vi.mocked(publishProjectSocialPost)
      .mockResolvedValueOnce({
        ok: true,
        value: {
          ...FAILED_POST,
          id: "post-x",
          lastError: "X rejected the post",
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        value: {
          ...FAILED_POST,
          id: "post-second-x",
          provider: "x",
          lastError: "X rate limited",
          lastAttempt: {
            ...FAILED_POST.lastAttempt!,
            errorKind: "rate_limited",
          },
        },
      });
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection(),
          buildConnection({
            id: "connection-2",
            provider: "x",
            externalHandle: "sokosumi-co",
          }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "X @sokosumi-co" }),
    );
    await user.type(within(dialog).getByLabelText("Text"), "Hi");
    await user.click(within(dialog).getByRole("button", { name: "Post now" }));

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledWith(
        "Publishing failed: @sokosumi — The platform rejected this post.; @sokosumi-co — Rate limited. Try again later.",
      );
    });
  });

  it("posts now with ⌘Enter, and schedules with it once a time is picked", async () => {
    freezeClock();
    const user = userEvent.setup();
    vi.mocked(createProjectSocialPost).mockResolvedValue({
      ok: true,
      value: SCHEDULED_POST,
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Text"), "Later");
    await pickInAnHour(user, dialog);
    fireEvent.keyDown(within(dialog).getByLabelText("Text"), {
      key: "Enter",
      metaKey: true,
    });

    await waitFor(() => {
      expect(createProjectSocialPost).toHaveBeenCalledWith(
        expect.objectContaining({ scheduledAt: IN_AN_HOUR.toISOString() }),
      );
    });
    expect(publishProjectSocialPost).not.toHaveBeenCalled();
  });

  it("offers best-time chips from this account's Performance hours", async () => {
    freezeClock();
    const user = userEvent.setup();
    const suggested = new Date(2026, 8, 20, 14, 0);
    getSuggestedTimesMock.mockResolvedValue({ data: { hours: [14, 18] } });
    vi.mocked(createProjectSocialPost).mockResolvedValue({
      ok: true,
      value: SCHEDULED_POST,
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    const chips = await waitFor(() => {
      const found = within(dialog).getAllByRole("button", {
        name: /^Best /,
      });
      expect(found).toHaveLength(2);
      return found;
    });
    await user.type(within(dialog).getByLabelText("Text"), "Peak hour");
    await user.click(chips[0]);
    await user.click(
      within(dialog).getByRole("button", { name: /^Schedule for / }),
    );

    await waitFor(() => {
      expect(createProjectSocialPost).toHaveBeenCalledWith(
        expect.objectContaining({ scheduledAt: suggested.toISOString() }),
      );
    });
    expect(getSuggestedTimesMock).toHaveBeenCalledWith(
      PROJECT_ID,
      "connection-1",
      expect.objectContaining({ timezone: expect.any(String) }),
    );
  });

  it("retries only the accounts that failed after a partial save", async () => {
    const user = userEvent.setup();
    vi.mocked(createProjectSocialPost)
      .mockResolvedValueOnce({
        ok: true,
        value: buildPost({ id: "post-x", text: "Hello" }),
      })
      .mockResolvedValueOnce({
        ok: false,
        error: { code: "BAD_INPUT", message: "X refused it" },
      })
      .mockResolvedValueOnce({
        ok: true,
        value: buildPost({
          id: "post-second-x",
          provider: "x",
          text: "Hello",
        }),
      });
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection(),
          buildConnection({
            id: "connection-2",
            provider: "x",
            externalHandle: "sokosumi-co",
          }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "X @sokosumi-co" }),
    );
    await user.type(within(dialog).getByLabelText("Text"), "Hello");
    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledWith("X refused it");
    });
    // X is saved already, so it leaves the selection; X stays.
    expect(
      within(dialog).getByRole("button", { name: "X @sokosumi" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(
      within(dialog).getByRole("button", { name: "X @sokosumi-co" }),
    ).toHaveAttribute("aria-pressed", "true");

    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );
    await waitFor(() => {
      expect(createProjectSocialPost).toHaveBeenCalledTimes(3);
    });
    expect(createProjectSocialPost).toHaveBeenLastCalledWith(
      expect.objectContaining({ socialConnectionId: "connection-2" }),
    );
  });

  it("saves one draft per account picked", async () => {
    const user = userEvent.setup();
    vi.mocked(createProjectSocialPost)
      .mockResolvedValueOnce({
        ok: true,
        value: buildPost({ id: "post-x", text: "Hello" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        value: buildPost({
          id: "post-second-x",
          provider: "x",
          text: "Hello",
        }),
      });
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection(),
          buildConnection({
            id: "connection-2",
            provider: "x",
            externalHandle: "sokosumi-co",
          }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "X @sokosumi-co" }),
    );
    await user.type(within(dialog).getByLabelText("Text"), "Hello");
    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );

    await waitFor(() => {
      expect(createProjectSocialPost).toHaveBeenCalledTimes(2);
    });
    expect(createProjectSocialPost).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ socialConnectionId: "connection-1" }),
    );
    expect(createProjectSocialPost).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ socialConnectionId: "connection-2" }),
    );
    expect(screen.getByTestId("social-post-post-x")).toBeVisible();
    expect(screen.getByTestId("social-post-post-second-x")).toBeVisible();
  });

  it("keeps Schedule disabled without an account or a future time", async () => {
    freezeClock();
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts connections={[]} posts={[]} projectId={PROJECT_ID} />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Text"), "Hello world");

    // With nowhere to post, saving a draft is the main action.
    expect(
      within(dialog).getByRole("button", { name: "Save draft" }),
    ).toBeEnabled();
    expect(
      within(dialog).queryByRole("button", { name: "Post now" }),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: "Now" }),
    ).not.toBeInTheDocument();

    await pickInAnHour(user, dialog);
    expect(
      within(dialog).getByRole("button", { name: /^Schedule for / }),
    ).toBeDisabled();
  });

  it("offers to connect an account when the project has none", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        accounts={<p>Accounts panel</p>}
        connections={[]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const empty = within(screen.getByRole("dialog")).getByTestId(
      "social-post-no-accounts",
    );
    expect(within(empty).getByText("No account connected yet")).toBeVisible();
    expect(
      within(empty).getByText(
        "Connect one to post or schedule. You can still save a draft.",
      ),
    ).toBeVisible();
    expect(
      within(screen.getByRole("dialog")).queryByRole("button", {
        name: "Reconnect",
      }),
    ).not.toBeInTheDocument();
    expect(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Connect account",
      }),
    ).toHaveClass("h-11", "md:h-8");
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Connect account",
      }),
    );

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(getTab("Accounts")).toHaveAttribute("aria-selected", "true");
  });

  it("names the scheduled time on the main button", async () => {
    freezeClock();
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Text"), "Hello");
    await pickInAnHour(user, dialog);
    expect(
      within(dialog).queryByRole("button", { name: "Post now" }),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: /^Schedule for / }),
    ).toBeEnabled();

    await user.click(within(dialog).getByRole("button", { name: "Now" }));
    expect(
      within(dialog).getByRole("button", { name: "Post now" }),
    ).toBeEnabled();
  });

  it("saves a draft through the create action and lists it", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Text"), "Fresh");
    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );

    await waitFor(() => {
      expect(createProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        text: "Fresh",
        media: [],
        socialConnectionId: "connection-1",
      });
    });
    expect(toastSuccessMock).toHaveBeenCalledWith("Draft saved.");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    // The list follows the new draft to its tab.
    expect(getTab("Drafts")).toHaveAttribute("aria-selected", "true");
    expect(
      within(screen.getByTestId("social-post-post-new")).getByText("Fresh"),
    ).toBeVisible();
  });

  it("saves a first comment with the draft", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Text"), "Fresh");
    await user.type(
      within(dialog).getByTestId("social-post-first-comment"),
      "#launch",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );

    await waitFor(() => {
      expect(createProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        text: "Fresh",
        firstComment: "#launch",
        media: [],
        socialConnectionId: "connection-1",
      });
    });
  });

  it("caps the first comment for multiple X accounts", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection(),
          buildConnection({
            id: "connection-2",
            provider: "x",
            externalHandle: "sokosumi-co",
          }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "X @sokosumi-co" }),
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: "Preview as X @sokosumi-co",
      }),
    );
    fireEvent.change(within(dialog).getByTestId("social-post-first-comment"), {
      target: { value: "x".repeat(281) },
    });

    expect(
      within(dialog).getByTestId("social-post-first-comment-count"),
    ).toHaveTextContent("281 / 280");
    expect(
      within(dialog).getByRole("button", { name: "Save draft" }),
    ).toBeDisabled();
  });

  it.each([
    ["public-account", "PUBLIC_TO_EVERYONE"],
    ["private-account", "SELF_ONLY"],
  ])(
    "requires the creator’s chosen %s audience, consent and a valid duration",
    async (id, level) => {
      const user = userEvent.setup();
      const connection = buildConnection({ id, provider: "tiktok" });
      render(
        <SocialProviderAvailabilityProvider enabledProviders={["tiktok"]}>
          <ProjectSocialPosts
            connections={[connection]}
            posts={[]}
            projectId={PROJECT_ID}
          />
        </SocialProviderAvailabilityProvider>,
      );
      await user.click(screen.getByRole("button", { name: "New post" }));
      const dialog = within(screen.getByRole("dialog"));
      await dialog.findByText("Posting to Sandbox creator");
      const audience = dialog.getByLabelText("Who can see this video?");
      expect(audience).toHaveValue("");
      expect(dialog.getByLabelText("Allow comments")).toBeDisabled();
      expect(
        dialog.getByLabelText("Allow Duet with this video"),
      ).not.toBeChecked();
      await user.click(dialog.getByRole("button", { name: "Add from Drive" }));
      await user.click(screen.getByRole("button", { name: "pick clip.mp4" }));
      const submit = dialog.getByRole("button", { name: "Post now" });
      expect(submit).toBeDisabled();
      await user.selectOptions(audience, level);
      const music = dialog.getByRole("checkbox", {
        name: /I reviewed this video/,
      });
      expect(music).not.toBeChecked();
      await user.click(music);
      const video = dialog
        .getByRole("group", { name: "TikTok" })
        .querySelector("video")!;
      Object.defineProperty(video, "duration", {
        value: 11,
        configurable: true,
      });
      fireEvent.loadedMetadata(video);
      expect(submit).toBeDisabled();
      Object.defineProperty(video, "duration", { value: 5 });
      fireEvent.loadedMetadata(video);
      expect(submit).toBeEnabled();
      await user.click(submit);
      await waitFor(() =>
        expect(publishProjectSocialPost).toHaveBeenCalledWith(
          expect.objectContaining({
            tikTokSettings: {
              acceptedMusicUsage: true,
              privacyLevel: level,
              previewConsent: true,
              allowComment: false,
              allowDuet: false,
              allowStitch: false,
              promotesOwnBrand: false,
            },
          }),
        ),
      );
    },
  );

  it("never selects a disabled TikTok account for a new draft", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection({ provider: "tiktok", externalHandle: "future" }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );
    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    const account = within(dialog).getByRole("button", {
      name: "TikTok @future",
    });
    expect(account).toBeDisabled();
    expect(account).toHaveAttribute("aria-pressed", "false");
    expect(
      within(dialog).getByTestId("social-post-first-comment"),
    ).toBeVisible();
  });

  it("hides queueing when the posting queue is not open to the user", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );
    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).queryByRole("button", { name: "Add to queue" }),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).queryByRole("link", {
        name: "Add queue times in accounts.",
      }),
    ).not.toBeInTheDocument();
  });

  it("disables queueing without slots and links to accounts", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
        queueSlots={[]}
      />,
    );
    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Text"), "Queued");
    expect(
      within(dialog).getByRole("button", { name: "Add to queue" }),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole("link", {
        name: "Add queue times in accounts.",
      }),
    ).toHaveAttribute("href", `/social?projectId=${PROJECT_ID}&tab=accounts`);
    expect(queueProjectSocialPost).not.toHaveBeenCalled();
  });

  it.each([
    { name: "short X", subscriptionType: null, text: "Queued" },
    {
      name: "long Premium X",
      subscriptionType: "Premium",
      text: "x".repeat(5000),
    },
  ])(
    "adds a new $name post to the next queue slot",
    async ({ subscriptionType, text }) => {
      const user = userEvent.setup();
      vi.mocked(createProjectSocialPost).mockResolvedValue({
        ok: true,
        value: buildPost({
          id: "post-queued",
          text,
          status: "DRAFT",
          revision: 1,
        }),
      });
      vi.mocked(queueProjectSocialPost).mockResolvedValue({
        ok: true,
        value: buildPost({
          id: "post-queued",
          status: "SCHEDULED",
          revision: 2,
        }),
      });
      render(
        <ProjectSocialPosts
          connections={[buildConnection({ subscriptionType })]}
          posts={[]}
          projectId={PROJECT_ID}
          queueSlots={[
            {
              id: "slot-1",
              name: "Tuesday morning",
              weekday: 2,
              minutesFromMidnight: 660,
              timezone: "UTC",
            },
          ]}
        />,
      );

      await user.click(screen.getByRole("button", { name: "New post" }));
      const dialog = screen.getByRole("dialog");
      fireEvent.change(within(dialog).getByLabelText("Text"), {
        target: { value: text },
      });
      await user.click(
        within(dialog).getByRole("button", { name: "Add to queue" }),
      );

      await waitFor(() => {
        expect(createProjectSocialPost).toHaveBeenCalledWith({
          projectId: PROJECT_ID,
          text,
          media: [],
          socialConnectionId: "connection-1",
        });
      });
      expect(queueProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        postId: "post-queued",
        revision: 1,
        socialConnectionId: "connection-1",
      });
      expect(toastSuccessMock).toHaveBeenCalledWith("Added to the queue.");
    },
  );

  it.each([false, true])(
    "offers Retry in a shared preview only off a CMO Project (readOnly %s)",
    (readOnly) => {
      render(
        <ProjectSocialPosts
          connections={[buildConnection()]}
          posts={[FAILED_POST]}
          projectId={PROJECT_ID}
          readOnly={readOnly}
          selectedPostId={FAILED_POST.id}
          previewOnly
        />,
      );
      const dialog = screen.getByRole("dialog");
      expect(
        within(dialog).queryByRole("button", { name: "Retry" }) !== null,
      ).toBe(!readOnly);
      expect(
        within(dialog).queryByRole("button", { name: /^Post actions/ }) !==
          null,
      ).toBe(!readOnly);
    },
  );

  it("returns focus to the calendar trigger after closing a preview", async () => {
    const user = userEvent.setup();
    render(
      <>
        <button type="button" data-testid="preview-trigger">
          Calendar post
        </button>
        <ProjectSocialPosts
          connections={[buildConnection()]}
          posts={[SCHEDULED_POST]}
          projectId={PROJECT_ID}
          selectedPostId="post-scheduled"
          previewOnly
          returnFocus={() => screen.getByTestId("preview-trigger").focus()}
        />
      </>,
    );
    expect(screen.getByRole("dialog")).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.getByTestId("preview-trigger")).toHaveFocus(),
    );
  });

  it("retries fetching missing account photos when opening New post", async () => {
    const user = userEvent.setup();
    getSocialConnectionsMock.mockResolvedValue({
      data: [buildConnection({ avatarUrl: "https://example.com/photo.png" })],
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );
    expect(getSocialConnectionsMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "New post" }));
    await waitFor(() =>
      expect(getSocialConnectionsMock).toHaveBeenCalledWith(PROJECT_ID),
    );
    expect(
      within(screen.getByRole("dialog")).getByTestId("social-post-accounts"),
    ).toBeVisible();
  });

  it("keeps the network logo on a composer chip without a photo", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const chip = within(screen.getByRole("dialog")).getByRole("button", {
      name: "X @sokosumi",
    });
    expect(within(chip).getByTestId("social-post-account-logo")).toBeVisible();
    expect(
      within(chip).queryByTestId("social-post-account-photo"),
    ).not.toBeInTheDocument();
    expect(
      within(chip).queryByTestId("social-post-account-logo-badge"),
    ).not.toBeInTheDocument();
  });

  it("shows the account photo with a network logo badge", async () => {
    const restore = stubLoadedImage();
    const photo =
      "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='8' height='8'><rect width='8' height='8' fill='%23111'/></svg>";
    try {
      const user = userEvent.setup();
      render(
        <ProjectSocialPosts
          connections={[buildConnection({ avatarUrl: photo })]}
          posts={[]}
          projectId={PROJECT_ID}
        />,
      );

      await user.click(screen.getByRole("button", { name: "New post" }));
      const chip = within(screen.getByRole("dialog")).getByRole("button", {
        name: "X @sokosumi",
      });
      await waitFor(() => {
        expect(
          within(chip).getByTestId("social-post-account-photo"),
        ).toHaveAttribute("src", photo);
      });
      expect(
        within(chip).getByTestId("social-post-account-logo"),
      ).toBeVisible();
      expect(
        within(chip).getByTestId("social-post-account-logo-badge"),
      ).toBeVisible();
    } finally {
      restore();
    }
  });

  it("falls back to the network logo when the account photo fails", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection({ avatarUrl: "https://example.invalid/missing.png" }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const chip = within(screen.getByRole("dialog")).getByRole("button", {
      name: "X @sokosumi",
    });
    await waitFor(() => {
      expect(
        within(chip).queryByTestId("social-post-account-photo"),
      ).not.toBeInTheDocument();
    });
    expect(within(chip).getByTestId("social-post-account-logo")).toBeVisible();
    expect(
      within(chip).queryByTestId("social-post-account-logo-badge"),
    ).not.toBeInTheDocument();
  });

  it("renders media thumbnails in a linked post preview", () => {
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[{ ...SCHEDULED_POST, id: "post-media", media: [IMAGE_REF] }]}
        projectId={PROJECT_ID}
        selectedPostId="post-media"
      />,
    );

    expect(
      within(screen.getByRole("dialog")).getByAltText("launch.png"),
    ).toBeVisible();
  });

  it("marks a GIF thumb on the queue row", () => {
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          buildPost({ id: "post-gif", status: "FAILED", media: [GIF_REF] }),
        ]}
        projectId={PROJECT_ID}
      />,
      "?tab=attention",
    );

    const row = screen.getByTestId("social-post-post-gif");
    expect(within(row).getByTestId("social-post-media-gif")).toHaveTextContent(
      "GIF",
    );
  });

  it("does not mark a still image as a GIF", () => {
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          buildPost({ id: "post-img", status: "FAILED", media: [IMAGE_REF] }),
        ]}
        projectId={PROJECT_ID}
      />,
      "?tab=attention",
    );

    expect(
      within(screen.getByTestId("social-post-post-img")).queryByTestId(
        "social-post-media-gif",
      ),
    ).not.toBeInTheDocument();
  });

  it("attaches a Drive file and sends it with the draft", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByRole("button", { name: "Add from Drive" }),
    ).toHaveClass("h-11", "md:h-8");
    expect(within(dialog).getByRole("button", { name: "Upload" })).toHaveClass(
      "h-11",
      "md:h-8",
    );
    await user.type(within(dialog).getByLabelText("Text"), "With media");
    await user.click(
      within(dialog).getByRole("button", { name: "Add from Drive" }),
    );
    await user.click(screen.getByRole("button", { name: "pick launch.png" }));
    expect(within(dialog).getByTestId("social-post-media")).toBeVisible();

    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );

    await waitFor(() => {
      expect(createProjectSocialPost).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: PROJECT_ID,
          text: "With media",
          media: [
            expect.objectContaining({
              pathname: "drive/users/user_1/launch.png",
              mimeType: "image/png",
              kind: "image",
            }),
          ],
        }),
      );
    });
  });

  it("allows saving a post that has media and no text", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    const saveDraft = within(dialog).getByRole("button", {
      name: "Save draft",
    });
    expect(saveDraft).toBeDisabled();

    await user.click(
      within(dialog).getByRole("button", { name: "Add from Drive" }),
    );
    await user.click(screen.getByRole("button", { name: "pick launch.png" }));
    expect(saveDraft).toBeEnabled();

    await user.click(saveDraft);
    await waitFor(() => {
      expect(createProjectSocialPost).toHaveBeenCalledWith(
        expect.objectContaining({ text: "" }),
      );
    });
  });

  it("rejects mixing media kinds with a clear message", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Add from Drive" }),
    );
    await user.click(screen.getByRole("button", { name: "pick launch.png" }));
    await user.click(
      within(dialog).getByRole("button", { name: "Add from Drive" }),
    );
    await user.click(screen.getByRole("button", { name: "pick clip.mp4" }));

    expect(toastErrorMock).toHaveBeenCalledWith(
      "Use images, one GIF, or one video — not a mix.",
    );
    expect(within(dialog).queryByText("clip.mp4")).not.toBeInTheDocument();
    expect(
      within(dialog).getByTestId("social-post-media").querySelectorAll("img"),
    ).toHaveLength(1);
  });

  it("uploads a file into the Drive and attaches it", async () => {
    const user = userEvent.setup();
    uploadDriveFileMock.mockResolvedValue({
      pathname: "drive/users/user_1/new-shot.png",
      fileUrl:
        "https://store.public.blob.vercel-storage.com/drive/users/user_1/new-shot.png",
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    const input = dialog.querySelector('input[type="file"]');
    expect(input).not.toBeNull();
    const file = new File(["x"], "new-shot.png", { type: "image/png" });
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);

    await act(async () => {
      fireEvent.change(input as HTMLInputElement, {
        target: { files: dataTransfer.files },
      });
    });

    await waitFor(() => {
      expect(uploadDriveFileMock).toHaveBeenCalledWith(file, {
        scope: "org",
        organizationId: "org_1",
      });
    });
    expect(within(dialog).getByTestId("social-post-media")).toBeVisible();
  });

  it("uploads every chosen file in one pick", async () => {
    uploadDriveFileMock
      .mockResolvedValueOnce({
        pathname: "drive/users/user_1/one.png",
        fileUrl:
          "https://store.public.blob.vercel-storage.com/drive/users/user_1/one.png",
      })
      .mockResolvedValueOnce({
        pathname: "drive/users/user_1/two.png",
        fileUrl:
          "https://store.public.blob.vercel-storage.com/drive/users/user_1/two.png",
      });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    const input = dialog.querySelector('input[type="file"]');
    expect(input).not.toBeNull();
    const one = new File(["a"], "one.png", { type: "image/png" });
    const two = new File(["b"], "two.png", { type: "image/png" });
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(one);
    dataTransfer.items.add(two);

    await act(async () => {
      fireEvent.change(input as HTMLInputElement, {
        target: { files: dataTransfer.files },
      });
    });

    await waitFor(() => {
      expect(uploadDriveFileMock).toHaveBeenCalledTimes(2);
    });
    expect(
      within(dialog).getByTestId("social-post-media").querySelectorAll("img"),
    ).toHaveLength(2);
  });

  it.each(["publish", "schedule"] as const)(
    "attaches twenty X images, rejects the twenty-first, and sends all twenty to %s",
    async (action) => {
      freezeClock();
      for (let index = 0; index < 20; index++) {
        uploadDriveFileMock.mockResolvedValueOnce({
          pathname: `drive/users/user_1/photo-${index}.png`,
          fileUrl: `https://store.public.blob.vercel-storage.com/drive/users/user_1/photo-${index}.png`,
        });
      }
      const user = userEvent.setup();
      render(
        <ProjectSocialPosts
          connections={[buildConnection()]}
          posts={[]}
          projectId={PROJECT_ID}
        />,
      );

      await user.click(screen.getByRole("button", { name: "New post" }));
      const dialog = screen.getByRole("dialog");
      const input = dialog.querySelector('input[type="file"]');
      expect(input).not.toBeNull();
      const dataTransfer = new DataTransfer();
      for (let index = 0; index < 21; index++) {
        dataTransfer.items.add(
          new File(["photo"], `photo-${index}.png`, { type: "image/png" }),
        );
      }
      await act(async () => {
        fireEvent.change(input as HTMLInputElement, {
          target: { files: dataTransfer.files },
        });
      });

      await waitFor(() => {
        expect(uploadDriveFileMock).toHaveBeenCalledTimes(20);
        expect(toastErrorMock).toHaveBeenCalledWith(
          "X allows at most 20 images per post.",
        );
      });
      expect(
        within(dialog).getByTestId("social-post-media").querySelectorAll("img"),
      ).toHaveLength(20);
      const carousel = within(dialog).getByTestId(
        "social-post-preview-media-carousel",
      );
      const carouselItems = within(carousel).getAllByTestId(
        "social-post-preview-carousel-item",
      );
      expect(carouselItems).toHaveLength(20);
      for (const [index, item] of carouselItems.entries()) {
        expect(within(item).getByRole("img")).toHaveAttribute(
          "alt",
          `photo-${index}.png`,
        );
      }
      expect(
        within(dialog).queryByTestId("social-post-preview-media-grid"),
      ).not.toBeInTheDocument();
      expect(
        within(dialog).queryByTestId("social-post-preview-media-overflow"),
      ).not.toBeInTheDocument();

      if (action === "schedule") await pickInAnHour(user, dialog);
      await user.click(
        within(dialog).getByRole("button", {
          name: action === "schedule" ? /^Schedule/ : "Post now",
        }),
      );

      await waitFor(() => {
        expect(createProjectSocialPost).toHaveBeenCalledWith(
          expect.objectContaining({
            media: Array.from({ length: 20 }, (_, index) =>
              expect.objectContaining({
                pathname: `drive/users/user_1/photo-${index}.png`,
              }),
            ),
            ...(action === "schedule"
              ? { scheduledAt: IN_AN_HOUR.toISOString() }
              : {}),
          }),
        );
        if (action === "publish")
          expect(publishProjectSocialPost).toHaveBeenCalled();
      });
    },
  );

  it("attaches a pasted image and a dropped image", async () => {
    uploadDriveFileMock
      .mockResolvedValueOnce({
        pathname: "drive/users/user_1/pasted.png",
        fileUrl:
          "https://store.public.blob.vercel-storage.com/drive/users/user_1/pasted.png",
      })
      .mockResolvedValueOnce({
        pathname: "drive/users/user_1/dropped.png",
        fileUrl:
          "https://store.public.blob.vercel-storage.com/drive/users/user_1/dropped.png",
      });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    const surface = within(dialog).getByTestId("social-post-composer-surface");
    const pasted = new File(["p"], "pasted.png", { type: "image/png" });
    const dropped = new File(["d"], "dropped.png", { type: "image/png" });

    await act(async () => {
      fireEvent.paste(surface, {
        clipboardData: {
          items: [{ kind: "file", getAsFile: () => pasted }],
        },
      });
    });
    await waitFor(() => {
      expect(uploadDriveFileMock).toHaveBeenCalledWith(pasted, {
        scope: "org",
        organizationId: "org_1",
      });
    });

    await act(async () => {
      fireEvent.drop(surface, {
        dataTransfer: {
          types: ["Files"],
          files: [dropped],
        },
      });
    });
    await waitFor(() => {
      expect(uploadDriveFileMock).toHaveBeenCalledTimes(2);
    });
    expect(
      within(dialog).getByTestId("social-post-media").querySelectorAll("img"),
    ).toHaveLength(2);
  });

  it("shows a drop hint while a file is held over the composer", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    const surface = within(dialog).getByTestId("social-post-composer-surface");
    fireEvent.dragEnter(surface, {
      dataTransfer: { types: ["Files"], files: [] },
    });
    expect(within(dialog).getByText("Drop files to attach")).toBeVisible();
  });

  it("schedules a new post with an ISO timestamp and the viewer timezone", async () => {
    freezeClock();
    const user = userEvent.setup();
    vi.mocked(createProjectSocialPost).mockResolvedValue({
      ok: true,
      value: SCHEDULED_POST,
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Text"), "Scheduled text");
    await pickInAnHour(user, dialog);
    const schedule = within(dialog).getByRole("button", { name: /^Schedule/ });
    await waitFor(() => expect(schedule).toBeEnabled());
    await user.click(schedule);

    await waitFor(() => {
      expect(createProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        text: "Scheduled text",
        media: [],
        socialConnectionId: "connection-1",
        scheduledAt: IN_AN_HOUR.toISOString(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
    });
    expect(toastSuccessMock).toHaveBeenCalledWith("Post scheduled.");
    // A scheduled post lives on the calendar, not in the drafts list.
    expect(
      screen.getByTestId("social-posts-section-drafts"),
    ).not.toHaveTextContent("Scheduled text");
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it.each([
    ["UTC", "2026-10-01"],
    ["America/Los_Angeles", "2026-09-30"],
    ["Asia/Tokyo", "2026-10-01"],
  ])(
    "opens the scheduled day in calendar timezone %s",
    async (timezone, expectedDate) => {
      freezeClock();
      const user = userEvent.setup();
      const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
      vi.mocked(createProjectSocialPost).mockResolvedValue({
        ok: true,
        value: {
          ...SCHEDULED_POST,
          scheduledAt: new Date("2026-10-01T00:30:00.000Z"),
        },
      });
      renderUi(
        <TestQueryProvider>
          <NuqsTestingAdapter
            onUrlUpdate={onUrlUpdate}
            searchParams={`?tab=drafts&timezone=${timezone}`}
          >
            <SocialComposeProvider>
              <NewPostButton />
              <ProjectSocialPosts
                calendar={<div data-testid="social-calendar" />}
                connections={[buildConnection()]}
                posts={[]}
                projectId={PROJECT_ID}
              />
            </SocialComposeProvider>
          </NuqsTestingAdapter>
        </TestQueryProvider>,
      );

      await user.click(screen.getByRole("button", { name: "New post" }));
      const dialog = screen.getByRole("dialog");
      await user.type(within(dialog).getByLabelText("Text"), "Scheduled text");
      await pickInAnHour(user, dialog);
      const schedule = within(dialog).getByRole("button", {
        name: /^Schedule/,
      });
      await waitFor(() => expect(schedule).toBeEnabled());
      await user.click(schedule);

      await waitFor(() => {
        expect(onUrlUpdate).toHaveBeenCalled();
      });
      expect(
        onUrlUpdate.mock.calls.some(
          ([event]) => event.searchParams.get("date") === expectedDate,
        ),
      ).toBe(true);
      expect(getTab("Calendar")).toHaveAttribute("aria-selected", "true");
    },
  );

  it("prefills the editor and sends the observed revision", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[buildPost({ revision: 4 })]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Drafts");
    await openRowMenu(user, "post-draft");
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));

    const dialog = screen.getByRole("dialog");
    const textarea = within(dialog).getByLabelText("Text");
    expect(textarea).toHaveValue("Draft text");
    await user.clear(textarea);
    await user.type(textarea, "Edited");
    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );

    await waitFor(() => {
      expect(updateProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        postId: "post-draft",
        text: "Edited",
        firstComment: "",
        media: [],
        revision: 4,
      });
    });
    expect(toastSuccessMock).toHaveBeenCalledWith("Post updated.");
    expect(
      within(screen.getByTestId("social-post-post-draft")).getByText("Edited"),
    ).toBeVisible();
  });

  it("previews a post as it will look on X and reschedules from there", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          {
            ...SCHEDULED_POST,
            socialConnection: {
              personalProfile: false,
              id: "connection-1",
              externalHandle: "sokosumi",
              displayName: "Sokosumi HQ",
              avatarUrl: null,
              subscriptionType: null,
              status: "active",
            },
          },
        ]}
        projectId={PROJECT_ID}
        // A scheduled post lives on the calendar; a calendar link names it.
        selectedPostId="post-scheduled"
      />,
    );

    const dialog = screen.getByRole("dialog");
    const preview = within(dialog).getByTestId("social-post-preview");
    expect(preview).toHaveAttribute("data-provider", "x");
    expect(within(preview).getByText("Sokosumi HQ")).toBeVisible();
    expect(within(preview).getByText("Scheduled text")).toBeVisible();

    await user.click(
      within(dialog).getByRole("button", { name: /^Reschedule/ }),
    );

    expect(
      within(screen.getByRole("dialog")).getByRole("heading", {
        name: "Reschedule post",
      }),
    ).toBeVisible();
  });

  it("keeps Edit and Reschedule on the preview footer, not in the preview menu", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[SCHEDULED_POST]}
        projectId={PROJECT_ID}
        selectedPostId="post-scheduled"
      />,
    );

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Edit" })).toBeVisible();
    expect(
      within(dialog).getByRole("button", { name: /^Reschedule/ }),
    ).toBeVisible();

    await user.click(
      within(dialog).getByRole("button", {
        name: "Post actions for @sokosumi",
      }),
    );
    expect(screen.getByRole("menuitem", { name: "Post now" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Cancel post" })).toBeVisible();
    expect(
      screen.queryByRole("menuitem", { name: "Edit" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "Reschedule" }),
    ).not.toBeInTheDocument();
  });

  it("hides the preview menu when only Edit or Schedule would remain", () => {
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[{ ...FAILED_POST, canCancel: false, canDuplicate: false }]}
        projectId={PROJECT_ID}
        selectedPostId="post-failed"
      />,
    );

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Retry" })).toBeVisible();
    expect(
      within(dialog).getByRole("button", { name: /^Reschedule/ }),
    ).toBeVisible();
    expect(
      within(dialog).queryByRole("button", { name: /^Post actions/ }),
    ).not.toBeInTheDocument();
  });

  it("switches the live preview between selected accounts", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection(),
          buildConnection({
            id: "connection-2",
            provider: "x",
            externalHandle: "sokosumi-co",
            displayName: "Sokosumi Co",
          }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "X Sokosumi Co" }),
    );
    await user.type(within(dialog).getByLabelText("Text"), "Hello both");

    const preview = within(dialog).getByTestId("social-post-preview");
    expect(preview).toHaveAttribute("data-provider", "x");
    expect(
      within(dialog).getByRole("button", { name: "Preview as X @sokosumi" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      within(dialog).getByRole("button", { name: "Preview as X @sokosumi" }),
    ).toHaveClass("h-11", "md:h-8");
    expect(
      within(dialog).getByRole("button", {
        name: "Preview as X @sokosumi-co",
      }),
    ).toHaveClass("h-11", "md:h-8");

    await user.click(
      within(dialog).getByRole("button", {
        name: "Preview as X @sokosumi-co",
      }),
    );
    expect(preview).toHaveAttribute("data-provider", "x");
    expect(within(preview).getByText("Sokosumi Co")).toBeVisible();
    expect(
      within(dialog).getByRole("button", {
        name: "Preview as X @sokosumi-co",
      }),
    ).toHaveAttribute("aria-pressed", "true");

    await user.click(
      within(dialog).getByRole("button", { name: "X Sokosumi Co" }),
    );
    expect(
      within(dialog).queryByTestId("social-post-preview-accounts"),
    ).not.toBeInTheDocument();
    expect(preview).toHaveAttribute("data-provider", "x");
  });

  it("badges the network logo on preview account chips with photos", async () => {
    const restore = stubLoadedImage();
    const photo =
      "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='8' height='8'><rect width='8' height='8' fill='%23111'/></svg>";
    try {
      const user = userEvent.setup();
      render(
        <ProjectSocialPosts
          connections={[
            buildConnection({ avatarUrl: photo }),
            buildConnection({
              id: "connection-2",
              provider: "x",
              externalHandle: "sokosumi-co",
              displayName: "Sokosumi Co",
              avatarUrl: photo,
            }),
          ]}
          posts={[]}
          projectId={PROJECT_ID}
        />,
      );

      await user.click(screen.getByRole("button", { name: "New post" }));
      const dialog = screen.getByRole("dialog");
      await user.click(
        within(dialog).getByRole("button", { name: "X Sokosumi Co" }),
      );
      await user.type(within(dialog).getByLabelText("Text"), "Hello both");

      const chip = within(dialog).getByRole("button", {
        name: "Preview as X @sokosumi",
      });
      await waitFor(() => {
        expect(
          within(chip).getByTestId("social-post-account-photo"),
        ).toHaveAttribute("src", photo);
      });
      expect(
        within(chip).getByTestId("social-post-account-logo"),
      ).toBeVisible();
      expect(
        within(chip).getByTestId("social-post-account-logo-badge"),
      ).toBeVisible();
    } finally {
      restore();
    }
  });

  it("reschedules a scheduled post from the preview", async () => {
    freezeClock();
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[SCHEDULED_POST]}
        projectId={PROJECT_ID}
        selectedPostId="post-scheduled"
      />,
    );

    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: /^Reschedule/,
      }),
    );

    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByRole("heading", { name: "Reschedule post" }),
    ).toBeVisible();
    expect(within(dialog).queryByLabelText("Text")).not.toBeInTheDocument();
    await pickInAnHour(user, dialog);
    await user.click(
      within(dialog).getByRole("button", { name: /^Reschedule/ }),
    );

    await waitFor(() => {
      expect(scheduleProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        postId: "post-scheduled",
        scheduledAt: IN_AN_HOUR.toISOString(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        socialConnectionId: "connection-1",
        revision: 2,
      });
    });
    expect(updateProjectSocialPost).not.toHaveBeenCalled();
  });

  it("reports quotes moved while rescheduling from the preview without a second page render", async () => {
    freezeClock();
    const user = userEvent.setup();
    vi.mocked(scheduleProjectSocialPost).mockResolvedValue({
      ok: true,
      value: {
        ...SCHEDULED_POST,
        movedQuotes: [
          { id: "quote", scheduledAt: new Date(IN_AN_HOUR.getTime() + 60_000) },
        ],
      },
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[SCHEDULED_POST]}
        projectId={PROJECT_ID}
        selectedPostId="post-scheduled"
      />,
    );

    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: /^Reschedule/,
      }),
    );

    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByRole("heading", { name: "Reschedule post" }),
    ).toBeVisible();
    expect(within(dialog).queryByLabelText("Text")).not.toBeInTheDocument();
    await pickInAnHour(user, dialog);
    await user.click(
      within(dialog).getByRole("button", { name: /^Reschedule/ }),
    );

    await waitFor(() => {
      expect(scheduleProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        postId: "post-scheduled",
        scheduledAt: IN_AN_HOUR.toISOString(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        socialConnectionId: "connection-1",
        revision: 2,
      });
    });
    expect(updateProjectSocialPost).not.toHaveBeenCalled();
    expect(toastSuccessMock).toHaveBeenCalledWith(
      "Also moved 1 quote to keep it after this post",
    );
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("names a time that is too soon next to When", async () => {
    freezeClock();
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          {
            ...SCHEDULED_POST,
            scheduledAt: new Date(NOW.getTime() + 30_000),
          },
        ]}
        projectId={PROJECT_ID}
        selectedPostId="post-scheduled"
      />,
    );

    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: /^Reschedule/,
      }),
    );
    const dialog = screen.getByRole("dialog");
    const when = within(dialog)
      .getByRole("heading", { name: "When" })
      .closest("section");
    if (!when) throw new Error("When section missing");
    expect(
      within(when).getByTestId("social-post-scheduled-too-soon"),
    ).toHaveTextContent("Choose a time at least one minute from now.");
    expect(
      within(dialog).getByRole("button", { name: /^Reschedule/ }),
    ).toBeDisabled();
  });

  it.each(["SCHEDULED", "FAILED", "MISSED"] as const)(
    "saves edited media before scheduling a %s post with the new revision",
    async (status) => {
      freezeClock();
      const user = userEvent.setup();
      const post = { ...SCHEDULED_POST, status };
      vi.mocked(updateProjectSocialPost).mockResolvedValue({
        ok: true,
        value: { ...post, media: [IMAGE_REF], revision: 3 },
      });
      render(
        <ProjectSocialPosts
          connections={[buildConnection()]}
          posts={[post]}
          projectId={PROJECT_ID}
          selectedPostId="post-scheduled"
        />,
      );

      await user.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Edit",
        }),
      );
      const dialog = screen.getByRole("dialog");
      await user.click(
        within(dialog).getByRole("button", { name: "Add from Drive" }),
      );
      await user.click(screen.getByRole("button", { name: "pick launch.png" }));
      await pickInAnHour(user, dialog);
      await user.click(
        within(dialog).getByRole("button", { name: /^(Reschedule|Schedule)/ }),
      );

      await waitFor(() => {
        expect(updateProjectSocialPost).toHaveBeenCalledWith(
          expect.objectContaining({
            postId: "post-scheduled",
            revision: 2,
            media: [expect.objectContaining({ pathname: IMAGE_REF.pathname })],
          }),
        );
      });
      await waitFor(() => {
        expect(scheduleProjectSocialPost).toHaveBeenCalledWith(
          expect.objectContaining({
            postId: "post-scheduled",
            revision: 3,
          }),
        );
      });
    },
  );

  it("refuses to attach the same Drive file twice", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Add from Drive" }),
    );
    await user.click(screen.getByRole("button", { name: "pick launch.png" }));
    await user.click(
      within(dialog).getByRole("button", { name: "Add from Drive" }),
    );
    await user.click(screen.getByRole("button", { name: "pick launch.png" }));

    expect(toastErrorMock).toHaveBeenCalledWith(
      "That file is already attached.",
    );
    expect(
      within(dialog).getByTestId("social-post-media").querySelectorAll("img"),
    ).toHaveLength(1);
  });

  it("cancels a scheduled post only after confirmation", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[SCHEDULED_POST]}
        projectId={PROJECT_ID}
        selectedPostId="post-scheduled"
      />,
    );

    await openRowMenu(user, "post-scheduled");
    await user.click(screen.getByRole("menuitem", { name: "Cancel post" }));
    expect(cancelProjectSocialPost).not.toHaveBeenCalled();

    const alert = screen.getByRole("alertdialog");
    await user.click(
      within(alert).getByRole("button", { name: "Cancel post" }),
    );

    await waitFor(() => {
      expect(cancelProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        postId: "post-scheduled",
        revision: 2,
      });
    });
    expect(toastSuccessMock).toHaveBeenCalledWith("Post canceled.");
    expect(refreshMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("social-posts-selected"),
    ).not.toBeInTheDocument();
  });

  it("calls removing a draft discarding it, not canceling a post", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[buildPost({ canCancel: true })]}
        projectId={PROJECT_ID}
      />,
    );

    await openRowMenu(user, "post-draft");
    expect(
      screen.queryByRole("menuitem", { name: "Cancel post" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Discard draft" }));

    const alert = screen.getByRole("alertdialog", {
      name: "Discard this draft?",
    });
    await user.click(
      within(alert).getByRole("button", { name: "Discard draft" }),
    );

    await waitFor(() => {
      expect(cancelProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        postId: "post-draft",
        revision: 0,
      });
    });
    expect(toastSuccessMock).toHaveBeenCalledWith("Draft discarded.");
  });

  it("toasts and refreshes on a revision conflict", async () => {
    const user = userEvent.setup();
    vi.mocked(cancelProjectSocialPost).mockResolvedValue({
      ok: false,
      error: {
        code: "BAD_INPUT",
        kind: CORE_API_ERROR_KINDS.SOCIAL_POST_REVISION_CONFLICT,
        message: "Conflict copy can change freely",
      },
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[SCHEDULED_POST]}
        projectId={PROJECT_ID}
        selectedPostId="post-scheduled"
      />,
    );

    await openRowMenu(user, "post-scheduled");
    await user.click(screen.getByRole("menuitem", { name: "Cancel post" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Cancel post",
      }),
    );

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledWith(
        "This post was changed elsewhere. Reloading the latest version.",
      );
    });
    expect(refreshMock).toHaveBeenCalledOnce();
  });

  it("warns when the linked account needs reconnecting and links to the accounts section", () => {
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          {
            ...SCHEDULED_POST,
            socialConnection: {
              personalProfile: false,
              id: "connection-1",
              externalHandle: "sokosumi",
              displayName: null,
              avatarUrl: null,
              subscriptionType: null,
              status: "reauthorization_required",
            },
            connectionNeedsReconnect: true,
          },
        ]}
        projectId={PROJECT_ID}
        selectedPostId="post-scheduled"
      />,
    );

    const warning = within(screen.getByRole("dialog")).getByTestId(
      "social-post-needs-reconnect",
    );
    expect(warning).toHaveTextContent("Account needs reconnecting");
    expect(
      within(warning).getByRole("link", { name: "Reconnect the account" }),
    ).toHaveAttribute("href", `/social?projectId=${PROJECT_ID}&tab=accounts`);
  });

  it("links reconnect from a list row to the project's Accounts tab", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          {
            ...FAILED_POST,
            socialConnection: {
              personalProfile: false,
              id: "connection-1",
              externalHandle: "sokosumi",
              displayName: null,
              avatarUrl: null,
              subscriptionType: null,
              status: "reauthorization_required",
            },
            connectionNeedsReconnect: true,
          },
        ]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Needs attention");

    const warning = screen.getByTestId("social-post-needs-reconnect");
    expect(warning).toHaveTextContent("Account needs reconnecting");
    expect(
      within(warning).getByRole("link", { name: "Reconnect the account" }),
    ).toHaveAttribute("href", "/social?projectId=project-1&tab=accounts");
  });

  it("keeps the reconnect request after editing a failed post whose account is unavailable", async () => {
    freezeClock();
    const user = userEvent.setup();
    const connection = buildConnection({ status: "reauthorization_required" });
    const post = {
      ...FAILED_POST,
      socialConnection: connection,
      connectionNeedsReconnect: true,
      lastError: "Social connection needs reconnecting",
      lastAttempt: { ...FAILED_POST.lastAttempt!, errorKind: "unauthorized" },
    };
    vi.mocked(updateProjectSocialPost).mockResolvedValue({
      ok: true,
      value: {
        ...post,
        text: "Fixed copy",
        lastError: null,
        attemptCount: 0,
        nextAttemptAt: null,
        revision: 6,
      },
    });
    render(
      <ProjectSocialPosts
        connections={[]}
        managedConnections={[connection]}
        posts={[post]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Needs attention");
    await openRowMenu(user, "post-failed");
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByText("@sokosumi needs reconnecting"),
    ).toBeVisible();
    expect(
      within(dialog).getByRole("button", { name: "Reconnect" }),
    ).toBeVisible();
    expect(
      within(dialog).queryByTestId("social-post-no-accounts"),
    ).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Text"), {
      target: { value: "Fixed copy" },
    });
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(updateProjectSocialPost).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "Fixed copy",
        revision: 5,
      }),
    );
    expect(
      vi.mocked(updateProjectSocialPost).mock.calls[0]?.[0],
    ).not.toHaveProperty("socialConnectionId");
    expect(scheduleProjectSocialPost).not.toHaveBeenCalled();
    expect(publishProjectSocialPost).not.toHaveBeenCalled();
    expect(getTab("Needs attention")).toHaveAttribute("aria-selected", "true");
    const row = screen.getByTestId("social-post-post-failed");
    expect(within(row).getByText("Fixed copy")).toBeVisible();
    expect(
      within(row).getByTestId("social-post-needs-reconnect"),
    ).toBeVisible();
    const reconnect = screen.getByTestId("social-reconnect-connection-1");
    expect(
      within(reconnect).getByRole("button", { name: "Reconnect" }),
    ).toBeVisible();
    expect(within(reconnect).getByText("1 posts affected")).toBeVisible();
  });

  it("offers reconnect for a project's expired account while allowing a draft", async () => {
    freezeClock();
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[]}
        managedConnections={[
          buildConnection({ status: "reauthorization_required" }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByText("@sokosumi needs reconnecting"),
    ).toBeVisible();
    expect(
      within(dialog).getByRole("button", { name: "Reconnect" }),
    ).toBeEnabled();
    expect(
      within(dialog).queryByRole("button", { name: "Connect account" }),
    ).not.toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Text"), "Save for later");
    const postNow = within(dialog).getByRole("button", { name: "Post now" });
    expect(postNow).toBeDisabled();
    expect(postNow).toHaveAccessibleDescription(
      "Reconnect to post or schedule. You can still save a draft.",
    );
    await pickInAnHour(user, dialog);
    expect(
      within(dialog).getByRole("button", { name: /^Schedule for / }),
    ).toBeDisabled();
    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );
    expect(createProjectSocialPost).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      text: "Save for later",
      media: [],
      socialConnectionId: null,
    });
    expect(publishProjectSocialPost).not.toHaveBeenCalled();
    expect(scheduleProjectSocialPost).not.toHaveBeenCalled();
  });

  it.each(["reauthorization_required", "disconnected"] as const)(
    "reconnects a failed post's %s account and refreshes its Premium limit before scheduling",
    async (status) => {
      const restore = stubLoadedImage();
      try {
        freezeClock();
        const user = userEvent.setup();
        const connection = buildConnection({
          status,
          avatarUrl: "https://example.com/sokosumi.png",
        });
        const post = { ...FAILED_POST, socialConnection: connection };
        const restored = buildConnection({
          ...connection,
          id: status === "disconnected" ? "connection-2" : connection.id,
          status: "active",
          connectedAt: new Date("2026-09-15T12:00:00.000Z"),
        });
        const text = "Fixed copy ".repeat(100).trim();
        getSubscriptionMock.mockResolvedValue({
          data: { subscriptionType: "Premium", textLimit: 25000 },
        });
        vi.mocked(initiateProjectSocialConnection).mockResolvedValue({
          ok: true,
          value: {
            connectionId: "ca-1",
            redirectUrl: "https://connect.composio.dev/reconnect",
          },
        });
        vi.mocked(completeComposioAuthCallbackAction).mockResolvedValue({
          ok: true,
          value: undefined,
        });
        vi.mocked(finalizeProjectSocialConnection).mockResolvedValue({
          ok: true,
          value: restored,
        });
        vi.mocked(updateProjectSocialPost).mockResolvedValue({
          ok: true,
          value: {
            ...post,
            text,
            firstComment: text,
            socialConnection: restored,
            revision: 6,
          },
        });
        const view = render(
          <ProjectSocialPosts
            connections={[]}
            posts={[post]}
            projectId={PROJECT_ID}
          />,
        );

        await openTab(user, "Needs attention");
        await openRowMenu(user, post.id);
        await user.click(screen.getByRole("menuitem", { name: "Edit" }));
        const dialog = screen.getByRole("dialog");
        const account = within(dialog).getByTestId(
          `social-reconnect-${connection.id}`,
        );
        expect(
          within(account).getByText("@sokosumi needs reconnecting"),
        ).toBeVisible();
        expect(
          await within(account).findByTestId("social-post-account-photo"),
        ).toHaveAttribute("src", connection.avatarUrl);
        expect(
          within(dialog).queryByTestId("social-post-no-accounts"),
        ).not.toBeInTheDocument();
        fireEvent.change(within(dialog).getByLabelText("Text"), {
          target: { value: "Fixed copy" },
        });
        await pickInAnHour(user, dialog);
        const schedule = within(dialog).getByRole("button", {
          name: /^Schedule for /,
        });
        expect(schedule).toBeDisabled();
        expect(schedule).toHaveAccessibleDescription(
          "Reconnect to post or schedule. You can still save a draft.",
        );
        expect(
          within(dialog).getByRole("button", { name: "Save" }),
        ).toBeEnabled();
        expect(getSubscriptionMock).not.toHaveBeenCalled();
        await user.click(
          within(account).getByRole("button", { name: "Reconnect" }),
        );

        await waitFor(() => expect(schedule).toBeEnabled());
        view.rerender(
          <ProjectSocialPosts
            connections={[restored]}
            posts={[post]}
            projectId={PROJECT_ID}
          />,
        );
        expect(initiateProjectSocialConnection).toHaveBeenCalledWith(
          status === "disconnected"
            ? {
                projectId: PROJECT_ID,
                action: "connect",
                provider: "x",
                accountChoice: true,
              }
            : {
                projectId: PROJECT_ID,
                action: "reconnect",
                socialConnectionId: connection.id,
                accountChoice: true,
              },
        );
        expect(finalizeProjectSocialConnection).toHaveBeenCalledWith({
          projectId: PROJECT_ID,
          connectionId: "ca-1",
          callbackProof: undefined,
          zernioConnectionId: undefined,
          offerChoice: true,
        });
        expect(within(dialog).getByLabelText("Text")).toHaveValue("Fixed copy");
        expect(
          within(dialog).queryByRole("button", { name: "Reconnect" }),
        ).not.toBeInTheDocument();
        const options = within(dialog).getAllByRole("button", {
          name: "X @sokosumi",
        });
        expect(options).toHaveLength(1);
        expect(options[0]).toHaveAttribute("aria-pressed", "true");
        fireEvent.change(within(dialog).getByLabelText("Text"), {
          target: { value: text },
        });
        fireEvent.change(
          within(dialog).getByTestId("social-post-first-comment"),
          { target: { value: text } },
        );
        await waitFor(() => {
          expect(
            within(dialog).getByTestId("social-post-character-count"),
          ).toHaveTextContent(`${text.length} / 25000`);
          expect(
            within(dialog).getByTestId("social-post-first-comment-count"),
          ).toHaveTextContent(`${text.length} / 25000`);
          expect(schedule).toBeEnabled();
        });
        expect(getSubscriptionMock).toHaveBeenCalledExactlyOnceWith(
          PROJECT_ID,
          restored.id,
        );
        await user.click(schedule);
        expect(updateProjectSocialPost).toHaveBeenCalledWith({
          projectId: PROJECT_ID,
          postId: post.id,
          ...(status === "disconnected"
            ? { socialConnectionId: restored.id }
            : {}),
          text,
          firstComment: text,
          media: [],
          revision: 5,
        });
        await waitFor(() =>
          expect(scheduleProjectSocialPost).toHaveBeenCalledWith(
            expect.objectContaining({
              socialConnectionId: restored.id,
              postId: post.id,
              revision: 6,
            }),
          ),
        );
      } finally {
        restore();
      }
    },
  );

  it("sends preview-only connect to the project's Accounts tab", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[]}
        posts={[{ ...SCHEDULED_POST, socialConnection: null }]}
        projectId={PROJECT_ID}
        selectedPostId="post-scheduled"
        previewOnly
      />,
    );

    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: /^Reschedule/,
      }),
    );

    await user.click(
      within(screen.getByTestId("social-post-composer")).getByRole("button", {
        name: "Connect account",
      }),
    );

    expect(pushMock).toHaveBeenCalledWith(
      "/social?projectId=project-1&tab=accounts",
    );
  });

  it("does not warn about reconnecting when the connection is active", () => {
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[SCHEDULED_POST]}
        projectId={PROJECT_ID}
        selectedPostId="post-scheduled"
      />,
    );

    expect(
      screen.queryByTestId("social-post-needs-reconnect"),
    ).not.toBeInTheDocument();
  });

  it("shows the failure reason, time, and attempt count on a FAILED row with Retry and Reschedule", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[FAILED_POST]}
        projectId={PROJECT_ID}
      />,
    );

    expect(getTab("Needs attention")).toHaveTextContent("Needs attention 1");
    await openTab(user, "Needs attention");
    const attention = screen.getByTestId("social-posts-section-attention");
    const row = within(attention).getByTestId("social-post-post-failed");
    expect(
      within(row).getByText("The platform rejected this post."),
    ).toBeVisible();
    expect(
      within(row).queryByText("X rejected the post (403 forbidden)"),
    ).not.toBeInTheDocument();
    expect(
      within(row).getByText(
        createTestFormatter().dateTime(
          new Date("2026-09-10T10:05:00.000Z"),
          "dateTime",
        ),
      ),
    ).toBeVisible();
    await user.hover(within(row).getByRole("button", { name: "UTC" }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "Coordinated Universal Time",
    );
    expect(within(row).queryByText(/10:00/)).not.toBeInTheDocument();

    expect(within(row).getByText("3 attempts")).toBeVisible();
    expect(within(row).getByText("Failed")).toBeVisible();
    // Retry is the one thing left to do, so it sits on the row.
    expect(within(row).getByRole("button", { name: "Retry" })).toHaveClass(
      "h-11",
      "md:h-8",
    );
    expect(
      within(row).getByRole("button", { name: "Preview @sokosumi" }),
    ).toBeVisible();
    expect(
      within(row).getByRole("button", {
        name: "Post actions for @sokosumi",
      }),
    ).toBeVisible();

    await openRowMenu(user, "post-failed");
    expect(screen.getByRole("menuitem", { name: "Reschedule" })).toHaveClass(
      "min-h-11",
    );
    expect(screen.getByRole("menuitem", { name: "Dismiss" })).toHaveClass(
      "min-h-11",
    );
    expect(
      screen.queryByRole("menuitem", { name: "Cancel post" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "Retry" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "Post now" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Edit" })).toBeVisible();
    expect(
      screen.getByRole("menuitem", { name: "Duplicate as draft" }),
    ).toBeVisible();
  });

  it.each(["FAILED", "MISSED"] as const)(
    "edits a %s post with long Premium text and saves media and account without rescheduling",
    async (status) => {
      freezeClock();
      const user = userEvent.setup();
      const text = "Fixed copy ".repeat(100).trim();
      getSubscriptionMock.mockResolvedValue({
        data: { subscriptionType: "Premium", textLimit: 25000 },
      });
      const connection = buildConnection({
        id: "connection-2",
        externalHandle: "other",
      });
      const post = { ...FAILED_POST, status };
      vi.mocked(updateProjectSocialPost).mockResolvedValue({
        ok: true,
        value: {
          ...post,
          text,
          media: [IMAGE_REF],
          socialConnection: connection,
          lastError: null,
          attemptCount: 0,
          nextAttemptAt: null,
          revision: 6,
        },
      });
      render(
        <ProjectSocialPosts
          connections={[buildConnection(), connection]}
          posts={[post]}
          projectId={PROJECT_ID}
        />,
      );

      await openTab(user, "Needs attention");
      await openRowMenu(user, "post-failed");
      expect(
        screen.getByRole("menuitem", { name: "Reschedule" }),
      ).toBeVisible();
      expect(
        screen.getByRole("menuitem", { name: "Duplicate as draft" }),
      ).toBeVisible();
      expect(screen.getByRole("menuitem", { name: "Dismiss" })).toBeVisible();
      await user.click(screen.getByRole("menuitem", { name: "Edit" }));

      const dialog = screen.getByRole("dialog");
      expect(
        within(dialog).getByRole("heading", { name: "Edit post" }),
      ).toBeVisible();
      const textarea = within(dialog).getByLabelText("Text");
      expect(textarea).toHaveValue("Failed text");
      expect(
        within(dialog).queryByTestId("social-post-scheduled-too-soon"),
      ).not.toBeInTheDocument();
      expect(
        within(dialog).queryByRole("button", { name: "Schedule" }),
      ).not.toBeInTheDocument();
      expect(
        within(dialog).getByRole("button", { name: "Save" }),
      ).toBeEnabled();
      fireEvent.change(textarea, { target: { value: text } });
      await user.click(
        within(dialog).getByRole("button", { name: "X @other" }),
      );
      await user.click(
        within(dialog).getByRole("button", { name: "Add from Drive" }),
      );
      await user.click(screen.getByRole("button", { name: "pick launch.png" }));
      await waitFor(() =>
        expect(
          within(dialog).getByTestId("social-post-character-count"),
        ).toHaveTextContent(`${text.length} / 25000`),
      );
      await user.click(within(dialog).getByRole("button", { name: "Save" }));

      await waitFor(() => {
        expect(updateProjectSocialPost).toHaveBeenCalledWith({
          projectId: PROJECT_ID,
          postId: "post-failed",
          text,
          firstComment: "",
          media: [IMAGE_REF],
          socialConnectionId: "connection-2",
          revision: 5,
        });
      });
      expect(scheduleProjectSocialPost).not.toHaveBeenCalled();
      expect(publishProjectSocialPost).not.toHaveBeenCalled();
      expect(getTab("Needs attention")).toHaveAttribute(
        "aria-selected",
        "true",
      );
      expect(toastSuccessMock).toHaveBeenCalledWith("Post updated.");
      expect(
        within(screen.getByTestId("social-post-post-failed")).getByText(text),
      ).toBeVisible();

      vi.mocked(publishProjectSocialPost).mockResolvedValue({
        ok: true,
        value: { ...PUBLISHED_POST, id: post.id },
      });
      await user.click(
        within(screen.getByTestId("social-post-post-failed")).getByRole(
          "button",
          { name: "Retry" },
        ),
      );
      await user.click(
        within(screen.getByRole("alertdialog")).getByRole("button", {
          name: "Retry",
        }),
      );
      await waitFor(() =>
        expect(publishProjectSocialPost).toHaveBeenCalledWith({
          projectId: PROJECT_ID,
          postId: post.id,
          revision: 6,
        }),
      );
    },
  );

  it("dismisses a FAILED post after confirmation and leaves Needs attention", async () => {
    const user = userEvent.setup();
    vi.mocked(cancelProjectSocialPost).mockResolvedValue({
      ok: true,
      value: {
        ...FAILED_POST,
        status: "CANCELED",
        canceledAt: new Date("2026-09-15T12:00:00.000Z"),
        revision: 6,
        canEdit: false,
        canSchedule: false,
        canCancel: false,
        canPublishNow: false,
      },
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[FAILED_POST]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Needs attention");
    await openRowMenu(user, "post-failed");
    await user.click(screen.getByRole("menuitem", { name: "Dismiss" }));
    expect(cancelProjectSocialPost).not.toHaveBeenCalled();

    const alert = screen.getByRole("alertdialog");
    expect(
      within(alert).getByRole("heading", { name: "Dismiss this post?" }),
    ).toBeVisible();
    expect(within(alert).getByText("It leaves Needs attention.")).toBeVisible();
    expect(
      within(alert).queryByRole("heading", { name: "Cancel this post?" }),
    ).not.toBeInTheDocument();
    await user.click(within(alert).getByRole("button", { name: "Dismiss" }));

    await waitFor(() => {
      expect(cancelProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        postId: "post-failed",
        revision: 5,
      });
    });
    expect(toastSuccessMock).toHaveBeenCalledWith("Post dismissed.");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("tab", { name: /^Needs attention/ }),
    ).not.toBeInTheDocument();
    expect(getTab("Drafts")).toHaveAttribute("aria-selected", "true");
    expect(
      screen.queryByTestId("social-post-post-failed"),
    ).not.toBeInTheDocument();
  });

  it("shows the missed reason on a MISSED row", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          {
            ...FAILED_POST,
            id: "post-missed",
            status: "MISSED",
            lastError: "Scheduled time passed more than an hour ago",
            lastAttempt: {
              ...FAILED_POST.lastAttempt!,
              outcome: "missed",
              errorKind: null,
            },
          },
        ]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Needs attention");
    const row = screen.getByTestId("social-post-post-missed");
    expect(within(row).getByText("Missed the scheduled time.")).toBeVisible();
    expect(
      within(row).queryByText("Scheduled time passed more than an hour ago"),
    ).not.toBeInTheDocument();
    expect(within(row).getByText("Missed")).toBeVisible();
    expect(within(row).getByText("Failed Sep 10, 10:05 AM")).toBeVisible();
  });

  it("retries a FAILED post after confirmation and toasts when it is published", async () => {
    const user = userEvent.setup();
    vi.mocked(publishProjectSocialPost).mockResolvedValue({
      ok: true,
      value: {
        ...FAILED_POST,
        status: "PUBLISHED",
        publishedAt: new Date("2026-09-15T12:00:00.000Z"),
        publishedUrl: "https://x.com/sokosumi/status/42",
        lastError: null,
        attemptCount: 4,
        revision: 6,
        canSchedule: false,
        canPublishNow: false,
      },
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[FAILED_POST]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Needs attention");
    await user.click(
      within(screen.getByTestId("social-post-post-failed")).getByRole(
        "button",
        { name: "Retry" },
      ),
    );
    expect(publishProjectSocialPost).not.toHaveBeenCalled();

    const alert = screen.getByRole("alertdialog");
    expect(
      within(alert).getByRole("heading", { name: "Retry this post?" }),
    ).toBeVisible();
    expect(within(alert).getByText("The post goes out now.")).toBeVisible();
    expect(
      within(alert).queryByRole("heading", {
        name: "Post this now?",
      }),
    ).not.toBeInTheDocument();
    await user.click(within(alert).getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(publishProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        postId: "post-failed",
        revision: 5,
      });
    });
    expect(toastSuccessMock).toHaveBeenCalledWith("Post published.");
    expect(refreshMock).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });
    // Nothing needs attention any more, so the tab goes and the page falls
    // back to its first tab; the published post lives on the calendar.
    expect(
      screen.queryByRole("tab", { name: /^Needs attention/ }),
    ).not.toBeInTheDocument();
    expect(getTab("Drafts")).toHaveAttribute("aria-selected", "true");
    expect(
      screen.queryByTestId("social-post-post-failed"),
    ).not.toBeInTheDocument();
  });

  it("reports quotes moved when a retry publishes the quoted post now", async () => {
    const user = userEvent.setup();
    vi.mocked(publishProjectSocialPost).mockResolvedValue({
      ok: true,
      value: {
        ...FAILED_POST,
        status: "PUBLISHED",
        lastError: null,
        revision: 6,
        movedQuotes: [
          { id: "quote", scheduledAt: new Date("2026-09-15T12:01:00.000Z") },
        ],
      },
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[FAILED_POST]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Needs attention");
    await user.click(
      within(screen.getByTestId("social-post-post-failed")).getByRole(
        "button",
        { name: "Retry" },
      ),
    );
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Retry",
      }),
    );

    await waitFor(() =>
      expect(toastSuccessMock).toHaveBeenCalledWith(
        "Also moved 1 quote to keep it after this post",
      ),
    );
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("stays on Needs attention after a retry when other posts still need it", async () => {
    const user = userEvent.setup();
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const secondFailed = {
      ...FAILED_POST,
      id: "post-failed-2",
      text: "Second failure",
      revision: 3,
    };
    vi.mocked(publishProjectSocialPost).mockResolvedValue({
      ok: true,
      value: {
        ...FAILED_POST,
        status: "PUBLISHED",
        publishedAt: new Date("2026-09-15T12:00:00.000Z"),
        publishedUrl: "https://x.com/sokosumi/status/42",
        lastError: null,
        attemptCount: 4,
        revision: 6,
        canSchedule: false,
        canPublishNow: false,
      },
    });
    renderUi(
      <TestQueryProvider>
        <NuqsTestingAdapter
          onUrlUpdate={onUrlUpdate}
          searchParams="?tab=attention&date=2026-11-03&timezone=UTC"
        >
          <SocialComposeProvider>
            <ProjectSocialPosts
              calendar={<div data-testid="social-calendar" />}
              connections={[buildConnection()]}
              posts={[FAILED_POST, secondFailed]}
              projectId={PROJECT_ID}
            />
          </SocialComposeProvider>
        </NuqsTestingAdapter>
      </TestQueryProvider>,
    );

    expect(getTab("Needs attention")).toHaveAttribute("aria-selected", "true");
    await user.click(
      within(screen.getByTestId("social-post-post-failed")).getByRole(
        "button",
        { name: "Retry" },
      ),
    );
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Retry",
      }),
    );

    await waitFor(() => {
      expect(publishProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        postId: "post-failed",
        revision: 5,
      });
    });
    expect(getTab("Needs attention")).toHaveAttribute("aria-selected", "true");
    expect(
      onUrlUpdate.mock.calls.some(
        ([event]) => event.searchParams.get("date") !== "2026-11-03",
      ),
    ).toBe(false);
    expect(screen.getByTestId("social-post-post-failed-2")).toBeVisible();
    expect(
      screen.queryByTestId("social-post-post-failed"),
    ).not.toBeInTheDocument();
  });

  it("retries selected failed posts once and lists each result", async () => {
    const user = userEvent.setup();
    const secondFailed = {
      ...FAILED_POST,
      id: "post-failed-2",
      text: "Second failure",
      revision: 3,
      lastAttemptAt: new Date("2026-08-01T10:00:00.000Z"),
      updatedAt: new Date("2026-08-01T10:00:00.000Z"),
    };
    vi.mocked(publishProjectSocialPost).mockImplementation(async (input) => {
      if (input.postId === "post-failed") {
        return {
          ok: true,
          value: {
            ...FAILED_POST,
            status: "PUBLISHED",
            publishedAt: new Date("2026-09-15T12:00:00.000Z"),
            publishedUrl: "https://x.com/sokosumi/status/42",
            lastError: null,
            attemptCount: 4,
            revision: 6,
            canSchedule: false,
            canPublishNow: false,
          },
        };
      }
      return {
        ok: true,
        value: {
          ...secondFailed,
          lastError: "X is unavailable",
          attemptCount: 4,
          revision: 4,
        },
      };
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[FAILED_POST, secondFailed]}
        projectId={PROJECT_ID}
      />,
      "?tab=attention",
    );

    expect(getTab("Needs attention")).toHaveAttribute("aria-selected", "true");
    expect(
      screen.getByRole("button", { name: "Retry selected" }),
    ).toBeDisabled();

    await user.click(screen.getByTestId("social-post-select-post-failed"));
    await user.click(screen.getByTestId("social-post-select-post-failed-2"));
    expect(screen.getByText("2 selected")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Retry selected" }));

    const alert = screen.getByRole("alertdialog");
    expect(
      within(alert).getByRole("heading", { name: "Retry these posts now?" }),
    ).toBeVisible();
    expect(publishProjectSocialPost).not.toHaveBeenCalled();
    await user.click(
      within(alert).getByRole("button", { name: "Retry selected" }),
    );

    await waitFor(() => {
      expect(publishProjectSocialPost).toHaveBeenCalledTimes(2);
    });
    expect(publishProjectSocialPost).toHaveBeenNthCalledWith(1, {
      projectId: PROJECT_ID,
      postId: "post-failed",
      revision: 5,
    });
    expect(publishProjectSocialPost).toHaveBeenNthCalledWith(2, {
      projectId: PROJECT_ID,
      postId: "post-failed-2",
      revision: 3,
    });
    expect(toastSuccessMock).not.toHaveBeenCalled();

    const results = await screen.findByTestId("social-bulk-retry-results");
    expect(
      within(results).getByTestId("social-bulk-retry-result-post-failed"),
    ).toHaveTextContent("Published");
    expect(
      within(results).getByTestId("social-bulk-retry-result-post-failed-2"),
    ).toHaveTextContent("The platform rejected this post.");
    expect(
      within(results).queryByText("X is unavailable"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("social-post-post-failed-2")).toBeInTheDocument();
    expect(
      screen.queryByTestId("social-post-post-failed"),
    ).not.toBeInTheDocument();
  });

  it("does not offer bulk retry when a failed post cannot publish now", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[{ ...FAILED_POST, canPublishNow: false }]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Needs attention");
    expect(screen.queryByTestId("social-bulk-retry")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("social-post-select-post-failed"),
    ).not.toBeInTheDocument();
  });

  it("approves only the picked posts, at the revision shown, and lists each result", async () => {
    const user = userEvent.setup();
    const waiting = (id: string, text: string, revision: number) =>
      buildPost({
        id,
        text,
        status: "NEEDS_APPROVAL",
        scheduledAt: null,
        canApprove: true,
        canPublishNow: false,
        revision,
      });
    const toDraft = waiting("post-wait-1", "First waiting", 2);
    const toSchedule = {
      ...waiting("post-wait-2", "Second waiting", 4),
      scheduledAt: new Date("2099-01-05T09:00:00.000Z"),
    };
    const changed = waiting("post-wait-3", "Third waiting", 7);
    const untouched = waiting("post-wait-4", "Not picked", 1);
    vi.mocked(approveProjectSocialPost).mockImplementation(
      async ({ postId }) => {
        if (postId === toDraft.id) {
          return {
            ok: true,
            value: { ...toDraft, status: "DRAFT", canApprove: false },
          };
        }
        if (postId === toSchedule.id) {
          return {
            ok: true,
            value: { ...toSchedule, status: "SCHEDULED", canApprove: false },
          };
        }
        return {
          ok: false,
          error: {
            code: "BAD_INPUT",
            kind: CORE_API_ERROR_KINDS.SOCIAL_POST_REVISION_CONFLICT,
            message: "Conflict copy can change freely",
          },
        };
      },
    );
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[toDraft, toSchedule, changed, untouched]}
        projectId={PROJECT_ID}
      />,
      "?tab=drafts",
    );

    const approveSelected = screen.getByRole("button", {
      name: "Approve selected",
    });
    expect(approveSelected).toBeDisabled();
    expect(
      screen.queryByRole("checkbox", { name: /all/i }),
    ).not.toBeInTheDocument();

    for (const post of [toDraft, toSchedule, changed]) {
      await user.click(
        screen.getByRole("checkbox", {
          name: `Select post ${[toDraft, toSchedule, changed, untouched].indexOf(post) + 1} of 4 to approve: ${post.text}`,
        }),
      );
    }
    expect(screen.getByText("3 selected")).toBeVisible();
    await user.click(approveSelected);

    const alert = screen.getByRole("alertdialog");
    expect(
      within(alert).getByRole("heading", { name: "Approve 3 posts?" }),
    ).toBeVisible();
    expect(within(alert).getByText("First waiting")).toBeVisible();
    expect(within(alert).queryByText("Not picked")).not.toBeInTheDocument();
    expect(
      within(alert).getByTestId(`social-bulk-approve-plan-${toDraft.id}`),
    ).toHaveTextContent("Becomes a draft");
    expect(
      within(alert).getByTestId(`social-bulk-approve-plan-${toSchedule.id}`),
    ).toHaveTextContent(/^.*Set for .*still far enough ahead/);
    expect(approveProjectSocialPost).not.toHaveBeenCalled();
    await user.click(
      within(alert).getByRole("button", { name: "Approve selected" }),
    );

    await waitFor(() => {
      expect(approveProjectSocialPost).toHaveBeenCalledTimes(3);
    });
    for (const post of [toDraft, toSchedule, changed]) {
      expect(approveProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        postId: post.id,
        revision: post.revision,
      });
    }

    const results = await screen.findByTestId("social-bulk-approve-results");
    expect(
      within(results).getByTestId(`social-bulk-approve-result-${toDraft.id}`),
    ).toHaveTextContent("Approved as a draft");
    expect(
      within(results).getByTestId(
        `social-bulk-approve-result-${toSchedule.id}`,
      ),
    ).toHaveTextContent(/Approved\. Goes out/);
    expect(
      within(results).getByTestId(`social-bulk-approve-result-${changed.id}`),
    ).toHaveTextContent("Changed since you looked. Open it to check again.");

    // The bar's button is disabled now, so focus returns to the bar itself.
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(screen.getByTestId("social-bulk-approve")).toHaveFocus();
    });

    // Other dialogs keep their own return target.
    const newPost = screen.getByRole("button", { name: "New post" });
    await user.click(newPost);
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("social-bulk-approve")).not.toHaveFocus();
  });

  it("names each checkbox apart, words dated plans as a condition, and returns focus to the tab", async () => {
    const user = userEvent.setup();
    // Two textless posts on one account fall back to the same handle.
    const textless = (id: string, scheduledAt: Date | null) =>
      buildPost({
        id,
        text: "",
        status: "NEEDS_APPROVAL",
        scheduledAt,
        canApprove: true,
        canPublishNow: false,
        socialConnection: FAILED_POST.socialConnection,
      });
    // Already past by the browser's clock; Core still decides.
    const past = textless(
      "post-wait-past",
      new Date("2020-01-01T09:00:00.000Z"),
    );
    const undated = textless("post-wait-undated", null);
    vi.mocked(approveProjectSocialPost).mockImplementation(
      async ({ postId }) => ({
        ok: true,
        value: {
          ...(postId === past.id ? past : undated),
          status: "DRAFT",
          canApprove: false,
        },
      }),
    );
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[past, undated]}
        projectId={PROJECT_ID}
      />,
      "?tab=drafts",
    );

    const boxes = screen.getAllByRole("checkbox", { name: /to approve/ });
    expect(boxes.map((box) => box.getAttribute("aria-label"))).toEqual([
      "Select post 1 of 2 to approve: sokosumi",
      "Select post 2 of 2 to approve: sokosumi",
    ]);

    for (const box of boxes) await user.click(box);
    await user.click(screen.getByRole("button", { name: "Approve selected" }));
    const alert = screen.getByRole("alertdialog");
    expect(
      within(alert).getByTestId(`social-bulk-approve-plan-${past.id}`),
    ).toHaveTextContent(/Set for .*still far enough ahead/);
    expect(
      within(alert).getByTestId(`social-bulk-approve-plan-${undated.id}`),
    ).toHaveTextContent("Becomes a draft");
    await user.click(
      within(alert).getByRole("button", { name: "Approve selected" }),
    );
    await screen.findByTestId("social-bulk-approve-results");
    await user.click(screen.getByRole("button", { name: "Close" }));

    // No post is left waiting, so the bar is gone and the open tab takes focus.
    await waitFor(() => {
      expect(getTab("Drafts")).toHaveFocus();
    });
  });

  it("approves at the revision the person picked, even after the post changes", async () => {
    const user = userEvent.setup();
    const picked = buildPost({
      id: "post-wait-stale",
      text: "Picked at revision 2",
      status: "NEEDS_APPROVAL",
      scheduledAt: null,
      canApprove: true,
      canPublishNow: false,
      revision: 2,
    });
    vi.mocked(approveProjectSocialPost).mockResolvedValue({
      ok: false,
      error: {
        code: "BAD_INPUT",
        kind: CORE_API_ERROR_KINDS.SOCIAL_POST_REVISION_CONFLICT,
        message: "Conflict copy can change freely",
      },
    });
    const { rerender } = render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[picked]}
        projectId={PROJECT_ID}
      />,
      "?tab=drafts",
    );
    await user.click(screen.getByTestId(`social-post-select-${picked.id}`));

    // Someone edits it after it was ticked; the page refreshes to revision 3.
    rerender(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[{ ...picked, text: "Edited elsewhere", revision: 3 }]}
        projectId={PROJECT_ID}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Approve selected" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Approve selected",
      }),
    );

    await waitFor(() => {
      expect(approveProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        postId: picked.id,
        revision: 2,
      });
    });
    expect(
      await screen.findByTestId(`social-bulk-approve-result-${picked.id}`),
    ).toHaveTextContent("Changed since you looked. Open it to check again.");
  });

  it("keeps what was approved when the session ends mid-batch, and offers sign-in", async () => {
    const user = userEvent.setup();
    const waiting = (id: string, text: string) =>
      buildPost({
        id,
        text,
        status: "NEEDS_APPROVAL",
        scheduledAt: null,
        canApprove: true,
        canPublishNow: false,
      });
    const first = waiting("post-wait-a", "First goes through");
    const second = waiting("post-wait-b", "Session ends here");
    const third = waiting("post-wait-c", "Never tried");
    const authError = new Error("User is not authenticated") as Error & {
      digest: string;
    };
    authError.name = "UnAuthenticatedError";
    authError.digest = "UNAUTHENTICATED";
    vi.mocked(approveProjectSocialPost)
      .mockResolvedValueOnce({
        ok: true,
        value: { ...first, status: "DRAFT", canApprove: false },
      })
      .mockRejectedValueOnce(authError);
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[first, second, third]}
        projectId={PROJECT_ID}
      />,
      "?tab=drafts",
    );
    for (const post of [first, second, third]) {
      await user.click(screen.getByTestId(`social-post-select-${post.id}`));
    }
    await user.click(screen.getByRole("button", { name: "Approve selected" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Approve selected",
      }),
    );

    const results = await screen.findByTestId("social-bulk-approve-results");
    expect(approveProjectSocialPost).toHaveBeenCalledTimes(2);
    expect(
      within(results).getByTestId(`social-bulk-approve-result-${first.id}`),
    ).toHaveTextContent("Approved as a draft");
    expect(
      within(results).getByTestId(`social-bulk-approve-result-${second.id}`),
    ).toHaveTextContent("Not approved: your session ended.");
    expect(
      within(results).getByTestId(`social-bulk-approve-result-${third.id}`),
    ).toHaveTextContent("Not tried: your session ended.");
    expect(toastErrorMock).toHaveBeenCalledWith(
      "Please log in to continue.",
      expect.objectContaining({
        action: expect.objectContaining({ label: "Log in" }),
      }),
    );

    // The two that did not go through stay picked for after sign-in.
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByText("2 selected")).toBeVisible();
  });

  it("publishes a draft now and toasts the failure reason when Core reports FAILED", async () => {
    const user = userEvent.setup();
    vi.mocked(publishProjectSocialPost).mockResolvedValue({
      ok: true,
      value: {
        ...buildPost(),
        status: "FAILED",
        lastError: "X is unavailable",
        attemptCount: 1,
        revision: 1,
        canEdit: false,
        canCancel: false,
      },
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[buildPost()]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Drafts");
    await openRowMenu(user, "post-draft");
    await user.click(screen.getByRole("menuitem", { name: "Post now" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Post now",
      }),
    );

    await waitFor(() => {
      expect(publishProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        postId: "post-draft",
        revision: 0,
      });
    });
    expect(toastErrorMock).toHaveBeenCalledWith(
      "Publishing failed: Couldn't publish. Open the post for details.",
    );
    expect(toastSuccessMock).not.toHaveBeenCalled();
    // The failed post takes the list with it to Needs attention.
    expect(getTab("Needs attention")).toHaveAttribute("aria-selected", "true");
    const attention = screen.getByTestId("social-posts-section-attention");
    const row = within(attention).getByTestId("social-post-post-draft");
    expect(
      within(row).getByText("Couldn't publish. Open the post for details."),
    ).toBeVisible();
    expect(within(row).queryByText("X is unavailable")).not.toBeInTheDocument();

    await openTab(user, "Drafts");
    expect(screen.getByText("No drafts yet.")).toBeVisible();
  });

  it("keeps Edit but hides publish and schedule for a disabled provider draft", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection({ provider: "tiktok" })]}
        posts={[
          buildPost({
            id: "post-tiktok-draft",
            provider: "tiktok",
            text: "Caption only",
            media: [],
            canPublishNow: false,
          }),
        ]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Drafts");
    await openRowMenu(user, "post-tiktok-draft");
    expect(
      screen.queryByRole("menuitem", { name: "Publish now" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Edit" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "Schedule" })).toBeNull();
  });

  it.each(["tiktok"] as const)(
    "keeps failed %s history visible without retry, schedule, or duplicate actions",
    async (provider) => {
      const user = userEvent.setup();
      const failed = buildPost({
        ...FAILED_POST,
        provider,
        lastAttempt: {
          attempt: 1,
          trigger: "scheduler",
          outcome: "failed_permanent",
          providerOutcome: null,
          finishedAt: null,
          errorKind: `provider_coming_soon:${provider}`,
        },
      });
      render(
        <ProjectSocialPosts
          connections={[buildConnection({ provider })]}
          posts={[failed]}
          projectId={PROJECT_ID}
        />,
      );
      await openTab(user, "Needs attention");
      expect(
        screen.getByText(
          `${socialPostProviderLabel(provider)} is coming soon. Available now: ${createTestFormatter().list(SOCIAL_PUBLIC_PROVIDERS.map(socialPostProviderLabel), { type: "conjunction" })}.`,
        ),
      ).toBeVisible();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Retry selected" }),
      ).toBeNull();
      await openRowMenu(user, failed.id);
      for (const name of ["Post now", "Reschedule", "Duplicate as draft"]) {
        expect(screen.queryByRole("menuitem", { name })).toBeNull();
      }
      expect(screen.getByRole("menuitem", { name: "Dismiss" })).toBeVisible();
      expect(publishProjectSocialPost).not.toHaveBeenCalled();
      expect(duplicateProjectSocialPost).not.toHaveBeenCalled();
      expect(scheduleProjectSocialPost).not.toHaveBeenCalled();
    },
  );

  it("toasts and refreshes when publishing hits a revision conflict", async () => {
    const user = userEvent.setup();
    vi.mocked(publishProjectSocialPost).mockResolvedValue({
      ok: false,
      error: {
        code: "BAD_INPUT",
        kind: CORE_API_ERROR_KINDS.SOCIAL_POST_REVISION_CONFLICT,
        message: "Conflict copy can change freely",
      },
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[buildPost()]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Drafts");
    await openRowMenu(user, "post-draft");
    await user.click(screen.getByRole("menuitem", { name: "Post now" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Post now",
      }),
    );

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledWith(
        "This post was changed elsewhere. Reloading the latest version.",
      );
    });
    expect(refreshMock).toHaveBeenCalledOnce();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("refreshes a managed published post from its preview and keeps metrics on failure", async () => {
    const next = {
      ...PUBLISHED_POST,
      statistics: {
        metrics: {
          views: 7,
          impressions: null,
          likes: 0,
          comments: null,
          shares: null,
          saves: null,
        },
        fetchedAt: new Date("2026-10-08T08:00:00Z"),
        refreshAttemptedAt: new Date("2026-10-08T08:00:00Z"),
        error: null,
      },
    };
    vi.mocked(refreshProjectSocialPostStatistics)
      .mockResolvedValueOnce({ ok: true, value: next })
      .mockResolvedValueOnce({
        ok: false,
        error: { code: "BAD_INPUT", message: "Denied" },
      });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[PUBLISHED_POST]}
        projectId={PROJECT_ID}
        selectedPostId={PUBLISHED_POST.id}
      />,
    );
    const dialog = screen.getByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Refresh statistics" }),
    );
    expect(await within(dialog).findByText("7")).toBeVisible();
    expect(refreshProjectSocialPostStatistics).toHaveBeenCalledWith({
      projectId: PUBLISHED_POST.projectId,
      postId: PUBLISHED_POST.id,
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Refresh statistics" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Previous results are retained",
    );
    expect(within(dialog).getByText("7")).toBeVisible();
  });

  it("opens a linked published post in the preview with its external link", () => {
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[PUBLISHED_POST]}
        projectId={PROJECT_ID}
        selectedPostId="post-published"
      />,
    );
    const dialog = screen.getByRole("dialog");
    expect(screen.queryByText("Selected post")).not.toBeInTheDocument();
    expect(
      within(dialog).getByRole("link", { name: "View post" }),
    ).toHaveAttribute("href", "https://x.com/sokosumi/status/1234567890");
    expect(
      within(dialog).getByRole("button", { name: /^Post actions/ }),
    ).toBeVisible();
  });

  it("duplicates a published post into a draft and switches to Drafts", async () => {
    const user = userEvent.setup();
    const draft = buildPost({
      id: "post-copy",
      text: PUBLISHED_POST.text,
      canEdit: true,
      canSchedule: true,
      canCancel: true,
      canPublishNow: true,
      canDuplicate: false,
    });
    vi.mocked(duplicateProjectSocialPost).mockResolvedValue({
      ok: true,
      value: draft,
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[PUBLISHED_POST]}
        projectId={PROJECT_ID}
        selectedPostId="post-published"
      />,
    );

    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: /^Post actions/,
      }),
    );
    await user.click(
      screen.getByRole("menuitem", { name: "Duplicate as draft" }),
    );

    await waitFor(() => {
      expect(duplicateProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        postId: "post-published",
      });
    });
    expect(toastSuccessMock).toHaveBeenCalledWith("Draft created.");
    expect(getTab("Drafts")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("social-post-post-copy")).toBeVisible();
    expect(
      within(screen.getByTestId("social-post-post-copy")).getByText(
        "Published text",
      ),
    ).toBeVisible();
  });

  it("duplicates a failed post from Needs attention", async () => {
    const user = userEvent.setup();
    vi.mocked(duplicateProjectSocialPost).mockResolvedValue({
      ok: true,
      value: buildPost({
        id: "post-failed-copy",
        text: FAILED_POST.text,
      }),
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[FAILED_POST]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Needs attention");
    await openRowMenu(user, "post-failed");
    await user.click(
      screen.getByRole("menuitem", { name: "Duplicate as draft" }),
    );

    await waitFor(() => {
      expect(duplicateProjectSocialPost).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        postId: "post-failed",
      });
    });
    expect(toastSuccessMock).toHaveBeenCalledWith("Draft created.");
    expect(getTab("Drafts")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("social-post-post-failed-copy")).toBeVisible();
  });

  it("shows a PUBLISHING post a link names without actions", () => {
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[PUBLISHING_POST]}
        projectId={PROJECT_ID}
        selectedPostId={PUBLISHING_POST.id}
      />,
    );

    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).queryByRole("button", { name: /^Post actions/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("social-posts-selected"),
    ).not.toBeInTheDocument();
  });

  it("orders Needs attention by latest change and leaves canceled posts out", async () => {
    const user = userEvent.setup();
    const canceled = buildPost({
      id: "post-canceled",
      status: "CANCELED",
      canceledAt: new Date("2026-09-05T10:00:00.000Z"),
      updatedAt: new Date("2026-09-05T10:00:00.000Z"),
      canEdit: false,
      canSchedule: false,
      canPublishNow: false,
    });
    const failed = {
      ...FAILED_POST,
      updatedAt: new Date("2026-09-10T10:05:00.000Z"),
    };
    const missed = {
      ...FAILED_POST,
      id: "post-missed",
      status: "MISSED" as const,
      updatedAt: new Date("2026-09-12T10:00:00.000Z"),
    };
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[PUBLISHED_POST, canceled, failed, missed]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Needs attention");
    const attention = screen.getByTestId("social-posts-section-attention");
    const rows = within(attention).getAllByRole("listitem");
    expect(rows.map((row) => row.getAttribute("data-testid"))).toEqual([
      "social-post-post-missed",
      "social-post-post-failed",
    ]);
    expect(
      screen.queryByTestId("social-post-post-canceled"),
    ).not.toBeInTheDocument();
  });

  it("toasts when a link names a post that is gone", async () => {
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[buildPost()]}
        projectId={PROJECT_ID}
        requestedPostId="post-gone"
      />,
    );

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith("Couldn't open this post.", {
        duration: Infinity,
        closeButton: true,
      }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not replay the missing-post toast on Activity reveal", async () => {
    const connections = [buildConnection()];
    const posts = [buildPost()];

    const { rerender } = render(
      <Activity mode="visible">
        <ProjectSocialPosts
          connections={connections}
          posts={posts}
          projectId={PROJECT_ID}
          requestedPostId="post-gone"
        />
      </Activity>,
    );

    await waitFor(() => expect(toastErrorMock).toHaveBeenCalledTimes(1));

    rerender(
      <Activity mode="hidden">
        <ProjectSocialPosts
          connections={connections}
          posts={posts}
          projectId={PROJECT_ID}
          requestedPostId="post-gone"
        />
      </Activity>,
    );
    rerender(
      <Activity mode="visible">
        <ProjectSocialPosts
          connections={connections}
          posts={posts}
          projectId={PROJECT_ID}
          requestedPostId="post-gone"
        />
      </Activity>,
    );

    expect(toastErrorMock).toHaveBeenCalledTimes(1);

    rerender(
      <Activity mode="visible">
        <ProjectSocialPosts
          connections={connections}
          posts={posts}
          projectId={PROJECT_ID}
          requestedPostId="post-gone-2"
        />
      </Activity>,
    );

    await waitFor(() => expect(toastErrorMock).toHaveBeenCalledTimes(2));

    rerender(
      <Activity mode="visible">
        <ProjectSocialPosts
          connections={connections}
          posts={posts}
          projectId={PROJECT_ID}
        />
      </Activity>,
    );
    rerender(
      <Activity mode="visible">
        <ProjectSocialPosts
          connections={connections}
          posts={posts}
          projectId={PROJECT_ID}
          requestedPostId="post-gone-2"
        />
      </Activity>,
    );

    await waitFor(() => expect(toastErrorMock).toHaveBeenCalledTimes(3));
  });

  it("does not toast when the named post is present", () => {
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[buildPost()]}
        projectId={PROJECT_ID}
        requestedPostId="post-draft"
        selectedPostId="post-draft"
      />,
    );

    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeVisible();
  });

  it("opens the linked draft in a preview", () => {
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[buildPost(), SCHEDULED_POST]}
        projectId={PROJECT_ID}
        selectedPostId="post-draft"
      />,
    );
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(
      screen.queryByTestId("social-posts-selected"),
    ).not.toBeInTheDocument();
  });

  it("loads more drafts without replacing the listed ones", async () => {
    const user = userEvent.setup();
    vi.mocked(loadMoreSocialPosts).mockResolvedValue({
      posts: [buildPost({ id: "older", text: "Older draft" })],
      nextCursor: null,
    });
    render(
      <ProjectSocialPosts
        projectId={PROJECT_ID}
        connections={[buildConnection()]}
        posts={[buildPost(), SCHEDULED_POST]}
        nextCursors={{ drafts: "drafts-cursor" }}
      />,
    );
    // More drafts wait on the server, so the count says so.
    expect(getTab("Drafts")).toHaveTextContent("Drafts 1+");

    await openTab(user, "Drafts");
    expect(screen.getByRole("button", { name: "Load more" })).toHaveClass(
      "h-11",
      "md:h-8",
    );
    await user.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(screen.getByText("Older draft")).toBeVisible());
    expect(loadMoreSocialPosts).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      section: "drafts",
      cursor: "drafts-cursor",
    });
    expect(screen.getByTestId("social-post-post-draft")).toBeVisible();
    expect(getTab("Drafts")).toHaveTextContent("Drafts 2");
    expect(
      screen.queryByRole("button", { name: "Load more" }),
    ).not.toBeInTheDocument();
  });

  it("shows an inline error and retries when loading more fails", async () => {
    const user = userEvent.setup();
    vi.mocked(loadMoreSocialPosts)
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({
        posts: [buildPost({ id: "older", text: "Older draft" })],
        nextCursor: null,
      });
    render(
      <ProjectSocialPosts
        projectId={PROJECT_ID}
        connections={[buildConnection()]}
        posts={[buildPost()]}
        nextCursors={{ drafts: "drafts-cursor" }}
      />,
    );

    await openTab(user, "Drafts");
    await user.click(screen.getByRole("button", { name: "Load more" }));

    expect(
      await screen.findByTestId("social-load-more-error"),
    ).toHaveTextContent("Couldn't load more.");
    expect(toastErrorMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(screen.getByText("Older draft")).toBeVisible());
    expect(
      screen.queryByTestId("social-load-more-error"),
    ).not.toBeInTheDocument();
  });

  it.each([
    {
      name: "names an offline Load more",
      online: false,
      error: new Error("Failed to fetch"),
      copy: "You're offline.",
    },
    {
      name: "names a timed-out Load more",
      online: true,
      error: Object.assign(new Error("The operation timed out."), {
        name: "TimeoutError",
      }),
      copy: "Timed out.",
    },
  ])("$name", async ({ online, error, copy }) => {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: online,
    });
    vi.mocked(loadMoreSocialPosts).mockRejectedValueOnce(error);
    render(
      <ProjectSocialPosts
        projectId={PROJECT_ID}
        connections={[buildConnection()]}
        posts={[buildPost()]}
        nextCursors={{ drafts: "drafts-cursor" }}
      />,
    );

    const user = userEvent.setup();
    await openTab(user, "Drafts");
    await user.click(screen.getByRole("button", { name: "Load more" }));

    expect(
      await screen.findByTestId("social-load-more-error"),
    ).toHaveTextContent(copy);
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it("keeps Load more labeled and shows row skeletons while the next page loads", async () => {
    const user = userEvent.setup();
    let finish!: (value: {
      posts: SocialPost[];
      nextCursor: string | null;
    }) => void;
    vi.mocked(loadMoreSocialPosts).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(
      <ProjectSocialPosts
        projectId={PROJECT_ID}
        connections={[buildConnection()]}
        posts={[buildPost()]}
        nextCursors={{ drafts: "drafts-cursor" }}
      />,
    );

    await openTab(user, "Drafts");
    await user.click(screen.getByRole("button", { name: "Load more" }));

    expect(screen.getByRole("button", { name: "Load more" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("social-post-row-skeleton")).toHaveLength(2);

    finish({
      posts: [buildPost({ id: "older", text: "Older draft" })],
      nextCursor: null,
    });
    await waitFor(() => expect(screen.getByText("Older draft")).toBeVisible());
    expect(
      screen.queryByTestId("social-post-row-skeleton"),
    ).not.toBeInTheDocument();
  });

  it("closes a conflicted editor and uses the refreshed revision when reopened", async () => {
    const user = userEvent.setup();
    const original = buildPost({ revision: 4 });
    vi.mocked(updateProjectSocialPost).mockResolvedValueOnce({
      ok: false,
      error: {
        code: "BAD_INPUT",
        kind: CORE_API_ERROR_KINDS.SOCIAL_POST_REVISION_CONFLICT,
        message: "Conflict copy can change freely",
      },
    });
    const { rerender } = render(
      <ProjectSocialPosts
        projectId={PROJECT_ID}
        connections={[buildConnection()]}
        posts={[original]}
      />,
    );
    await openTab(user, "Drafts");
    await openRowMenu(user, original.id);
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(refreshMock).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const refreshed = { ...original, revision: 5 };
    rerender(
      <ProjectSocialPosts
        projectId={PROJECT_ID}
        connections={[buildConnection()]}
        posts={[refreshed]}
      />,
    );
    vi.mocked(updateProjectSocialPost).mockResolvedValueOnce({
      ok: true,
      value: { ...refreshed, revision: 6 },
    });
    await openRowMenu(user, original.id);
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() =>
      expect(updateProjectSocialPost).toHaveBeenLastCalledWith(
        expect.objectContaining({ revision: 5 }),
      ),
    );
  });

  it("renders the complete post text without a line clamp", () => {
    render(
      <ProjectSocialPosts
        connections={[]}
        posts={[SCHEDULED_POST]}
        projectId={PROJECT_ID}
        selectedPostId="post-scheduled"
      />,
    );

    expect(screen.getByText("Scheduled text")).not.toHaveClass("line-clamp-2");
  });

  it("offers only times after the shared schedule lead time", async () => {
    freezeClock(new Date(2026, 8, 24, 10, 0, 15));
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Pick a time" }),
    );

    const times = screen.getByRole("listbox", { name: "Times" });
    const option = (hour: number, minute: number) =>
      within(times)
        .getAllByRole("option")
        .find(
          (candidate) =>
            candidate.textContent ===
            createTestFormatter().dateTime(
              new Date(2026, 8, 24, hour, minute),
              "time",
            ),
        );
    expect(option(10, 0)).toBeDisabled();
    expect(option(10, 15)).toBeEnabled();
  });

  it("names the viewer's time zone and the time a post goes out", async () => {
    freezeClock();
    const user = userEvent.setup();
    const zone = formatTimezoneLabel(
      Intl.DateTimeFormat().resolvedOptions().timeZone,
      "en",
      NOW,
    );
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    const line = within(dialog).getByTestId("social-post-timezone");
    expect(line).toHaveTextContent(`Times are in your time zone, ${zone}.`);

    await pickInAnHour(user, dialog);
    expect(line).toHaveTextContent(
      `Goes out ${createTestFormatter().dateTime(IN_AN_HOUR, "dateTimeWithYear")} · ${formatTimezoneLabel(Intl.DateTimeFormat().resolvedOptions().timeZone, "en", IN_AN_HOUR)}`,
    );
  });

  it("shows a post's own time zone when it differs from the viewer's", async () => {
    const user = userEvent.setup();
    const otherZone =
      Intl.DateTimeFormat().resolvedOptions().timeZone === "Asia/Tokyo"
        ? "Europe/Berlin"
        : "Asia/Tokyo";
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[{ ...SCHEDULED_POST, timezone: otherZone }]}
        projectId={PROJECT_ID}
        selectedPostId="post-scheduled"
      />,
    );

    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: /^Reschedule/,
      }),
    );
    expect(
      within(screen.getByRole("dialog")).getByTestId("social-post-timezone"),
    ).toHaveTextContent(
      `· ${formatTimezoneLabel(otherZone, "en", SCHEDULED_POST.scheduledAt ?? new Date())}`,
    );
  });

  it("uses the scheduled season for the composer's Goes out label", async () => {
    freezeClock(new Date("2026-01-15T12:00:00Z"));
    const resolved = new Intl.DateTimeFormat().resolvedOptions();
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
      ...resolved,
      timeZone: "Europe/Prague",
    });
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          {
            ...SCHEDULED_POST,
            timezone: "Europe/Prague",
            scheduledAt: new Date("2026-10-05T12:00:00Z"),
          },
        ]}
        projectId={PROJECT_ID}
        selectedPostId="post-scheduled"
      />,
    );
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: /^Reschedule/,
      }),
    );
    const label = within(screen.getByRole("dialog")).getByTestId(
      "social-post-timezone",
    );
    expect(label).toHaveTextContent(
      /Goes out .* · Central European Summer Time \(Prague\)$/,
    );
    expect(label).not.toHaveTextContent("Standard Time");
  });

  it("schedules from the date and time pickers", async () => {
    freezeClock();
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Text"), "Picked");
    await user.click(within(dialog).getByRole("button", { name: /^Tomorrow/ }));
    await user.click(within(dialog).getByRole("button", { name: /^Time:/ }));
    const times = screen.getByRole("listbox", { name: "Times" });
    const twoThirty = createTestFormatter().dateTime(
      new Date(2026, 8, 21, 14, 30),
      "time",
    );
    await user.click(within(times).getByRole("option", { name: twoThirty }));
    await user.click(within(dialog).getByRole("button", { name: /^Schedule/ }));

    await waitFor(() => {
      expect(createProjectSocialPost).toHaveBeenCalledWith(
        expect.objectContaining({
          scheduledAt: new Date(2026, 8, 21, 14, 30).toISOString(),
        }),
      );
    });
  });

  it("routes rejected authentication through the sign-in toast", async () => {
    const user = userEvent.setup();
    const authError = new Error("User is not authenticated") as Error & {
      digest: string;
    };
    authError.name = "UnAuthenticatedError";
    authError.digest = "UNAUTHENTICATED";
    vi.mocked(createProjectSocialPost).mockRejectedValue(authError);
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Text"), "Fresh");
    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith(
        "Please log in to continue.",
        expect.objectContaining({ action: expect.any(Object) }),
      ),
    );
    const toastOptions = toastErrorMock.mock.calls.at(-1)?.[1] as {
      action: { onClick: () => void };
    };
    toastOptions.action.onClick();
    expect(pushMock).toHaveBeenCalledWith("/signin");
  });

  it("shows the fallback error when canceling rejects", async () => {
    const user = userEvent.setup();
    vi.mocked(cancelProjectSocialPost).mockRejectedValue(
      new Error("network down"),
    );
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[SCHEDULED_POST]}
        projectId={PROJECT_ID}
        selectedPostId="post-scheduled"
      />,
    );

    await openRowMenu(user, "post-scheduled");
    await user.click(screen.getByRole("menuitem", { name: "Cancel post" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Cancel post",
      }),
    );

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith(
        "Something went wrong. Try again.",
      ),
    );
  });

  it("shows the fallback error when saving a draft rejects", async () => {
    const user = userEvent.setup();
    vi.mocked(createProjectSocialPost).mockRejectedValue(
      new Error("network down"),
    );
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Text"), "Fresh");
    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith(
        "Something went wrong. Try again.",
      ),
    );
    expect(screen.getByRole("dialog")).toBeVisible();
  });

  it("toasts an offline message when saving a draft while disconnected", async () => {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: false,
    });
    const user = userEvent.setup();
    vi.mocked(createProjectSocialPost).mockRejectedValue(
      new Error("Failed to fetch"),
    );
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Text"), "Fresh");
    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith("You're offline. Try again."),
    );
  });

  it("toasts a timeout when canceling takes too long", async () => {
    const user = userEvent.setup();
    const timeout = new Error("The operation timed out");
    timeout.name = "TimeoutError";
    vi.mocked(cancelProjectSocialPost).mockRejectedValue(timeout);
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[SCHEDULED_POST]}
        projectId={PROJECT_ID}
        selectedPostId="post-scheduled"
      />,
    );

    await openRowMenu(user, "post-scheduled");
    await user.click(screen.getByRole("menuitem", { name: "Cancel post" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Cancel post",
      }),
    );

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith("Timed out. Try again."),
    );
  });

  it("shows the fallback error when scheduling rejects", async () => {
    freezeClock();
    const user = userEvent.setup();
    vi.mocked(createProjectSocialPost).mockRejectedValue(
      new Error("network down"),
    );
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );

    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Text"), "Scheduled text");
    await pickInAnHour(user, dialog);
    await user.click(within(dialog).getByRole("button", { name: /^Schedule/ }));

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith(
        "Something went wrong. Try again.",
      ),
    );
  });

  it("localizes a revoked scheduling authorization failure", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          buildPost({
            ...FAILED_POST,
            lastError: "Internal authorization failure text",
            lastAttempt: {
              ...FAILED_POST.lastAttempt!,
              outcome: "authorization_revoked",
            },
          }),
        ]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Needs attention");
    const row = screen.getByTestId("social-post-post-failed");
    expect(
      within(row).getByText(
        "Coworker scheduling access was revoked. Reschedule this post to publish it.",
      ),
    ).toBeVisible();
    expect(
      within(row).queryByText("Internal authorization failure text"),
    ).not.toBeInTheDocument();
  });

  it("names a rate-limited failure instead of the raw lastError", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[
          buildPost({
            ...FAILED_POST,
            lastError: "X rejected the post (429 too many requests)",
            lastAttempt: {
              ...FAILED_POST.lastAttempt!,
              errorKind: "rate_limited",
              outcome: "failed_transient",
            },
          }),
        ]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Needs attention");
    const row = screen.getByTestId("social-post-post-failed");
    expect(
      within(row).getByText("Rate limited. Try again later."),
    ).toBeVisible();
    expect(
      within(row).queryByText("X rejected the post (429 too many requests)"),
    ).not.toBeInTheDocument();
  });

  it.each([
    "DRAFT",
    "NEEDS_APPROVAL",
    "PUBLISHING",
    "FAILED",
    "MISSED",
  ] as const)(
    "keeps the thread count compact beside status in the %s list",
    async (status) => {
      const user = userEvent.setup();
      const post = buildThread({ status });
      render(
        <ProjectSocialPosts
          connections={[buildConnection()]}
          posts={[post]}
          projectId={PROJECT_ID}
        />,
      );
      if (status === "FAILED" || status === "MISSED") {
        await openTab(user, "Needs attention");
      }
      const row = screen.getByTestId(`social-post-${post.id}`);
      const badge = within(row).getByTestId("social-post-thread-count");
      expect(badge).toHaveTextContent("1/3");
      expect(badge).toHaveAttribute("data-slot", "badge");
      expect(badge).toHaveClass("w-fit", "shrink-0");
      expect(badge.parentElement).toHaveClass("flex", "items-center");
      expect(badge.parentElement).not.toBe(row);
      if (status !== "DRAFT") {
        const statusBadge = within(row).getByTestId(
          `social-post-status-${status}`,
        );
        expect(badge.parentElement).toBe(statusBadge.parentElement);
        expect(badge.previousElementSibling).toBe(statusBadge);
      }
    },
  );

  it("adds, reorders and removes thread parts, keeping each part's media in the saved payload", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );
    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Text"), {
      target: { value: "Opener" },
    });
    expect(
      within(dialog).getByRole("textbox", { name: "Text" }),
    ).toHaveAccessibleDescription(`6 / ${SOCIAL_POST_TEXT_LIMITS.x}`);
    await user.click(
      within(dialog).getByRole("button", { name: "Add to thread" }),
    );
    expect(
      within(dialog).getByText("Part 2 is empty. Add text or media."),
    ).toBeVisible();
    expect(
      within(dialog).getByRole("button", { name: "Save draft" }),
    ).toBeDisabled();
    const reply = within(dialog).getByRole("textbox", { name: "Part 2 text" });
    expect(reply).toHaveAttribute("aria-label", "Part 2 text");
    expect(reply).toHaveAccessibleDescription(
      `0 / ${SOCIAL_POST_TEXT_LIMITS.x} Part 2 is empty. Add text or media.`,
    );
    fireEvent.change(reply, { target: { value: "Second" } });
    expect(reply).toHaveAccessibleDescription(
      `6 / ${SOCIAL_POST_TEXT_LIMITS.x}`,
    );
    const part2 = within(dialog).getByRole("region", { name: "Part 2" });
    await user.click(
      within(part2).getByRole("button", { name: "Add from Drive" }),
    );
    await user.click(screen.getByRole("button", { name: "pick launch.png" }));
    await user.click(
      within(dialog).getByRole("button", { name: "Add to thread" }),
    );
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: "Part 3 text" }),
      { target: { value: "Third" } },
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Move part 2 down" }),
    );
    expect(
      within(dialog).getByRole("textbox", { name: "Part 2 text" }),
    ).toHaveValue("Third");
    expect(
      within(dialog).getByRole("textbox", { name: "Part 2 text" }),
    ).toHaveAccessibleDescription(`5 / ${SOCIAL_POST_TEXT_LIMITS.x}`);
    expect(
      within(dialog).getByRole("textbox", { name: "Part 3 text" }),
    ).toHaveValue("Second");
    expect(
      within(dialog).getByRole("textbox", { name: "Part 3 text" }),
    ).toHaveAccessibleDescription(`6 / ${SOCIAL_POST_TEXT_LIMITS.x}`);
    expect(
      within(within(dialog).getByRole("region", { name: "Part 3" })).getByRole(
        "button",
        { name: "Remove launch.png" },
      ),
    ).toBeVisible();
    await user.click(
      within(dialog).getByRole("button", { name: "Move part 3 up" }),
    );
    expect(
      within(dialog).getByRole("textbox", { name: "Part 2 text" }),
    ).toHaveValue("Second");
    await user.click(
      within(dialog).getByRole("button", { name: "Remove part 3" }),
    );
    expect(
      within(dialog).queryByRole("textbox", { name: "Part 3 text" }),
    ).not.toBeInTheDocument();
    expect(within(dialog).getByText("1/2")).toBeVisible();
    expect(within(dialog).getAllByTestId("social-post-x-preview")).toHaveLength(
      2,
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );
    expect(createProjectSocialPost).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "Opener",
        threadParts: [{ text: "Second", media: [IMAGE_REF] }],
      }),
    );
  });

  it("uses the main counter's limit for each part and names an over-limit reply", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );
    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Text"), {
      target: { value: "Opener" },
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Add to thread" }),
    );
    const textarea = within(dialog).getByLabelText("Part 2", {
      selector: "textarea",
    });
    fireEvent.change(textarea, {
      target: { value: "x".repeat(SOCIAL_POST_TEXT_LIMITS.x + 1) },
    });
    const part = within(dialog).getByRole("region", { name: "Part 2" });
    expect(
      within(part).getByTestId("social-post-character-count"),
    ).toHaveTextContent(
      `${SOCIAL_POST_TEXT_LIMITS.x + 1} / ${SOCIAL_POST_TEXT_LIMITS.x}`,
    );
    expect(within(part).getByText("Part 2 is over the limit.")).toBeVisible();
    expect(textarea).toHaveAccessibleName("Part 2 text");
    expect(textarea).toHaveAccessibleDescription(
      `${SOCIAL_POST_TEXT_LIMITS.x + 1} / ${SOCIAL_POST_TEXT_LIMITS.x} Part 2 is over the limit.`,
    );
    expect(textarea).toHaveAttribute("aria-invalid", "true");
    expect(
      within(dialog).getByRole("button", { name: "Save draft" }),
    ).toBeDisabled();
    fireEvent.change(textarea, {
      target: { value: "x".repeat(SOCIAL_POST_TEXT_LIMITS.x) },
    });
    expect(
      within(part).queryByText("Part 2 is over the limit."),
    ).not.toBeInTheDocument();
    expect(textarea).toHaveAccessibleDescription(
      `${SOCIAL_POST_TEXT_LIMITS.x} / ${SOCIAL_POST_TEXT_LIMITS.x}`,
    );
    expect(
      within(dialog).getByRole("button", { name: "Save draft" }),
    ).toBeEnabled();
  });

  it("counts each part with weighted X length and the Premium tier limit", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection({ subscriptionType: "Premium" })]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );
    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Text"), {
      target: { value: "Opener" },
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Add to thread" }),
    );
    const textarea = within(dialog).getByLabelText("Part 2", {
      selector: "textarea",
    });
    fireEvent.change(textarea, { target: { value: "界".repeat(1000) } });
    const part = within(dialog).getByRole("region", { name: "Part 2" });
    expect(
      within(part).getByTestId("social-post-character-count"),
    ).toHaveTextContent("2000 / 25000");
    expect(
      within(part).queryByText("Part 2 is over the limit."),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Save draft" }),
    ).toBeEnabled();
  });

  it("rejects a part over 280 weighted characters without Premium", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );
    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Text"), {
      target: { value: "Opener" },
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Add to thread" }),
    );
    fireEvent.change(
      within(dialog).getByLabelText("Part 2", { selector: "textarea" }),
      { target: { value: "界".repeat(141) } },
    );
    const part = within(dialog).getByRole("region", { name: "Part 2" });
    expect(
      within(part).getByTestId("social-post-character-count"),
    ).toHaveTextContent("282 / 280");
    expect(within(part).getByText("Part 2 is over the limit.")).toBeVisible();
    expect(
      within(dialog).getByRole("button", { name: "Save draft" }),
    ).toBeDisabled();
  });

  it("blocks mixed X and non-X selections while a thread has extra parts", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[
          buildConnection(),
          buildConnection({ id: "linkedin", provider: "linkedin" }),
        ]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );
    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    const accounts = within(dialog).getByTestId("social-post-accounts");
    const linkedin = within(accounts).getByRole("button", { name: /LinkedIn/ });
    if (linkedin.getAttribute("aria-pressed") === "true")
      await user.click(linkedin);
    await user.click(
      within(dialog).getByRole("button", { name: "Add to thread" }),
    );
    fireEvent.change(within(dialog).getByLabelText("Text"), {
      target: { value: "Opener" },
    });
    fireEvent.change(
      within(dialog).getByLabelText("Part 2", { selector: "textarea" }),
      { target: { value: "Second" } },
    );
    await user.click(linkedin);
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      enMessages.App.Projects.SocialPosts.thread.onlyX,
    );
    expect(
      within(dialog).getByRole("button", { name: "Save draft" }),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: "Post now" }),
    ).toBeDisabled();
    expect(createProjectSocialPost).not.toHaveBeenCalled();
  });

  it("limits a thread to 25 total parts with an inline explanation", async () => {
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );
    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    const add = within(dialog).getByRole("button", { name: "Add to thread" });
    for (let index = 0; index < 24; index++) fireEvent.click(add);
    expect(add).toBeDisabled();
    expect(
      within(dialog).getByText("Threads can have up to 25 parts."),
    ).toBeVisible();
    expect(
      within(dialog).getAllByRole("region", { name: /^Part \d+$/ }),
    ).toHaveLength(24);
  });

  it("schedules a new thread with all ordered parts", async () => {
    freezeClock();
    const user = userEvent.setup();
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );
    await user.click(screen.getByRole("button", { name: "New post" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Text"), {
      target: { value: "Opener" },
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Add to thread" }),
    );
    fireEvent.change(
      within(dialog).getByLabelText("Part 2", { selector: "textarea" }),
      { target: { value: "Second" } },
    );
    await pickInAnHour(user, dialog);
    await user.click(
      within(dialog).getByRole("button", { name: /^Schedule for/ }),
    );
    expect(createProjectSocialPost).toHaveBeenCalledWith(
      expect.objectContaining({
        threadParts: [{ text: "Second", media: [] }],
        scheduledAt: IN_AN_HOUR.toISOString(),
      }),
    );
  });

  it.each(["DRAFT", "SCHEDULED"] as const)(
    "reopens a %s thread and saves edited parts",
    async (status) => {
      freezeClock();
      const user = userEvent.setup();
      const post = buildThread({
        status,
        scheduledAt: status === "SCHEDULED" ? IN_AN_HOUR : null,
        socialConnection: status === "SCHEDULED" ? buildConnection() : null,
      });
      render(
        <ProjectSocialPosts
          connections={[buildConnection()]}
          posts={[post]}
          projectId={PROJECT_ID}
          selectedPostId={post.id}
        />,
      );
      const preview = screen.getByRole("dialog");
      expect(
        within(preview).getAllByTestId("social-post-x-preview"),
      ).toHaveLength(3);
      await user.click(within(preview).getByRole("button", { name: "Edit" }));
      const composer = screen.getByRole("dialog");
      expect(
        within(composer).getByLabelText("Part 2", { selector: "textarea" }),
      ).toHaveValue("Second part");
      fireEvent.change(
        within(composer).getByLabelText("Part 3", { selector: "textarea" }),
        { target: { value: "Edited third" } },
      );
      await user.click(
        within(composer).getByRole("button", {
          name: status === "DRAFT" ? "Save draft" : /^Reschedule for/,
        }),
      );
      expect(updateProjectSocialPost).toHaveBeenCalledWith(
        expect.objectContaining({
          threadParts: [
            { text: "Second part", media: [] },
            { text: "Edited third", media: [] },
          ],
        }),
      );
    },
  );

  it("keeps Needs approval visible on a thread and Approve as its main action", async () => {
    const user = userEvent.setup();
    const post = buildThread({
      status: "NEEDS_APPROVAL",
      canApprove: true,
      canPublishNow: false,
    });
    vi.mocked(approveProjectSocialPost).mockResolvedValue({
      ok: true,
      value: { ...post, status: "DRAFT", canApprove: false },
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[post]}
        projectId={PROJECT_ID}
      />,
    );
    const row = screen.getByTestId(`social-post-${post.id}`);
    expect(within(row).getByText("Needs approval")).toBeVisible();
    expect(within(row).getByRole("button", { name: "Approve" })).toHaveClass(
      "bg-primary",
    );
    await user.click(within(row).getByRole("button", { name: "Approve" }));
    expect(approveProjectSocialPost).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      postId: post.id,
      revision: post.revision,
    });
  });

  it("shows partial progress, links confirmed parts, and retries only through the existing publish action", async () => {
    const user = userEvent.setup();
    const post = buildThread({
      status: "FAILED",
      canEdit: false,
      canSchedule: false,
      publishedExternalId: "head",
      publishedThreadPartCount: 2,
      partiallyPublished: true,
      failedThreadPartPosition: 3,
      lastError: "X rejected part 3",
    });
    post.threadParts[0].externalPostId = "second";
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[post]}
        projectId={PROJECT_ID}
        selectedPostId={post.id}
      />,
    );
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("status")).toHaveTextContent(
      "Partly posted: 2 of 3 parts posted. Part 3 failed.",
    );
    expect(within(dialog).getByText("X rejected part 3")).toBeVisible();
    expect(
      within(dialog)
        .getAllByRole("link", { name: /View part/ })
        .map((link) => link.getAttribute("href")),
    ).toEqual([
      "https://x.com/i/web/status/head",
      "https://x.com/i/web/status/second",
    ]);
    await user.click(
      within(dialog).getByRole("button", { name: "Retry remaining parts" }),
    );
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Retry remaining parts",
      }),
    );
    expect(publishProjectSocialPost).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      postId: post.id,
      revision: post.revision,
    });
  });

  it("requires explicit not-posted confirmation before resuming an uncertain thread", async () => {
    const user = userEvent.setup();
    const post = buildThread({
      status: "FAILED",
      publishingThreadPartPosition: 2,
      canEdit: false,
      canSchedule: false,
      canPublishNow: false,
      lastError: "Unknown outcome",
    });
    const resumed = {
      ...post,
      revision: 4,
      publishingThreadPartPosition: null,
      canPublishNow: true,
    };
    vi.mocked(resumeProjectSocialPostThread).mockResolvedValue({
      ok: true,
      value: resumed,
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[post]}
        projectId={PROJECT_ID}
        selectedPostId={post.id}
      />,
    );
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByText(/We couldn’t confirm whether part 2 was posted/),
    ).toBeVisible();
    expect(publishProjectSocialPost).not.toHaveBeenCalled();
    expect(
      within(dialog).queryByRole("button", { name: "Retry remaining parts" }),
    ).not.toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", {
        name: "It was not posted, continue",
      }),
    );
    expect(resumeProjectSocialPostThread).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      postId: post.id,
      revision: post.revision,
      confirmedNotPosted: true,
    });
    expect(publishProjectSocialPost).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      postId: post.id,
      revision: 4,
    });
  });

  it("shows duplicate thread parts and their approval requirement", async () => {
    const user = userEvent.setup();
    const quote: Pick<SocialPost, "quotedPostId" | "quotedPost"> = {
      quotedPostId: "original-post",
      quotedPost: {
        id: "original-post",
        provider: "x",
        status: "PUBLISHED",
        scheduledAt: null,
        timezone: null,
        publishedExternalId: "x-original",
        publishedUrl: null,
        account: null,
        text: "The post being quoted",
        media: [],
      },
    };
    const source = buildThread({
      ...FAILED_POST,
      ...quote,
      id: "source-thread",
      canDuplicate: true,
    });
    const duplicate = buildThread({
      ...quote,
      id: "duplicate-thread",
      status: "NEEDS_APPROVAL",
      canApprove: true,
      canPublishNow: false,
    });
    vi.mocked(duplicateProjectSocialPost).mockResolvedValue({
      ok: true,
      value: duplicate,
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[source]}
        projectId={PROJECT_ID}
      />,
    );
    await openTab(user, "Needs attention");
    await openRowMenu(user, source.id);
    await user.click(
      screen.getByRole("menuitem", { name: "Duplicate as draft" }),
    );
    const row = await screen.findByTestId("social-post-duplicate-thread");
    expect(within(row).getByText("1/3")).toBeVisible();
    expect(within(row).getByText("Needs approval")).toBeVisible();
    expect(
      within(row).getByTestId("social-post-quote-badge"),
    ).toHaveTextContent("Quote");
    expect(within(row).getByRole("button", { name: "Approve" })).toBeEnabled();
    await user.click(within(row).getByRole("button", { name: /^Preview/ }));
    expect(
      within(screen.getByRole("dialog")).getAllByTestId(
        "social-post-x-preview",
      ),
    ).toHaveLength(4);
    expect(
      within(screen.getByRole("dialog")).getByTestId(
        "social-post-quoted-preview",
      ),
    ).toHaveTextContent("The post being quoted");
  });
  it("lists, searches and paginates quote candidates, then nests the selected post only in part 1", async () => {
    const user = userEvent.setup();
    const candidate = buildPost({
      id: "quote-target",
      text: "Launch source",
      status: "SCHEDULED",
      scheduledAt: IN_AN_HOUR,
      socialConnection: SCHEDULED_POST.socialConnection,
    });
    const live = buildPost({
      id: "live-target",
      status: "PUBLISHED",
      text: "Already live",
      publishedExternalId: "x-live",
    });
    vi.mocked(loadSocialPostQuoteCandidates).mockImplementation(
      async ({ search, cursor }) => ({
        posts: search || cursor ? [live] : [candidate],
        nextCursor: search || cursor ? null : "more-quotes",
      }),
    );
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[]}
        projectId={PROJECT_ID}
      />,
    );
    await user.click(screen.getByRole("button", { name: "New post" }));
    let composer = screen.getByRole("dialog");
    await user.click(
      within(composer).getByRole("button", { name: "Quote a post" }),
    );
    const picker = screen.getByRole("dialog", { name: "Quote a post" });
    expect(await within(picker).findByText("Launch source")).toBeVisible();
    expect(within(picker).getByText("Scheduled")).toBeVisible();
    expect(within(picker).getByText(/@sokosumi/)).toBeVisible();
    expect(within(picker).getByTestId("social-post-preview")).toHaveAttribute(
      "data-provider",
      "x",
    );
    await user.click(within(picker).getByRole("button", { name: "Load more" }));
    expect(await within(picker).findByText("Already live")).toBeVisible();
    expect(loadSocialPostQuoteCandidates).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: PROJECT_ID,
        cursor: "more-quotes",
        search: "",
      }),
    );
    fireEvent.change(within(picker).getByLabelText("Search posts"), {
      target: { value: "live" },
    });
    await waitFor(() =>
      expect(loadSocialPostQuoteCandidates).toHaveBeenCalledWith(
        expect.objectContaining({ search: "live" }),
      ),
    );
    await waitFor(() =>
      expect(
        within(picker).queryByText("Launch source"),
      ).not.toBeInTheDocument(),
    );
    await user.click(
      within(picker).getByRole("button", { name: "Quote this post" }),
    );
    composer = screen.getByRole("dialog");
    expect(
      within(composer).getByRole("group", { name: "Quoted post" }),
    ).toHaveTextContent("Already live");
    expect(
      within(composer).getByRole("button", { name: "Choose another post" }),
    ).toHaveFocus();
    expect(
      within(composer)
        .getByTestId("social-post-quoted-preview")
        .querySelector('[data-provider="x"]'),
    ).not.toBeNull();
    await user.click(
      within(composer).getByRole("button", { name: "X @sokosumi" }),
    );
    expect(
      within(composer).getByTestId("social-post-quoted-preview"),
    ).toBeVisible();
    await user.click(
      within(composer).getByRole("button", { name: "X @sokosumi" }),
    );
    fireEvent.change(within(composer).getByLabelText("Text"), {
      target: { value: "My take" },
    });
    expect(
      within(composer).getByRole("button", { name: "Post now" }),
    ).toBeEnabled();
    await user.click(
      within(composer).getByRole("button", { name: "Add to thread" }),
    );
    fireEvent.change(
      within(composer).getByLabelText("Part 2", { selector: "textarea" }),
      { target: { value: "Second part" } },
    );
    expect(
      within(composer).getAllByTestId("social-post-quoted-preview"),
    ).toHaveLength(1);
    expect(
      within(composer).getAllByTestId("social-post-x-preview"),
    ).toHaveLength(3);
    await user.click(
      within(composer).getByRole("button", { name: "Save draft" }),
    );
    expect(createProjectSocialPost).toHaveBeenCalledWith(
      expect.objectContaining({
        quotedPostId: "live-target",
        threadParts: [{ text: "Second part", media: [] }],
      }),
    );
  });

  it.each([0, 60_000])(
    "blocks Post now and schedules at or before an unpublished quoted post (offset %s), and removes the quote",
    async (offset) => {
      freezeClock();
      const user = userEvent.setup();
      vi.mocked(loadSocialPostQuoteCandidates).mockResolvedValue({
        posts: [
          buildPost({
            id: "quote-target",
            text: "Unpublished source",
            status: "SCHEDULED",
            scheduledAt: new Date(IN_AN_HOUR.getTime() + offset),
          }),
        ],
        nextCursor: null,
      });
      render(
        <ProjectSocialPosts
          connections={[buildConnection()]}
          posts={[]}
          projectId={PROJECT_ID}
        />,
      );
      await user.click(screen.getByRole("button", { name: "New post" }));
      let composer = screen.getByRole("dialog");
      fireEvent.change(within(composer).getByLabelText("Text"), {
        target: { value: "My quote" },
      });
      await user.click(
        within(composer).getByRole("button", { name: "Quote a post" }),
      );
      const picker = screen.getByRole("dialog", { name: "Quote a post" });
      await user.click(
        await within(picker).findByRole("button", { name: "Quote this post" }),
      );
      composer = screen.getByRole("dialog");
      expect(
        within(composer).getByRole("button", { name: "Post now" }),
      ).toBeDisabled();
      expect(
        within(composer).getAllByText(
          enMessages.App.Projects.SocialPosts.quote.postNowUnavailable,
        )[0],
      ).toBeVisible();
      expect(
        within(composer).getByText(/^Publishes after the quoted post/),
      ).toBeVisible();
      await pickInAnHour(user, composer);
      expect(within(composer).getByRole("alert")).toHaveTextContent(
        "Choose a time after the quoted post",
      );
      expect(
        within(composer).getByRole("button", { name: /^Schedule/ }),
      ).toBeDisabled();
      expect(createProjectSocialPost).not.toHaveBeenCalled();
      await user.click(
        within(composer).getByRole("button", { name: "Remove quote" }),
      );
      expect(
        within(composer).queryByTestId("social-post-quoted-preview"),
      ).not.toBeInTheDocument();
      const schedule = within(composer).getByRole("button", {
        name: /^Schedule/,
      });
      expect(schedule).toBeEnabled();
      await user.click(schedule);
      expect(createProjectSocialPost).toHaveBeenCalledWith(
        expect.not.objectContaining({ quotedPostId: "quote-target" }),
      );
    },
  );

  it.each([
    "The post it quotes failed to publish",
    "The quoted post was cancelled",
  ])(
    "shows quote attention in the list and preview, opens the picker and removes the quote: %s",
    async (reason) => {
      freezeClock();
      const user = userEvent.setup();
      const post = buildPost({
        id: "failed-quote",
        status: "FAILED",
        quotedPostId: "original-post",
        needsAttentionReason: reason,
        canPublishNow: false,
        canSchedule: false,
        quotedPost: {
          id: "original-post",
          provider: "x",
          status: "FAILED",
          scheduledAt: IN_AN_HOUR,
          timezone: "UTC",
          publishedExternalId: null,
          publishedUrl: null,
          account: null,
          text: "Original quote text",
          media: [],
        },
      });
      vi.mocked(updateProjectSocialPost).mockResolvedValue({
        ok: true,
        value: {
          ...post,
          quotedPostId: null,
          quotedPost: null,
          needsAttentionReason: null,
          revision: 1,
          canEdit: false,
          canPublishNow: true,
        },
      });
      render(
        <ProjectSocialPosts
          connections={[buildConnection()]}
          posts={[post]}
          projectId={PROJECT_ID}
        />,
        "?tab=attention",
      );
      const row = screen.getByTestId("social-post-failed-quote");
      expect(within(row).getByText(reason)).toBeVisible();
      expect(
        within(row).getByTestId("social-post-quote-badge"),
      ).toHaveTextContent("Quote");
      await user.click(within(row).getByRole("button", { name: /^Preview/ }));
      let preview = screen.getByRole("dialog");
      expect(within(preview).getByRole("alert")).toHaveTextContent(reason);
      expect(
        within(preview).getByTestId("social-post-quoted-preview"),
      ).toHaveTextContent("Original quote text");
      await user.click(
        within(preview).getByRole("button", { name: "Choose another post" }),
      );
      const picker = screen.getByRole("dialog", { name: "Quote a post" });
      await waitFor(() =>
        expect(loadSocialPostQuoteCandidates).toHaveBeenCalledWith(
          expect.objectContaining({
            projectId: PROJECT_ID,
            excludePostId: post.id,
          }),
        ),
      );
      await user.click(within(picker).getByRole("button", { name: "Close" }));
      await user.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Cancel",
        }),
      );
      await user.click(
        within(screen.getByTestId("social-post-failed-quote")).getByRole(
          "button",
          { name: /^Preview/ },
        ),
      );
      preview = screen.getByRole("dialog");
      await user.click(
        within(preview).getByRole("button", { name: "Remove quote" }),
      );
      await waitFor(() =>
        expect(updateProjectSocialPost).toHaveBeenCalledWith({
          projectId: PROJECT_ID,
          postId: post.id,
          quotedPostId: null,
          revision: 0,
        }),
      );
      await waitFor(() =>
        expect(
          within(screen.getByRole("dialog")).queryByText(reason),
        ).not.toBeInTheDocument(),
      );
      expect(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Retry",
        }),
      ).toBeVisible();
    },
  );
  it("moves a scheduled quote's time before attaching a later target, using the new revision", async () => {
    freezeClock();
    const user = userEvent.setup();
    const original = buildPost({
      ...SCHEDULED_POST,
      scheduledAt: new Date(NOW.getTime() + 5 * 60_000),
    });
    const target = buildPost({
      id: "later-target",
      text: "Later source",
      status: "SCHEDULED",
      scheduledAt: new Date(NOW.getTime() + 10 * 60_000),
    });
    vi.mocked(loadSocialPostQuoteCandidates).mockResolvedValue({
      posts: [target],
      nextCursor: null,
    });
    vi.mocked(scheduleProjectSocialPost).mockResolvedValue({
      ok: true,
      value: { ...original, scheduledAt: IN_AN_HOUR, revision: 2 },
    });
    vi.mocked(updateProjectSocialPost).mockResolvedValue({
      ok: true,
      value: {
        ...original,
        scheduledAt: IN_AN_HOUR,
        quotedPostId: target.id,
        revision: 3,
      },
    });
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[original]}
        projectId={PROJECT_ID}
        selectedPostId={original.id}
      />,
    );
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Edit" }),
    );
    let composer = screen.getByRole("dialog");
    await user.click(
      within(composer).getByRole("button", { name: "Quote a post" }),
    );
    await user.click(
      await within(
        screen.getByRole("dialog", { name: "Quote a post" }),
      ).findByRole("button", { name: "Quote this post" }),
    );
    composer = screen.getByRole("dialog");
    expect(
      within(composer).getByRole("button", { name: "Save" }),
    ).toBeDisabled();
    await pickInAnHour(user, composer);
    await user.click(
      within(composer).getByRole("button", { name: /^Reschedule for/ }),
    );
    await waitFor(() =>
      expect(updateProjectSocialPost).toHaveBeenCalledWith(
        expect.objectContaining({ quotedPostId: target.id, revision: 2 }),
      ),
    );
    expect(
      vi.mocked(scheduleProjectSocialPost).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(updateProjectSocialPost).mock.invocationCallOrder[0],
    );
    expect(scheduleProjectSocialPost).toHaveBeenCalledTimes(1);
  });

  /** A write that stays open until the test answers it. */
  function holdOpen<T>(write: (...args: never[]) => Promise<T>) {
    let answer: (value: T) => void = () => {};
    vi.mocked(write).mockReturnValueOnce(
      new Promise<T>((resolve) => {
        answer = resolve;
      }),
    );
    return (value: T) => act(async () => answer(value));
  }

  it("takes a dismissed post off the list before the answer and puts it back when the write fails", async () => {
    const user = userEvent.setup();
    const answer = holdOpen(cancelProjectSocialPost);
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[FAILED_POST]}
        projectId={PROJECT_ID}
      />,
      // The tab the reader is on, so a failed write can lead back to it.
      "?tab=attention",
    );

    await openRowMenu(user, "post-failed");
    await user.click(screen.getByRole("menuitem", { name: "Dismiss" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Dismiss",
      }),
    );

    await waitFor(() =>
      expect(screen.queryByTestId("social-post-post-failed")).toBeNull(),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(toastSuccessMock).not.toHaveBeenCalled();

    await answer({
      ok: false,
      error: { code: "INTERNAL", message: "Core is down" },
    } as Awaited<ReturnType<typeof cancelProjectSocialPost>>);
    expect(await screen.findByTestId("social-post-post-failed")).toBeVisible();
    expect(toastErrorMock).toHaveBeenCalledWith("Core is down");
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });

  it("keeps a composer the reader opened meanwhile when a dismiss ends in a conflict", async () => {
    const user = userEvent.setup();
    const answer = holdOpen(cancelProjectSocialPost);
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[FAILED_POST]}
        projectId={PROJECT_ID}
      />,
      "?tab=attention",
    );

    await openRowMenu(user, "post-failed");
    await user.click(screen.getByRole("menuitem", { name: "Dismiss" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Dismiss",
      }),
    );
    await user.click(screen.getByRole("button", { name: "New post" }));
    await user.type(
      within(screen.getByRole("dialog")).getByLabelText("Text"),
      "Half written",
    );

    await answer({
      ok: false,
      error: {
        kind: CORE_API_ERROR_KINDS.SOCIAL_POST_REVISION_CONFLICT,
        message: "Conflict copy can change freely",
      },
    } as Awaited<ReturnType<typeof cancelProjectSocialPost>>);

    expect(refreshMock).toHaveBeenCalledOnce();
    expect(
      within(screen.getByRole("dialog")).getByLabelText("Text"),
    ).toHaveValue("Half written");
  });

  it("approves two posts one after the other without waiting for the first answer", async () => {
    const user = userEvent.setup();
    const first = buildPost({
      id: "approve-1",
      status: "NEEDS_APPROVAL",
      canApprove: true,
    });
    const second = buildPost({
      id: "approve-2",
      status: "NEEDS_APPROVAL",
      canApprove: true,
    });
    const answerFirst = holdOpen(approveProjectSocialPost);
    const answerSecond = holdOpen(approveProjectSocialPost);
    const { rerender } = render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[first, second]}
        projectId={PROJECT_ID}
      />,
    );

    const firstRow = screen.getByTestId("social-post-approve-1");
    await user.click(within(firstRow).getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(
        within(screen.getByTestId("social-post-approve-1")).queryByRole(
          "button",
          { name: "Approve" },
        ),
      ).toBeNull(),
    );
    await user.click(
      within(screen.getByTestId("social-post-approve-2")).getByRole("button", {
        name: "Approve",
      }),
    );
    expect(approveProjectSocialPost).toHaveBeenCalledTimes(2);
    expect(toastSuccessMock).not.toHaveBeenCalled();

    const firstApproved = {
      ...first,
      status: "DRAFT" as const,
      canApprove: false,
      revision: 1,
    };
    await answerFirst({ ok: true, value: firstApproved });
    // The first answer brings a server list that still has the second post
    // waiting for approval. Its Approve must not come back.
    rerender(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[firstApproved, second]}
        projectId={PROJECT_ID}
      />,
    );
    expect(
      within(screen.getByTestId("social-post-approve-2")).queryByRole(
        "button",
        { name: "Approve" },
      ),
    ).toBeNull();
    await answerSecond({
      ok: true,
      value: { ...second, status: "DRAFT", canApprove: false, revision: 1 },
    });
    expect(toastSuccessMock).toHaveBeenCalledTimes(2);

    // Once answered, a post follows the server list again.
    rerender(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[firstApproved, { ...second, revision: 2 }]}
        projectId={PROJECT_ID}
      />,
    );
    expect(
      within(screen.getByTestId("social-post-approve-2")).getByRole("button", {
        name: "Approve",
      }),
    ).toBeVisible();
  });

  it("follows an approved post to the calendar when Core schedules it after all", async () => {
    const user = userEvent.setup();
    // No time here, so the post shows as a draft until Core answers.
    const post = buildPost({
      id: "approve-1",
      status: "NEEDS_APPROVAL",
      scheduledAt: null,
      canApprove: true,
    });
    const answer = holdOpen(approveProjectSocialPost);
    render(
      <ProjectSocialPosts
        calendar={<p>Calendar entries</p>}
        connections={[buildConnection()]}
        posts={[post]}
        projectId={PROJECT_ID}
      />,
      "?tab=drafts",
    );

    await user.click(screen.getByRole("button", { name: "Approve" }));
    expect(screen.queryByText("Calendar entries")).toBeNull();

    await answer({
      ok: true,
      value: {
        ...post,
        status: "SCHEDULED",
        scheduledAt: new Date("2026-12-01T10:00:00.000Z"),
        canApprove: false,
        revision: 1,
      },
    });
    expect(await screen.findByText("Calendar entries")).toBeVisible();
  });

  it("takes the quote warning off a post before the Remove quote answer", async () => {
    const user = userEvent.setup();
    const reason = "The quoted post was cancelled";
    const post = buildPost({
      id: "failed-quote",
      status: "FAILED",
      quotedPostId: "original-post",
      needsAttentionReason: reason,
      canEdit: true,
      canPublishNow: false,
      canSchedule: false,
    });
    const answer = holdOpen(updateProjectSocialPost);
    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[post]}
        projectId={PROJECT_ID}
      />,
    );

    await openTab(user, "Needs attention");
    const row = screen.getByTestId("social-post-failed-quote");
    expect(within(row).getByText(reason)).toBeVisible();
    await user.click(within(row).getByRole("button", { name: "Remove quote" }));

    await waitFor(() =>
      expect(
        within(screen.getByTestId("social-post-failed-quote")).queryByText(
          reason,
        ),
      ).toBeNull(),
    );
    expect(
      within(screen.getByTestId("social-post-failed-quote")).queryByRole(
        "button",
        { name: "Remove quote" },
      ),
    ).toBeNull();

    await answer({
      ok: false,
      error: { code: "INTERNAL", message: "Core is down" },
    } as Awaited<ReturnType<typeof updateProjectSocialPost>>);
    expect(
      within(await screen.findByTestId("social-post-failed-quote")).getByText(
        reason,
      ),
    ).toBeVisible();
  });

  it("omits unchanged caption text on comment-only draft saves while sending intentional verbatim caption edits", async () => {
    const user = userEvent.setup();
    const linkedIn = buildConnection({
      id: "connection-li",
      provider: "linkedin",
      externalHandle: "sokosumi",
      displayName: "Sokosumi",
    });
    const briefPlaceholder =
      "Highlight Starter at $29/mo with zero setup fees.";
    const draft = buildPost({
      id: "post-li-planned",
      provider: "linkedin",
      status: "DRAFT",
      text: briefPlaceholder,
      firstComment: "",
      socialConnection: linkedIn,
      revision: 2,
      canEdit: true,
    });
    vi.mocked(updateProjectSocialPost)
      .mockResolvedValueOnce({
        ok: true,
        value: {
          ...draft,
          firstComment: "Read the breakdown in comments.",
          revision: 3,
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        value: {
          ...draft,
          firstComment: "Read the breakdown in comments.",
          revision: 4,
        },
      });

    render(
      <ProjectSocialPosts
        connections={[linkedIn]}
        posts={[draft]}
        projectId={PROJECT_ID}
      />,
    );

    // 1. Comment-only save omits unchanged `text` so Core keeps placeholder status intact.
    await openTab(user, "Drafts");
    await openRowMenu(user, draft.id);
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    const dialog1 = screen.getByRole("dialog");
    fireEvent.change(within(dialog1).getByLabelText("First comment"), {
      target: { value: "Read the breakdown in comments." },
    });
    await user.click(
      within(dialog1).getByRole("button", { name: "Save draft" }),
    );
    await waitFor(() =>
      expect(updateProjectSocialPost).toHaveBeenCalledTimes(1),
    );
    const firstPayload = vi.mocked(updateProjectSocialPost).mock.calls[0]?.[0];
    expect(firstPayload).toMatchObject({
      projectId: PROJECT_ID,
      postId: draft.id,
      firstComment: "Read the breakdown in comments.",
      revision: 2,
    });
    expect(firstPayload).not.toHaveProperty("text");

    // 2. Intentional caption edit returning to the exact verbatim text sends `text`.
    await openRowMenu(user, draft.id);
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    const dialog2 = screen.getByRole("dialog");
    const textarea = within(dialog2).getByLabelText("Text");
    fireEvent.change(textarea, {
      target: { value: `${briefPlaceholder} ` },
    });
    fireEvent.change(textarea, {
      target: { value: briefPlaceholder },
    });
    await user.click(
      within(dialog2).getByRole("button", { name: "Save draft" }),
    );
    await waitFor(() =>
      expect(updateProjectSocialPost).toHaveBeenCalledTimes(2),
    );
    expect(vi.mocked(updateProjectSocialPost).mock.calls[1]?.[0]).toMatchObject(
      {
        projectId: PROJECT_ID,
        postId: draft.id,
        text: briefPlaceholder,
        firstComment: "Read the breakdown in comments.",
        revision: 3,
      },
    );
  });

  it("omits untouched caption text when reordering carousel images in the composer", async () => {
    const user = userEvent.setup();
    const linkedIn = buildConnection({
      id: "connection-li",
      provider: "linkedin",
      externalHandle: "sokosumi",
      displayName: "Sokosumi",
    });
    const slideOne = {
      pathname: drivePickerFile.pathname,
      fileUrl: drivePickerFile.fileUrl,
      name: drivePickerFile.name,
      size: drivePickerFile.size,
      mimeType: "image/png",
      kind: "image" as const,
    };
    const slideTwo = {
      pathname: "drive/users/user-1/slide-2.png",
      fileUrl: "https://store.public.blob.vercel-storage.com/slide-2.png",
      name: "slide-2.png",
      size: 2048,
      mimeType: "image/png",
      kind: "image" as const,
    };
    const draft = buildPost({
      id: "post-li-carousel",
      provider: "linkedin",
      status: "DRAFT",
      text: "Untouched carousel planning placeholder.",
      media: [slideOne, slideTwo],
      revision: 4,
      socialConnection: linkedIn,
      canEdit: true,
    });
    vi.mocked(updateProjectSocialPost).mockResolvedValueOnce({
      ok: true,
      value: { ...draft, media: [slideTwo, slideOne], revision: 5 },
    });

    render(
      <ProjectSocialPosts
        connections={[linkedIn]}
        posts={[draft]}
        projectId={PROJECT_ID}
      />,
    );

    await openRowMenu(user, draft.id);
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", {
        name: `Remove ${drivePickerFile.name}`,
      }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Add from Drive" }),
    );
    await user.click(
      screen.getByRole("button", { name: `pick ${drivePickerFile.name}` }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );

    await waitFor(() =>
      expect(updateProjectSocialPost).toHaveBeenCalledTimes(1),
    );
    const payload = vi.mocked(updateProjectSocialPost).mock.calls[0]?.[0];
    expect(payload).toMatchObject({
      projectId: PROJECT_ID,
      postId: draft.id,
      media: [slideTwo, slideOne],
      revision: 4,
    });
    expect(payload).not.toHaveProperty("text");
  });

  it("keeps Save draft enabled when moving an untouched 141-Han LinkedIn placeholder to Basic X, but blocks authored text over the X limit", async () => {
    const user = userEvent.setup();
    const han141 = "汉".repeat(141);
    const linkedIn = buildConnection({
      id: "connection-li",
      provider: "linkedin",
      externalHandle: "sokosumi",
      displayName: "Sokosumi",
    });
    const basicX = buildConnection({
      id: "connection-x-basic",
      provider: "x",
      externalHandle: "sokosumi_x",
      subscriptionType: "None",
    });
    const placeholderDraft = buildPost({
      id: "post-li-han-placeholder",
      provider: "linkedin",
      status: "DRAFT",
      text: han141,
      revision: 1,
      socialConnection: linkedIn,
      canEdit: true,
      planning: {
        id: "entry-han-placeholder",
        title: "Launch note",
        format: "post",
        brief: han141,
      },
    });
    const authoredDraft = buildPost({
      id: "post-li-han-authored",
      provider: "linkedin",
      status: "DRAFT",
      text: han141,
      revision: 1,
      socialConnection: linkedIn,
      canEdit: true,
      planning: {
        id: "entry-han-authored",
        title: "Launch note",
        format: "post",
        brief: han141,
        textAuthored: true,
      },
    });
    const touchedDraft = buildPost({
      id: "post-li-han-touched",
      provider: "linkedin",
      status: "DRAFT",
      text: han141,
      revision: 1,
      socialConnection: linkedIn,
      canEdit: true,
      planning: {
        id: "entry-han-touched",
        title: "Launch note",
        format: "post",
        brief: han141,
      },
    });
    vi.mocked(updateProjectSocialPost).mockResolvedValueOnce({
      ok: true,
      value: {
        ...placeholderDraft,
        provider: "x",
        text: "汉".repeat(140),
        socialConnection: basicX,
        revision: 2,
      },
    });

    render(
      <ProjectSocialPosts
        connections={[linkedIn, basicX]}
        posts={[placeholderDraft, authoredDraft, touchedDraft]}
        projectId={PROJECT_ID}
      />,
    );

    // 1. Untouched LinkedIn placeholder moved to Basic X keeps Save draft enabled, shows 140 Han + 280 / 280 in editor/counter/preview, and omits `text`.
    await openRowMenu(user, placeholderDraft.id);
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    const dialog1 = screen.getByRole("dialog");
    await user.click(
      within(dialog1).getByRole("button", { name: "X @sokosumi_x" }),
    );
    const han140 = "汉".repeat(140);
    expect(within(dialog1).getByLabelText("Text")).toHaveValue(han140);
    expect(
      within(dialog1).getByTestId("social-post-character-count"),
    ).toHaveTextContent("280 / 280");
    expect(
      within(dialog1).queryByText("Text length is over the limit."),
    ).not.toBeInTheDocument();
    expect(
      within(dialog1).getByRole("complementary", { name: "Preview" }),
    ).toHaveTextContent(han140);
    const saveButton1 = within(dialog1).getByRole("button", {
      name: "Save draft",
    });
    expect(saveButton1).toBeEnabled();
    await user.click(saveButton1);
    await waitFor(() =>
      expect(updateProjectSocialPost).toHaveBeenCalledTimes(1),
    );
    const payload = vi.mocked(updateProjectSocialPost).mock.calls[0]?.[0];
    expect(payload).toMatchObject({
      projectId: PROJECT_ID,
      postId: placeholderDraft.id,
      socialConnectionId: basicX.id,
      revision: 1,
    });
    expect(payload).not.toHaveProperty("text");

    // 2. Authored 141-Han LinkedIn copy moved to Basic X keeps the strict Basic X limit.
    await openRowMenu(user, authoredDraft.id);
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    const dialog2 = screen.getByRole("dialog");
    await user.click(
      within(dialog2).getByRole("button", { name: "X @sokosumi_x" }),
    );
    expect(
      within(dialog2).getByRole("button", { name: "Save draft" }),
    ).toBeDisabled();
    await user.click(within(dialog2).getByRole("button", { name: "Cancel" }));
    await user
      .click(screen.getByRole("button", { name: "Discard" }))
      .catch(() => undefined);

    // 3. Touching the placeholder caption re-enforces the strict Basic X limit.
    await openRowMenu(user, touchedDraft.id);
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    const dialog3 = screen.getByRole("dialog");
    await user.click(
      within(dialog3).getByRole("button", { name: "X @sokosumi_x" }),
    );
    expect(
      within(dialog3).getByRole("button", { name: "Save draft" }),
    ).toBeEnabled();
    const textarea3 = within(dialog3).getByLabelText("Text");
    fireEvent.change(textarea3, { target: { value: `${han141} ` } });
    fireEvent.change(textarea3, { target: { value: han141 } });
    expect(
      within(dialog3).getByRole("button", { name: "Save draft" }),
    ).toBeDisabled();
  });

  it("shows the full destination placeholder in editor, counter, and preview when switching an unwritten Basic X draft to LinkedIn", async () => {
    const user = userEvent.setup();
    const han140 = "汉".repeat(140);
    const han141 = `${han140}尾`;
    const linkedIn = buildConnection({
      id: "connection-li",
      provider: "linkedin",
      externalHandle: "sokosumi",
      displayName: "Sokosumi",
    });
    const basicX = buildConnection({
      id: "connection-x-basic",
      provider: "x",
      externalHandle: "sokosumi_x",
      subscriptionType: "None",
    });
    const xPlaceholderDraft = buildPost({
      id: "post-x-han-placeholder",
      provider: "x",
      status: "DRAFT",
      text: han140,
      revision: 1,
      socialConnection: basicX,
      canEdit: true,
      planning: {
        id: "entry-x-han-placeholder",
        title: "Launch note",
        format: "post",
        brief: han141,
      },
    });
    vi.mocked(updateProjectSocialPost).mockResolvedValueOnce({
      ok: true,
      value: {
        ...xPlaceholderDraft,
        provider: "linkedin",
        text: han141,
        socialConnection: linkedIn,
        revision: 2,
      },
    });

    render(
      <ProjectSocialPosts
        connections={[basicX, linkedIn]}
        posts={[xPlaceholderDraft]}
        projectId={PROJECT_ID}
      />,
    );

    // Edit dialog: switching X -> LinkedIn shows the full 141-char LinkedIn placeholder
    // in textarea, counter, and preview (including the trailing suffix) while omitting `text`.
    await openRowMenu(user, xPlaceholderDraft.id);
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    const editDialog = screen.getByRole("dialog");
    expect(within(editDialog).getByLabelText("Text")).toHaveValue(han140);
    await user.click(
      within(editDialog).getByRole("button", { name: "LinkedIn Sokosumi" }),
    );
    expect(within(editDialog).getByLabelText("Text")).toHaveValue(han141);
    expect(
      within(editDialog).getByTestId("social-post-character-count"),
    ).toHaveTextContent("141 / 3000");
    expect(
      within(editDialog).getByRole("complementary", { name: "Preview" }),
    ).toHaveTextContent(han141);

    await user.click(
      within(editDialog).getByRole("button", { name: "Save draft" }),
    );
    await waitFor(() =>
      expect(updateProjectSocialPost).toHaveBeenCalledTimes(1),
    );
    const payload = vi.mocked(updateProjectSocialPost).mock.calls[0]?.[0];
    expect(payload).toMatchObject({
      projectId: PROJECT_ID,
      postId: xPlaceholderDraft.id,
      socialConnectionId: linkedIn.id,
      revision: 1,
    });
    expect(payload).not.toHaveProperty("text");
  });

  it("shows the full destination placeholder in schedule-only preview when switching an unwritten Basic X draft to LinkedIn", async () => {
    const user = userEvent.setup();
    const han140 = "汉".repeat(140);
    const han141 = `${han140}尾`;
    const linkedIn = buildConnection({
      id: "connection-li",
      provider: "linkedin",
      externalHandle: "sokosumi",
      displayName: "Sokosumi",
    });
    const basicX = buildConnection({
      id: "connection-x-basic",
      provider: "x",
      externalHandle: "sokosumi_x",
      subscriptionType: "None",
    });
    const xPlaceholderDraft = buildPost({
      id: "post-x-han-sched-only",
      provider: "x",
      status: "DRAFT",
      text: han140,
      revision: 1,
      socialConnection: basicX,
      canEdit: true,
      planning: {
        id: "entry-x-han-sched-only",
        title: "Launch note",
        format: "post",
        brief: han141,
      },
    });

    render(
      <ProjectSocialPosts
        connections={[basicX, linkedIn]}
        posts={[xPlaceholderDraft]}
        projectId={PROJECT_ID}
      />,
    );

    await openRowMenu(user, xPlaceholderDraft.id);
    await user.click(screen.getByRole("menuitem", { name: "Schedule" }));
    const scheduleDialog = screen.getByRole("dialog");
    expect(
      within(scheduleDialog).getByRole("complementary", { name: "Preview" }),
    ).toHaveTextContent(han140);
    await user.click(
      within(scheduleDialog).getByRole("button", {
        name: "LinkedIn Sokosumi",
      }),
    );
    expect(
      within(scheduleDialog).getByRole("complementary", { name: "Preview" }),
    ).toHaveTextContent(han141);
  });

  it("omits unchanged socialConnectionId when saving an accountless LinkedIn draft", async () => {
    const user = userEvent.setup();
    const han141 = `${"汉".repeat(140)}尾`;
    const accountlessLinkedInDraft = buildPost({
      id: "post-li-accountless",
      provider: "linkedin",
      status: "DRAFT",
      text: han141,
      revision: 2,
      socialConnection: null,
      canEdit: true,
      planning: {
        id: "entry-li-accountless",
        title: "Accountless LinkedIn",
        format: "post",
        brief: han141,
      },
    });
    vi.mocked(updateProjectSocialPost).mockResolvedValueOnce({
      ok: true,
      value: {
        ...accountlessLinkedInDraft,
        revision: 3,
      },
    });

    render(
      <ProjectSocialPosts
        connections={[]}
        posts={[accountlessLinkedInDraft]}
        projectId={PROJECT_ID}
      />,
    );

    await openRowMenu(user, accountlessLinkedInDraft.id);
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByLabelText("Text")).toHaveValue(han141);
    expect(
      within(dialog).getByTestId("social-post-character-count"),
    ).toHaveTextContent("141 / 3000");

    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );
    await waitFor(() =>
      expect(updateProjectSocialPost).toHaveBeenCalledTimes(1),
    );
    const payload = vi.mocked(updateProjectSocialPost).mock.calls[0]?.[0];
    expect(payload).toMatchObject({
      projectId: PROJECT_ID,
      postId: accountlessLinkedInDraft.id,
      revision: 2,
    });
    expect(payload).not.toHaveProperty("socialConnectionId");
    expect(payload).not.toHaveProperty("text");
  });

  it("keeps an unassigned LinkedIn draft unassigned during a comment-only edit even when X is connected", async () => {
    const user = userEvent.setup();
    const han141 = `${"汉".repeat(140)}尾`;
    const basicX = buildConnection({
      id: "connection-x-basic",
      provider: "x",
      externalHandle: "sokosumi_x",
      subscriptionType: "None",
    });
    const unassignedLinkedInDraft = buildPost({
      id: "post-li-unassigned-with-x",
      provider: "linkedin",
      status: "DRAFT",
      text: han141,
      revision: 3,
      socialConnection: null,
      canEdit: true,
      planning: {
        id: "entry-li-unassigned-with-x",
        title: "Unassigned LinkedIn",
        format: "post",
        brief: han141,
      },
    });
    vi.mocked(updateProjectSocialPost).mockResolvedValueOnce({
      ok: true,
      value: {
        ...unassignedLinkedInDraft,
        firstComment: "Link in comments.",
        revision: 4,
      },
    });

    render(
      <ProjectSocialPosts
        connections={[basicX]}
        posts={[unassignedLinkedInDraft]}
        projectId={PROJECT_ID}
      />,
    );

    await openRowMenu(user, unassignedLinkedInDraft.id);
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByRole("button", { name: "X @sokosumi_x" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(within(dialog).getByLabelText("Text")).toHaveValue(han141);
    expect(
      within(dialog).getByTestId("social-post-character-count"),
    ).toHaveTextContent("141 / 3000");

    fireEvent.change(within(dialog).getByLabelText("First comment"), {
      target: { value: "Link in comments." },
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Save draft" }),
    );
    await waitFor(() =>
      expect(updateProjectSocialPost).toHaveBeenCalledTimes(1),
    );
    const payload = vi.mocked(updateProjectSocialPost).mock.calls[0]?.[0];
    expect(payload).toMatchObject({
      projectId: PROJECT_ID,
      postId: unassignedLinkedInDraft.id,
      firstComment: "Link in comments.",
      revision: 3,
    });
    expect(payload).not.toHaveProperty("socialConnectionId");
    expect(payload).not.toHaveProperty("text");
  });

  it("renders the Alexa-Approved badge on a single DRAFT post when humanReview is approved", () => {
    const alexaApprovedDraft = buildPost({
      id: "draft-alexa-approved",
      status: "DRAFT",
      scheduledAt: null,
      threadPartCount: 1,
      quotedPostId: null,
      planning: {
        id: "entry-alexa-1",
        title: "Alexa reviewed draft",
        format: "post",
        humanReview: {
          status: "approved",
          reviewerName: "Alexa",
          reviewedAt: "2026-12-14T12:00:00.000Z",
        },
      },
    });

    render(
      <ProjectSocialPosts
        connections={[buildConnection()]}
        posts={[alexaApprovedDraft]}
        projectId={PROJECT_ID}
      />,
      "?tab=drafts",
    );

    const row = screen.getByTestId("social-post-draft-alexa-approved");
    expect(
      within(row).getByTestId("social-post-alexa-approved"),
    ).toHaveTextContent("Alexa-Approved");
  });
});
