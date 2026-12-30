/**
 * The requests the first-rule sweep builds from the route registry, shared with
 * the unit test that finds a path parameter without a value in seconds.
 */
import { WORLD } from "@/test-fixtures/first-rule-world";

/** Parameter names the registry uses, and the world's value for each. */
const PARAMETERS: Record<string, string> = {
  token: WORLD.shareToken,
  userId: WORLD.user,
  organizationId: WORLD.organization,
  workspaceId: WORLD.personalWorkspace,
  projectId: WORLD.project,
  taskId: WORLD.task,
  jobId: WORLD.job,
  index: "0",
  format: "pdf",
  coworkerId: WORLD.coworker,
  provider: "github",
  channel: "linkedin",
  capability: "tasks",
  emoji: "thumbsup",
  name: "first-rule",
  slug: WORLD.organizationSlug,
  publicSlug: "first-rule",
  issueSlug: "first-rule",
};
const GENERIC_ID = "f1250000-0000-4000-8000-0000000000ff";
const NAMED_AS_GENERIC = [
  "accessId",
  "accountId",
  "accountPostId",
  "actionId",
  "adConnectionId",
  "assetId",
  "attachmentId",
  "batchId",
  "campaignId",
  "caseId",
  "channelId",
  "claimId",
  "companyId",
  "competitorId",
  "connectionId",
  "consentId",
  "contactId",
  "couponId",
  "decisionId",
  "draftId",
  "emailId",
  "eveSessionId",
  "fileId",
  "grantId",
  "interactionId",
  "invitationId",
  "approvalId",
  "inviteId",
  "issueId",
  "itemId",
  "keyId",
  "linkId",
  "listId",
  "memberId",
  "mentionId",
  "messageId",
  "noteId",
  "noticeId",
  "occurrenceId",
  "parentMessageId",
  "postId",
  "questionId",
  "resourceId",
  "roomId",
  "runId",
  "scheduleId",
  "scopeId",
  "serverId",
  "sessionId",
  "skillId",
  "sokoBotId",
  "sourceId",
  "strategyId",
  "subscriberId",
  "suggestionId",
  "threadId",
  "turnId",
];
for (const name of NAMED_AS_GENERIC) PARAMETERS[name] = GENERIC_ID;

/** The world's id for `:id`, by the resource a path starts with. */
const ID_BY_ROOT: Record<string, string> = {
  agents: WORLD.freeAgent,
  jobs: WORLD.job,
  tasks: WORLD.task,
  organizations: WORLD.organization,
  users: "me",
  workspaces: WORLD.personalWorkspace,
  projects: WORLD.project,
  coworkers: WORLD.coworker,
  notifications: WORLD.notification,
};

export function fill(path: string, unknown: Set<string>): string {
  const root = path.split("/")[1] ?? "";
  return path.replace(/:([A-Za-z0-9_]+)/g, (_m, name: string) => {
    if (name === "id") return ID_BY_ROOT[root] ?? GENERIC_ID;
    const value = PARAMETERS[name];
    if (value === undefined) {
      // The sweep goes on with a stand-in; completeness 1 fails the test.
      unknown.add(`:${name} in ${path}`);
      return GENERIC_ID;
    }
    return value;
  });
}

/** Every operation of the registry, without wildcard and all-method entries. */
export function sweptOperations(
  routes: readonly { method: string; path: string }[],
) {
  const operations = new Map<string, { method: string; path: string }>();
  const skipped: string[] = [];
  for (const { method, path } of routes) {
    if (method === "ALL" || path.includes("*")) {
      skipped.push(`${method} ${path}`);
      continue;
    }
    operations.set(`${method} ${path}`, { method, path });
  }
  return { operations, skipped };
}
