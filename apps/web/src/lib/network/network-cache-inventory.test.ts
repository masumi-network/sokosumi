import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "@typescript/typescript6";
import { beforeAll, describe, expect, it } from "vitest";

const WEB_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const config = ts.readConfigFile(
  path.join(WEB_ROOT, "tsconfig.json"),
  ts.sys.readFile,
);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, WEB_ROOT);
const productionRoots = parsed.fileNames.filter(
  (file) =>
    file.endsWith("next-env.d.ts") ||
    (file.startsWith(path.join(WEB_ROOT, "src") + path.sep) &&
      !file.includes(".test.") &&
      !file.split(path.sep).includes("__tests__") &&
      !file.startsWith(path.join(WEB_ROOT, "src", "test") + path.sep)),
);
const QUERIES = new Set([
  "useQuery",
  "useQueries",
  "useInfiniteQuery",
  "useSuspenseQuery",
  "useSuspenseQueries",
  "useSuspenseInfiniteQuery",
  "queryOptions",
  "infiniteQueryOptions",
]);
const IMPERATIVE = new Set([
  "getQueryData",
  "getQueryState",
  "getQueryCache",
  "find",
  "findAll",
  "subscribe",
  "getQueriesData",
  "setQueryData",
  "setQueriesData",
  "ensureQueryData",
  "fetchQuery",
  "fetchInfiniteQuery",
  "prefetchQuery",
  "prefetchInfiniteQuery",
  "invalidateQueries",
  "removeQueries",
  "resetQueries",
  "cancelQueries",
  "clear",
  "dehydrate",
  "hydrate",
]);
const STORAGE = new Set(["getItem", "setItem", "removeItem"]);

type FunctionNode =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration;
function isFunction(node: ts.Node): node is FunctionNode {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}

interface CacheSite {
  id: string;
  path: string;
  owner: string;
  kind: string;
  lifetime: string;
  keyFactory: string;
  requestSource: string;
  retained: string;
}

function production(source: ts.SourceFile) {
  const name = path.relative(path.join(WEB_ROOT, "src"), source.fileName);
  return (
    !name.startsWith("..") &&
    !source.isDeclarationFile &&
    !name.includes(".test.") &&
    !name.split(path.sep).includes("__tests__") &&
    !name.startsWith(`test${path.sep}`)
  );
}

function discover(program: ts.Program): CacheSite[] {
  const checker = program.getTypeChecker();
  const files = program.getSourceFiles().filter(production);
  function symbol(expr: ts.Node): ts.Symbol | undefined {
    let result = checker.getSymbolAtLocation(
      ts.isPropertyAccessExpression(expr) ? expr.name : expr,
    );
    const seen = new Set<ts.Symbol>();
    while (result && result.flags & ts.SymbolFlags.Alias && !seen.has(result)) {
      seen.add(result);
      result = checker.getAliasedSymbol(result);
    }
    return result;
  }
  function direct(expr: ts.Expression): string | null {
    const resolved = symbol(expr);
    if (!resolved) return null;
    let origins = (resolved.declarations ?? []).map(
      (declaration) => declaration.getSourceFile().fileName,
    );
    let name = resolved.getName();
    if (
      ts.isCallExpression(expr.parent) &&
      resolved.declarations?.some(
        (declaration) =>
          (ts.isVariableDeclaration(declaration) ||
            ts.isPropertyAssignment(declaration)) &&
          declaration.initializer &&
          (ts.isIdentifier(declaration.initializer) ||
            ts.isPropertyAccessExpression(declaration.initializer)),
      )
    ) {
      const declaration = checker.getResolvedSignature(
        expr.parent,
      )?.declaration;
      if (
        declaration &&
        declaration.getSourceFile().fileName.includes("@tanstack/") &&
        "name" in declaration &&
        declaration.name &&
        ts.isIdentifier(declaration.name)
      ) {
        origins = [declaration.getSourceFile().fileName];
        name = declaration.name.text;
      }
    }
    if (origins.some((file) => file.includes("@tanstack/"))) {
      if (QUERIES.has(name)) return "query";
      if (IMPERATIVE.has(name)) return "query-client";
    }
    if (
      name === "cache" &&
      origins.some((file) => file.includes("@types/react/"))
    )
      return "request-cache";
    if (
      name === "unstable_cache" &&
      origins.some((file) => file.includes("/next/"))
    )
      return "next-cache";
    if (
      name === "fetch" &&
      origins.some((file) => file.endsWith("lib.dom.d.ts"))
    )
      return "fetch";
    if (
      STORAGE.has(name) &&
      origins.some((file) => file.endsWith("lib.dom.d.ts"))
    )
      return "storage";
    return null;
  }
  function functionSymbol(node: FunctionNode) {
    if (node.name) return symbol(node.name);
    if (
      ts.isVariableDeclaration(node.parent) ||
      ts.isPropertyAssignment(node.parent)
    )
      return symbol(node.parent.name);
    return undefined;
  }
  function nearestFunction(node: ts.Node): FunctionNode | undefined {
    let parent = node.parent;
    while (parent && !isFunction(parent)) parent = parent.parent;
    return parent && isFunction(parent) ? parent : undefined;
  }
  function owner(node: ts.Node) {
    const names: string[] = [];
    let current: ts.Node | undefined = node;
    while (current && !ts.isSourceFile(current)) {
      if (isFunction(current)) {
        const name =
          current.name ??
          (ts.isVariableDeclaration(current.parent) ||
          ts.isPropertyAssignment(current.parent)
            ? current.parent.name
            : undefined);
        names.unshift(name ? name.getText() : "<callback>");
      }
      current = current.parent;
    }
    return names.join("/") || "<module>";
  }
  function directive(node: ts.Node): string | null {
    if (!ts.isSourceFile(node) && !ts.isBlock(node)) return null;
    for (const statement of node.statements) {
      if (
        !ts.isExpressionStatement(statement) ||
        !ts.isStringLiteral(statement.expression)
      )
        break;
      if (
        ["use cache", "use cache: private", "use cache: remote"].includes(
          statement.expression.text,
        )
      )
        return statement.expression.text;
    }
    return null;
  }
  const wrappers = new Set<ts.Symbol>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const source of files) {
      function visit(node: ts.Node) {
        if (
          ts.isCallExpression(node) &&
          (direct(node.expression) === "query" ||
            wrappers.has(symbol(node.expression)!))
        ) {
          const fn = nearestFunction(node);
          const resolved = fn && functionSymbol(fn);
          const signature = fn && checker.getSignatureFromDeclaration(fn);
          const result =
            signature && checker.getReturnTypeOfSignature(signature);
          if (
            resolved &&
            result &&
            (checker.getPropertyOfType(result, "queryKey") ||
              checker.getPropertyOfType(result, "refetch")) &&
            !wrappers.has(resolved)
          ) {
            wrappers.add(resolved);
            changed = true;
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
  }
  const sites: CacheSite[] = [];
  for (const source of files) {
    const counters = new Map<string, number>();
    function add(node: ts.Node, kind: string) {
      const owningSymbol = owner(node);
      const label =
        ts.isCallExpression(node) || ts.isNewExpression(node)
          ? ts.isIdentifier(node.expression)
            ? node.expression.text
            : ts.isPropertyAccessExpression(node.expression)
              ? node.expression.name.text
              : ts.SyntaxKind[node.expression.kind]
          : kind;
      const discriminator = `${owningSymbol}|${kind}|${label}`;
      const ordinal = (counters.get(discriminator) ?? 0) + 1;
      counters.set(discriminator, ordinal);
      const filename = path
        .relative(WEB_ROOT, source.fileName)
        .split(path.sep)
        .join("/");
      const fn = nearestFunction(node);
      const sources = new Set<string>();
      function requests(current: ts.Node) {
        if (ts.isCallExpression(current)) {
          const resolved = symbol(current.expression);
          if (
            resolved?.declarations?.some(
              (declaration) =>
                declaration
                  .getSourceFile()
                  .fileName.includes("/lib/clients/") ||
                declaration.getSourceFile().fileName.includes("/lib/services/"),
            )
          )
            sources.add(current.expression.getText());
        }
        ts.forEachChild(current, requests);
      }
      requests(fn ?? node);
      sites.push({
        id: `${filename}#${discriminator}|${ordinal}`,
        path: filename,
        owner: owningSymbol,
        kind,
        lifetime:
          kind === "request-cache" || kind === "use cache: private"
            ? "request; private output also contributes to the Router cache"
            : kind === "use cache" || kind === "use cache: remote"
              ? "cross-request"
              : kind === "map"
                ? "reviewed Map lifetime"
                : "browser or transport",
        keyFactory: ts.isCallExpression(node)
          ? node.arguments.map((argument) => argument.getText()).join(", ")
          : label,
        requestSource:
          [...sources].sort().join(", ") ||
          "local value or resolved wrapper; see retained type",
        retained: checker.typeToString(
          fn &&
            (ts.isBlock(node) || ts.isSourceFile(node)) &&
            checker.getSignatureFromDeclaration(fn)
            ? checker.getReturnTypeOfSignature(
                checker.getSignatureFromDeclaration(fn)!,
              )
            : checker.getTypeAtLocation(node),
          node,
          ts.TypeFormatFlags.NoTruncation,
        ),
      });
    }
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node)) {
        const kind =
          direct(node.expression) ??
          (wrappers.has(symbol(node.expression)!) ? "query-wrapper" : null);
        if (kind) add(node, kind);
      }
      if (ts.isNewExpression(node)) {
        const resolved = symbol(node.expression);
        if (
          resolved?.name === "Map" &&
          resolved.declarations?.some((declaration) =>
            declaration
              .getSourceFile()
              .fileName.endsWith("lib.es2015.collection.d.ts"),
          )
        )
          add(node, "map");
      }
      if ((ts.isBlock(node) || ts.isSourceFile(node)) && directive(node))
        add(node, directive(node)!);
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return sites.sort((left, right) => left.id.localeCompare(right.id));
}

// A checked site stays listed even when its payload is shared. The exclusions
// record transformation Maps separately from stores, rather than counting them
// as persistent caches. Deferred entries follow the coordinator's allocation.
const CHECKED_SITES = {
  network: `
src/lib/clients/core.browser.client.ts#getNetworkCoreClient/fetch|query-client|cancelQueries|1
src/app/(app)/agents/[agentId]/jobs/_lib/load-job-details.ts#loadJobDetails|query-client|setQueryData|1
src/app/(app)/agents/[agentId]/jobs/_lib/load-job-details.ts#loadJobDetails|query-client|dehydrate|1
src/app/(app)/agents/[agentId]/jobs/components/jobs-list.tsx#NetworkJobsList/<callback>|map|Map|1
src/app/(app)/agents/[agentId]/jobs/components/jobs-list.tsx#NetworkJobsList/handleStatusUpdate/<callback>|map|Map|1
src/app/(app)/components/activity/use-activity.ts#read|storage|getItem|1
src/app/(app)/components/activity/use-activity.ts#save|storage|removeItem|1
src/app/(app)/components/activity/use-activity.ts#save|storage|setItem|1
src/app/(app)/components/project-scope/project-scope-activity.tsx#ProjectScopeActivity|query|useQuery|1
src/app/(app)/components/project-scope/use-scope-projects.ts#useHasAnyScopeProject|query|useQuery|1
src/app/(app)/components/project-scope/use-scope-projects.ts#usePrefetchScopeProjects/<callback>|query-client|prefetchQuery|1
src/app/(app)/components/project-scope/use-scope-projects.ts#useProjectSuggestion|query|useQuery|1
src/app/(app)/components/project-scope/use-scope-projects.ts#useScopeProjects|query|useQuery|1
src/app/(app)/components/project-scope/use-scope-projects.ts#useScopeProjects|query|useQuery|2
src/app/(app)/components/project-scope/use-scope-projects.ts#useSelectedProjectQuery|query-client|getQueryData|1
src/app/(app)/components/use-history-search-corpus.ts#useHistorySearchCorpus|query|useQuery|1
src/app/(app)/components/use-tag-search-group.ts#useTagSearchGroup|query|useQuery|1
src/app/(app)/tasks/components/agent-brief.tsx#AgentBrief|query|useQuery|1
src/app/(app)/tasks/components/agent-brief.tsx#AgentBrief|query|useQuery|2
src/app/(app)/tasks/components/agent-brief.tsx#AgentBrief|query|useQuery|3
src/app/(app)/tasks/components/similar-tasks-hint.tsx#SimilarTasksHint|query|useQuery|1
src/components/jobs/job-details/download-button.tsx#exportMarkdownFile|fetch|fetch|1
src/components/jobs/job-details/download-button.tsx#fetchSvgAsPngDataUrl|fetch|fetch|1
src/components/jobs/job-details/job-details-name.tsx#useJobDetailsNameController/submit|query-client|getQueryState|1
src/components/jobs/job-details/job-details-name.tsx#useJobDetailsNameController/submit|query-client|setQueryData|1
src/components/jobs/job-details/job-details.tsx#JobDetails/handleStatusUpdate|query-client|invalidateQueries|1
src/components/jobs/job-details/job-details.tsx#JobDetails|query-wrapper|getJobQueryOptions|1
src/components/jobs/job-details/job-details.tsx#JobDetails|query|useQuery|1
src/components/jobs/job-details/job-share-modal.tsx#JobShareModal/syncJobShare|query-client|getQueryState|1
src/components/jobs/job-details/job-share-modal.tsx#JobShareModal/syncJobShare|query-client|setQueryData|1
src/components/jobs/job-details/move-job-to-workspace-dialog.tsx#MoveJobToWorkspaceDialog/handleSubmit/<callback>|query-client|invalidateQueries|1
src/components/jobs/job-details/provide-input.tsx#ProvideInputForm/onSuccess|query-client|invalidateQueries|1
src/components/jobs/job-details/refund-request.tsx#RequestRefundButton/handleRefundRequest|query-client|getQueryState|1
src/components/jobs/job-details/refund-request.tsx#RequestRefundButton/handleRefundRequest|query-client|invalidateQueries|1
src/components/jobs/job-details/refund-request.tsx#RequestRefundButton/handleRefundRequest|query-client|setQueryData|1
src/components/notifications/notification-waiting-tasks.tsx#NeedsYouTasksRealtimeRefresh/<callback>|query-client|invalidateQueries|1
src/components/notifications/notification-waiting-tasks.tsx#NotificationWaitingTasks|query-wrapper|useNeedsYouTasks|1
src/components/notifications/notification-waiting-tasks.tsx#WaitingTaskAnswer/queryFn|query-client|invalidateQueries|1
src/components/notifications/notification-waiting-tasks.tsx#useNeedsYouTasks|query-wrapper|needsYouTasksQueryOptions|1
src/components/notifications/notification-waiting-tasks.tsx#useNeedsYouTasks|query|useQuery|1
src/lib/agents/mainnet-catalog.ts#getMainnetCoreAgents|use cache: remote|use cache: remote|1
src/queries/jobs.ts#getJobQueryOptions/queryFn|query-client|cancelQueries|1
src/queries/jobs.ts#getJobQueryOptions|query|queryOptions|1
src/queries/needs-you-tasks.ts#needsYouTasksQueryOptions|query|queryOptions|1
`,
  shared: `
src/app/(app)/components/activity/activity-model.ts#readActivity|fetch|fetch|1
src/app/(app)/components/sidebar/components/mailbox-unread.client.tsx#MailboxUnreadProvider|query-wrapper|useScopedQuery|1
src/components/documents/document-page.tsx#DocumentPage/fetchRemote|fetch|fetch|1
src/app/(app)/components/use-tag-search-group.ts#useTagSearchGroup|query-wrapper|useWorkspaceTags|1
src/app/(app)/components/project-scope/use-scope-projects.ts#useScopeProjects|map|Map|1
src/app/(app)/components/project-scope/use-scope-projects.ts#usePrefetchScopeProjects/<callback>|query-client|prefetchQuery|2
src/app/(app)/components/project-scope/use-scope-projects.ts#fetchScopeProject|fetch|fetch|1
src/app/(app)/account/components/passkey-settings.tsx#PasskeySettings|query|useQuery|1
src/app/(app)/account/components/preferences-section.tsx#PreferencesSection/<callback>|storage|getItem|1
src/app/(app)/account/components/preferences-section.tsx#PreferencesSection/handleLanguageChange|storage|removeItem|1
src/app/(app)/account/components/preferences-section.tsx#PreferencesSection/handleLanguageChange|storage|setItem|1
src/app/(app)/account/components/push-devices.tsx#PushDevices|query-wrapper|usePushDevices|1
src/app/(app)/account/components/signed-in-devices.tsx#SignedInDevices|query|useQuery|1
src/app/(app)/account/components/use-notification-delivery.ts#useNotificationDelivery/paint|query-client|setQueryData|1
src/app/(app)/account/components/use-notification-delivery.ts#useNotificationDelivery/releasePushIfSilent|query-client|getQueryData|1
src/app/(app)/account/components/use-notification-delivery.ts#useNotificationDelivery/setDeliveries|query-client|cancelQueries|1
src/app/(app)/account/components/use-notification-delivery.ts#useNotificationDelivery|query-wrapper|getMyPreferencesQueryOptions|1
src/app/(app)/account/components/use-notification-delivery.ts#useNotificationDelivery|query|useQuery|1
src/app/(app)/account/components/use-push-devices.ts#usePushDevices/mutationFn|query-client|cancelQueries|1
src/app/(app)/account/components/use-push-devices.ts#usePushDevices/mutationFn|query-client|setQueryData|1
src/app/(app)/account/components/use-push-devices.ts#usePushDevices|query-wrapper|getPushDevicesQueryOptions|1
src/app/(app)/account/components/use-push-devices.ts#usePushDevices|query|useQuery|1
src/app/(app)/ads/components/ads-new-campaign-dialog.tsx#AdsNewCampaignDialog|query|useQuery|1
src/app/(app)/agents/page.tsx#SokoBotsSection|map|Map|1
src/app/(app)/projects/[projectId]/page.tsx#ProjectDetailPage/<callback>|map|Map|1
src/app/(app)/projects/[projectId]/page.tsx#ProjectDetailPage/<callback>|map|Map|2
src/app/(app)/calendar/calendar-model.ts#foldCounts|map|Map|1
src/app/(app)/calendar/calendar-model.ts#majorityMonth|map|Map|1
src/app/(app)/calendar/calendar-model.ts#recurringMeetingIds|map|Map|1
src/app/(app)/calendar/components/calendar-month.tsx#CalendarMonth|map|Map|1
src/app/(app)/calendar/components/calendar-week.tsx#CalendarWeek|map|Map|1
src/app/(app)/calendar/components/use-run-changes.ts#useRunChanges|map|Map|1
src/app/(app)/calendar/components/workspace-calendar.tsx#WorkspaceCalendarView|map|Map|1
src/app/(app)/calendar/components/workspace-calendar.tsx#WorkspaceCalendarView/ownCalendar|storage|getItem|1
src/app/(app)/calendar/components/workspace-calendar.tsx#WorkspaceCalendarView/submitForm|storage|setItem|1
src/app/(app)/chat/catch-up/components/catch-up-briefing.tsx#useMarkRead/onError|query-client|setQueryData|1
src/app/(app)/chat/catch-up/components/catch-up-briefing.tsx#useMarkRead/onMutate|query-client|cancelQueries|1
src/app/(app)/chat/catch-up/components/catch-up-briefing.tsx#useMarkRead/onMutate|query-client|getQueryData|1
src/app/(app)/chat/catch-up/components/catch-up-briefing.tsx#useMarkRead/onMutate|query-client|setQueryData|1
src/app/(app)/chat/catch-up/components/catch-up-elsewhere-rooms.tsx#CatchUpElsewhereRooms|map|Map|1
src/app/(app)/chat/catch-up/components/catch-up-empty.tsx#CatchUpEmpty/refresh|query-client|invalidateQueries|1
src/app/(app)/chat/catch-up/components/catch-up-first-steps.ts#catchUpFirstStepsQuery|query|queryOptions|1
src/app/(app)/chat/catch-up/components/catch-up-view.tsx#CatchUpView|query-wrapper|catchUpFirstStepsQuery|1
src/app/(app)/chat/catch-up/components/catch-up-view.tsx#CatchUpView|query|useQuery|1
src/app/(app)/chat/catch-up/components/catch-up-view.tsx#CatchUpView|query|useQuery|2
src/app/(app)/chat/catch-up/components/decisions-view.tsx#DecisionsView|map|Map|1
src/app/(app)/chat/catch-up/components/saved-messages-view.tsx#SavedMessagesView|map|Map|1
src/app/(app)/chat/components/create-direct-dialog.tsx#CreateDirectDialog/<callback>|map|Map|1
src/app/(app)/chat/components/direct-away.tsx#DirectAway|query|useQuery|1
src/app/(app)/chat/components/direct-away.tsx#fetchAway|fetch|fetch|1
src/app/(app)/chat/components/persistent-room-view.tsx#PersistentRoomView|query|useQuery|1
src/app/(app)/chat/components/persistent-room-view.tsx#SelectedRoom|query|useQuery|1
src/app/(app)/chat/components/room-cache-provider.tsx#PaintedRoomProvider/<callback>|query-client|getQueryCache|1
src/app/(app)/chat/components/room-cache-provider.tsx#PaintedRoomProvider/<callback>|query-client|getQueryData|1
src/app/(app)/chat/components/room-cache-provider.tsx#PaintedRoomProvider/<callback>|query-client|subscribe|1
src/app/(app)/chat/components/room-composer-mention-lookup.ts#mentionLookupMapsFromCatalog|map|Map|1
src/app/(app)/chat/components/room-composer-mention-lookup.ts#mentionLookupMapsFromCatalog|map|Map|2
src/app/(app)/chat/components/room-composer-mention-lookup.ts#mentionLookupMapsFromCatalog|map|Map|3
src/app/(app)/chat/components/room-composer-mention-lookup.ts#mentionLookupMapsFromCatalog|map|Map|4
src/app/(app)/chat/components/room-composer-mention-lookup.ts#mentionLookupMapsFromCatalog|map|Map|5
src/app/(app)/chat/components/room-composer-mention-lookup.ts#mentionLookupMapsFromCatalog|map|Map|6
src/app/(app)/chat/components/room-composer-mention-lookup.ts#mergeLookupMap|map|Map|1
src/app/(app)/chat/components/room-helpers.ts#composerMentionDisplayNames|map|Map|1
src/app/(app)/chat/components/room-helpers.ts#composerMentionDisplayNames|map|Map|2
src/app/(app)/chat/components/room-helpers.ts#liveSokoBotFaces|map|Map|1
src/app/(app)/chat/components/room-helpers.ts#liveSokoBotFaces|map|Map|2
src/app/(app)/chat/components/room-helpers.ts#mergeMembershipVisibleRooms|map|Map|1
src/app/(app)/chat/components/room-message-row.tsx#messageImageGallery|map|Map|1
src/app/(app)/chat/components/room-message-task-link-cards.tsx#TaskLinkCard/queryFn|fetch|fetch|1
src/app/(app)/chat/components/room-message-task-link-cards.tsx#TaskLinkCard|query|useQuery|1
src/app/(app)/chat/components/rooms-client.tsx#RetainedRoomsClient|query|useQuery|1
src/app/(app)/chat/components/rooms-client.tsx#RoomView/<callback>|map|Map|1
src/app/(app)/chat/components/rooms-client.tsx#RoomView/<callback>|map|Map|2
src/app/(app)/chat/components/rooms-client.tsx#RoomView/<callback>|map|Map|3
src/app/(app)/chat/components/rooms-client.tsx#RoomView/<callback>|map|Map|4
src/app/(app)/chat/components/rooms-client.tsx#RoomView/<callback>|map|Map|5
src/app/(app)/chat/components/rooms-client.tsx#RoomView/<callback>|map|Map|6
src/app/(app)/chat/components/rooms-client.tsx#RoomView|query|useQuery|1
src/app/(app)/chat/components/soko-bot-connect-prompt.client.tsx#SokoBotConnectPrompt/dismiss|storage|setItem|1
src/app/(app)/chat/components/soko-bot-connect-prompt.client.tsx#SokoBotConnectPrompt|query|useQuery|1
src/app/(app)/chat/components/soko-bot-connect-prompt.client.tsx#fetchPrompt|fetch|fetch|1
src/app/(app)/chat/components/soko-bot-connect-prompt.client.tsx#readDismissed|storage|getItem|1
src/app/(app)/chat/components/soko-bot-uncertain-actions.tsx#SokoBotUncertainActions/handleSettle|query-client|invalidateQueries|1
src/app/(app)/chat/components/soko-bot-uncertain-actions.tsx#SokoBotUncertainActions|query|useQuery|1
src/app/(app)/chat/components/thread-list-panel.tsx#ThreadListPanel/handleMarkAllRead/isTargetActive|query-client|find|1
src/app/(app)/chat/components/thread-list-panel.tsx#ThreadListPanel/handleMarkAllRead/isTargetActive|query-client|getQueryCache|1
src/app/(app)/chat/components/thread-list-panel.tsx#ThreadListPanel/handleMarkAllRead|query-client|cancelQueries|1
src/app/(app)/chat/components/thread-list-panel.tsx#ThreadListPanel/handleMarkAllRead|query-client|setQueryData|1
src/app/(app)/chat/components/thread-list-panel.tsx#ThreadListPanel/handleMarkAllRead|query-client|setQueryData|2
src/app/(app)/chat/components/thread-list-panel.tsx#ThreadListPanel|query|useInfiniteQuery|1
src/app/(app)/chat/components/transcript-viewport.tsx#TranscriptViewport|map|Map|1
src/app/(app)/chat/hooks/use-clamped-overflow.tsx#ClampedOverflowProvider/<callback>|map|Map|1
src/app/(app)/chat/hooks/use-coworker-direct-room-stream.ts#readStoredStreamParentMessageId|storage|getItem|1
src/app/(app)/chat/hooks/use-coworker-direct-room-stream.ts#useCoworkerDirectRoomStream|map|Map|1
src/app/(app)/chat/hooks/use-coworker-direct-room-stream.ts#writeStoredStreamParentMessageId|storage|removeItem|1
src/app/(app)/chat/hooks/use-coworker-direct-room-stream.ts#writeStoredStreamParentMessageId|storage|setItem|1
src/app/(app)/chat/hooks/use-room-classic-outbound.ts#createQueueRefs|map|Map|1
src/app/(app)/chat/hooks/use-room-message-mutations.ts#useRoomMessageMutations/<callback>|map|Map|1
src/app/(app)/chat/hooks/use-room-message-mutations.ts#useRoomMessageMutations/<callback>|map|Map|2
src/app/(app)/chat/hooks/use-room-message-reactions.ts#useRoomMessageReactions/<callback>|map|Map|1
src/app/(app)/chat/hooks/use-room-message-reactions.ts#useRoomMessageReactions/handleToggleReaction/<callback>|map|Map|1
src/app/(app)/chat/hooks/use-room-message-reactions.ts#useRoomMessageReactions/handleToggleReaction|map|Map|1
src/app/(app)/chat/hooks/use-room-notification-deep-link.ts#useRoomNotificationDeepLink|map|Map|1
src/app/(app)/chat/hooks/use-room-read-receipts.ts#useRoomReadReceipts/<callback>/<callback>|map|Map|1
src/app/(app)/chat/hooks/use-room-read-receipts.ts#useRoomReadReceipts/<callback>|map|Map|1
src/app/(app)/chat/hooks/use-room-read-receipts.ts#useRoomReadReceipts|map|Map|1
src/app/(app)/chat/hooks/use-room-read-receipts.ts#useRoomReadReceipts|map|Map|2
src/app/(app)/chat/hooks/use-room-shell-roster.ts#useRoomShellRoster|query|useQuery|1
src/app/(app)/chat/utils/compose-draft-storage.ts#clearComposeDraft|storage|removeItem|1
src/app/(app)/chat/utils/compose-draft-storage.ts#getComposeDraft|storage|getItem|1
src/app/(app)/chat/utils/compose-draft-storage.ts#setComposeDraft|storage|removeItem|1
src/app/(app)/chat/utils/compose-draft-storage.ts#setComposeDraft|storage|setItem|1
src/app/(app)/chat/utils/merge-room-messages.ts#mergeMessagesWithStreamOverlay|map|Map|1
src/app/(app)/chat/utils/merge-room-messages.ts#mergeMessagesWithStreamOverlay|map|Map|2
src/app/(app)/chat/utils/merge-room-messages.ts#mergeRoomMessages|map|Map|1
src/app/(app)/chat/utils/outbound-sent-tick.ts#<module>|map|Map|1
src/app/(app)/chat/utils/room-mention-names.ts#roomMentionNames|map|Map|1
src/app/(app)/chat/utils/room-message-highlight.ts#<module>|map|Map|1
src/app/(app)/chat/utils/room-transcript-cache.ts#<module>|map|Map|1
src/app/(app)/chat/utils/room-transcript-cache.ts#<module>|map|Map|2
src/app/(app)/chat/utils/room-transcript-cache.ts#<module>|map|Map|3
src/app/(app)/chat/utils/room-transcript-cache.ts#<module>|map|Map|4
src/app/(app)/chat/utils/room-transcript-cache.ts#clear|query-client|removeQueries|1
src/app/(app)/chat/utils/room-transcript-cache.ts#evict|query-client|removeQueries|1
src/app/(app)/chat/utils/room-transcript-cache.ts#forWorkspace|query-client|setQueryData|1
src/app/(app)/chat/utils/room-transcript-cache.ts#get|query-client|getQueryData|1
src/app/(app)/chat/utils/room-transcript-cache.ts#prefetch/<callback>|query-client|setQueryData|1
src/app/(app)/chat/utils/room-transcript-cache.ts#update|query-client|setQueryData|1
src/app/(app)/company/components/fundraising-panel.tsx#FundraisingPanel|query-wrapper|useCompany|1
src/app/(app)/company/components/holidays-panel.tsx#HolidaysPanel|query-wrapper|useCompany|1
src/app/(app)/company/components/leave-meetings.tsx#MeetingsCheck|query-wrapper|useScopedQuery|1
src/app/(app)/company/components/person-sheet.tsx#PersonSheet/save|query-client|invalidateQueries|1
src/app/(app)/company/components/person-sheet.tsx#PersonSheet|query-wrapper|useScopedQuery|1
src/app/(app)/company/components/profile-panel.tsx#ProfilePanel|query-wrapper|useCompany|1
src/app/(app)/company/components/team-panel.tsx#TeamPanel|query-wrapper|useCompany|1
src/app/(app)/company/data-rooms/[id]/data-room-activity.tsx#DataRoomActivity|query-wrapper|useScopedInfiniteQuery|1
src/app/(app)/company/data-rooms/[id]/data-room-client.tsx#DataRoomClient|query-wrapper|useScopedQuery|1
src/app/(app)/company/data-rooms/[id]/data-room-colleagues.tsx#DataRoomColleagues|query|useQuery|1
src/app/(app)/company/data-rooms/[id]/data-room-contents.tsx#orderEntries|map|Map|1
src/app/(app)/company/data-rooms/[id]/data-room-questions.tsx#DataRoomQuestions/<callback>/<callback>|query-client|invalidateQueries|1
src/app/(app)/company/data-rooms/[id]/data-room-questions.tsx#DataRoomQuestions|query-wrapper|useScopedQuery|1
src/app/(app)/company/data-rooms/data-rooms-list.tsx#DataRoomsList|query-wrapper|useScopedQuery|1
src/app/(app)/company/data-rooms/data-rooms-list.tsx#MakeRoomDialog|query-wrapper|useScopedQuery|1
src/app/(app)/company/use-company.ts#useCompanyWrite/run|query-client|invalidateQueries|1
src/app/(app)/company/use-company.ts#useCompany|query-wrapper|useScopedQuery|1
src/app/(app)/competitors/components/competitors-findings.tsx#CompetitorsFindings|map|Map|1
src/app/(app)/competitors/components/competitors-this-week.tsx#CompetitorsThisWeek|map|Map|1
src/app/(app)/competitors/components/competitors-this-week.tsx#CompetitorsThisWeek|map|Map|2
src/app/(app)/competitors/components/competitors-watch-list.tsx#CompetitorsWatchList|map|Map|1
src/app/(app)/components/go-to-search-groups.tsx#GoToSearchList|query-wrapper|useScopeProjects|1
src/app/(app)/components/go-to-search-groups.tsx#useScheduleAndCoworkerSearch|query|useQuery|1
src/app/(app)/components/go-to-search-groups.tsx#useScheduleAndCoworkerSearch|query|useQuery|2
src/app/(app)/components/go-to-search-groups.tsx#useTeammateSearch|query|useQuery|1
src/app/(app)/components/notification-browser-permission-primer.tsx#NotificationBrowserPermissionPrimer|query-wrapper|getMyPreferencesQueryOptions|1
src/app/(app)/components/notification-browser-permission-primer.tsx#NotificationBrowserPermissionPrimer|query|useQuery|1
src/app/(app)/components/project-scope/project-scope-menu.tsx#ProjectScopeMenu|query-wrapper|useScopeProjects|1
src/app/(app)/components/project-scope/project-scope-picker.tsx#ProjectScopePicker|query-wrapper|useScopeProjects|1
src/app/(app)/components/project-scope/use-scope-projects.ts#useHasAnyScopeProject|query-wrapper|usePinnedProjects|1
src/app/(app)/components/project-scope/use-scope-projects.ts#useScopeProjects|query-wrapper|usePinnedProjects|1
src/app/(app)/components/project-scope/use-scope-projects.ts#useSelectedProjectQuery|query|useQuery|1
src/app/(app)/components/sidebar/components/feature-badges.tsx#FeatureBadgesProvider/<callback>/setStage/<callback>|map|Map|1
src/app/(app)/components/sidebar/components/feature-badges.tsx#FeatureBadgesProvider|map|Map|1
src/app/(app)/components/sidebar/components/feature-badges.tsx#FeatureBadgesProvider|map|Map|2
src/app/(app)/components/sidebar/components/feature-badges.tsx#MarkSeenOnOpen|query-wrapper|useCampaigns|1
src/app/(app)/components/sidebar/components/feature-badges.tsx#useCampaigns|query|useQuery|1
src/app/(app)/components/sidebar/components/feature-badges.tsx#useNewBadgeState|query-wrapper|useCampaigns|1
src/app/(app)/components/sidebar/components/order-sidebar-projects.ts#orderSidebarProjects|map|Map|1
src/app/(app)/components/use-calendar-event-search-group.ts#useCalendarEventSearchGroup|query|useQuery|1
src/app/(app)/components/use-contact-search-group.ts#useContactSearchGroup|query|useQuery|1
src/app/(app)/components/use-file-search-group.ts#useFileSearchGroup|query|useQuery|1
src/app/(app)/account/components/authorized-clients.tsx#OAuthAuthorizedClients/handleRevoke|query-client|cancelQueries|1
src/app/(app)/account/components/authorized-clients.tsx#OAuthAuthorizedClients/handleRevoke|query-client|cancelQueries|2
src/app/(app)/account/components/authorized-clients.tsx#OAuthAuthorizedClients/handleRevoke|query-client|setQueryData|1
src/app/(app)/account/components/authorized-clients.tsx#OAuthAuthorizedClients|query|useQuery|1
src/app/(app)/connections/components/connections-list.client.tsx#ConnectionsList|map|Map|1
src/hooks/effects/use-remember-calendar-view.ts#lastCalendarPath|storage|getItem|1
src/hooks/effects/use-remember-calendar-view.ts#useRememberCalendarView/<callback>|storage|setItem|1
src/app/(app)/contacts/components/use-companies-state.ts#useCompaniesState/refresh|query-client|invalidateQueries|1
src/app/(app)/contacts/components/use-companies-state.ts#useCompaniesState/refresh|query-client|invalidateQueries|2
src/app/(app)/contacts/components/use-companies-state.ts#useCompaniesState|map|Map|1
src/app/(app)/contacts/components/use-companies-state.ts#useCompaniesState|query-wrapper|useCompanies|1
src/app/(app)/contacts/components/use-companies-state.ts#useCompaniesState|query-wrapper|useCompanyLists|1
src/app/(app)/contacts/components/company-header.tsx#CompanyHeader|query-wrapper|useContactCompany|1
src/app/(app)/contacts/components/company-header.tsx#CompanyListsMenu/toggle|query-client|invalidateQueries|1
src/app/(app)/contacts/components/company-header.tsx#CompanyListsMenu/toggle|query-client|invalidateQueries|2
src/app/(app)/contacts/components/company-header.tsx#CompanyListsMenu/toggle|query-client|invalidateQueries|3
src/app/(app)/contacts/components/company-header.tsx#CompanyListsMenu|query-wrapper|useCompanyLists|1
src/app/(app)/contacts/components/company-header.tsx#EditCompanyDialog/handleSubmit|query-client|invalidateQueries|1
src/app/(app)/contacts/components/company-header.tsx#Plans|map|Map|1
src/app/(app)/contacts/components/contact-list-dialog.tsx#ContactListDialog/handleSubmit|query-client|invalidateQueries|1
src/app/(app)/contacts/components/contact-panel.tsx#ActivitySection|query|useInfiniteQuery|1
src/app/(app)/contacts/components/contact-panel.tsx#ContactPanel|query|useQuery|1
src/app/(app)/contacts/components/contact-panel.tsx#MergeBanner|query|useQuery|1
src/app/(app)/contacts/components/contact-panel.tsx#PanelBody/enrich|query-client|invalidateQueries|1
src/app/(app)/contacts/components/contact-panel.tsx#TimelineSection|query|useInfiniteQuery|1
src/app/(app)/contacts/components/contacts-grid.tsx#useColumnWidths/<callback>|storage|getItem|1
src/app/(app)/contacts/components/contacts-grid.tsx#useColumnWidths/save/<callback>|storage|setItem|1
src/app/(app)/contacts/components/contacts-map.tsx#ContactsMap|query-wrapper|useContactMap|1
src/app/(app)/contacts/components/contacts-map.tsx#useOutline|query|useQuery|1
src/app/(app)/contacts/components/contacts-workspace.tsx#ContactsWorkspace/deleteList|query-client|invalidateQueries|1
src/app/(app)/contacts/components/contacts-workspace.tsx#ContactsWorkspace/markNotSame|query-client|invalidateQueries|1
src/app/(app)/contacts/components/contacts-workspace.tsx#ContactsWorkspace|query-wrapper|useContactDuplicates|1
src/app/(app)/contacts/components/contacts-workspace.tsx#ContactsWorkspace|query-wrapper|useContactLists|1
src/app/(app)/contacts/components/contacts-workspace.tsx#ContactsWorkspace|query-wrapper|useContactMap|1
src/app/(app)/contacts/components/contacts-workspace.tsx#ContactsWorkspace|query-wrapper|useContactOrganizations|1
src/app/(app)/contacts/components/contacts-workspace.tsx#ContactsWorkspace|query-wrapper|useContactRows|1
src/app/(app)/contacts/components/contacts-workspace.tsx#ContactsWorkspace|query-wrapper|useQuietCount|1
src/app/(app)/contacts/components/import-contacts-dialog.tsx#ImportContactsDialog/chooseTable|query-client|fetchQuery|1
src/app/(app)/contacts/components/import-contacts-dialog.tsx#ImportContactsDialog|query|useQuery|1
src/app/(app)/contacts/components/import-contacts-dialog.tsx#ImportContactsDialog|query|useQuery|2
src/app/(app)/contacts/components/list-overview.tsx#ListOverview|query-wrapper|useContactBreakdown|1
src/app/(app)/contacts/components/list-suggestions.tsx#ListSuggestions/<callback>|query-client|invalidateQueries|1
src/app/(app)/contacts/components/list-suggestions.tsx#ListSuggestions/<callback>|query-client|setQueryData|1
src/app/(app)/contacts/components/list-suggestions.tsx#ListSuggestions/decide/hide|query-client|setQueryData|1
src/app/(app)/contacts/components/list-suggestions.tsx#ListSuggestions/decide|query-client|cancelQueries|1
src/app/(app)/contacts/components/list-suggestions.tsx#ListSuggestions/decide|query-client|invalidateQueries|1
src/app/(app)/contacts/components/list-suggestions.tsx#ListSuggestions|query|useQuery|1
src/app/(app)/contacts/components/use-contact-archive.ts#useContactArchive/archive|query-client|cancelQueries|1
src/app/(app)/contacts/components/use-contact-archive.ts#useContactArchive/archive|query-client|setQueriesData|1
src/app/(app)/contacts/components/use-contact-update.ts#useImportanceUpdate/setImportance|query-client|invalidateQueries|1
src/app/(app)/contacts/components/use-contact-update.ts#useImportanceUpdate/setImportance|query-client|invalidateQueries|2
src/app/(app)/contacts/components/use-contact-update.ts#useListToggle/toggleList|query-client|cancelQueries|1
src/app/(app)/contacts/components/use-contact-update.ts#useListToggle/toggleList|query-client|cancelQueries|2
src/app/(app)/contacts/components/use-contact-update.ts#writeSavedContact|query-client|invalidateQueries|1
src/app/(app)/contacts/components/use-contact-update.ts#writeSavedContact|query-client|invalidateQueries|2
src/app/(app)/contacts/components/use-contact-update.ts#writeSavedContact|query-client|invalidateQueries|3
src/app/(app)/contacts/components/use-contact-update.ts#writeSavedContact|query-client|invalidateQueries|4
src/app/(app)/contacts/components/use-contact-update.ts#writeSavedContact|query-client|invalidateQueries|5
src/app/(app)/contacts/components/use-contact-update.ts#writeSavedContact|query-client|invalidateQueries|6
src/app/(app)/contacts/components/use-contact-update.ts#writeSavedContact|query-client|invalidateQueries|7
src/app/(app)/contacts/components/use-contact-update.ts#writeSavedContact|query-client|invalidateQueries|8
src/app/(app)/contacts/components/use-contacts-data.ts#refreshContacts|query-client|invalidateQueries|1
src/app/(app)/contacts/components/use-contacts-data.ts#refreshContacts|query-client|invalidateQueries|10
src/app/(app)/contacts/components/use-contacts-data.ts#refreshContacts|query-client|invalidateQueries|11
src/app/(app)/contacts/components/use-contacts-data.ts#refreshContacts|query-client|invalidateQueries|12
src/app/(app)/contacts/components/use-contacts-data.ts#refreshContacts|query-client|invalidateQueries|2
src/app/(app)/contacts/components/use-contacts-data.ts#refreshContacts|query-client|invalidateQueries|3
src/app/(app)/contacts/components/use-contacts-data.ts#refreshContacts|query-client|invalidateQueries|4
src/app/(app)/contacts/components/use-contacts-data.ts#refreshContacts|query-client|invalidateQueries|5
src/app/(app)/contacts/components/use-contacts-data.ts#refreshContacts|query-client|invalidateQueries|6
src/app/(app)/contacts/components/use-contacts-data.ts#refreshContacts|query-client|invalidateQueries|7
src/app/(app)/contacts/components/use-contacts-data.ts#refreshContacts|query-client|invalidateQueries|8
src/app/(app)/contacts/components/use-contacts-data.ts#refreshContacts|query-client|invalidateQueries|9
src/app/(app)/contacts/components/use-contacts-data.ts#useCompanies|query|useQuery|1
src/app/(app)/contacts/components/use-contacts-data.ts#useCompanyLists|query|useQuery|1
src/app/(app)/contacts/components/use-contacts-data.ts#useContactBreakdown|query|useQuery|1
src/app/(app)/contacts/components/use-contacts-data.ts#useContactCompany|query|useQuery|1
src/app/(app)/contacts/components/use-contacts-data.ts#useContactDuplicates|query|useQuery|1
src/app/(app)/contacts/components/use-contacts-data.ts#useContactLists|query|useQuery|1
src/app/(app)/contacts/components/use-contacts-data.ts#useContactMap|query|useQuery|1
src/app/(app)/contacts/components/use-contacts-data.ts#useContactOrganizations|query|useQuery|1
src/app/(app)/contacts/components/use-contacts-data.ts#useContactRows|query|useInfiniteQuery|1
src/app/(app)/contacts/components/use-contacts-data.ts#useQuietCount|query|useQuery|1
src/app/(app)/contacts/components/use-contacts-data.ts#useTeammates|query|useQuery|1
src/app/(app)/contacts/components/use-contacts-data.ts#writeContact|query-client|setQueriesData|1
src/app/(app)/contacts/components/use-contacts-data.ts#writeContact|query-client|setQueriesData|2
src/app/(app)/contacts/contacts-view.ts#<module>|map|Map|1
src/app/(app)/contacts/contacts-view.ts#contactEmails|map|Map|1
src/app/(app)/drive/components/drive-all-files-panel.tsx#DriveAllFilesPanel|query-wrapper|useDriveCatalog|1
src/app/(app)/drive/components/drive-all-files-panel.tsx#DriveAllFilesPanel|query-wrapper|useDriveCatalog|2
src/app/(app)/drive/components/drive-all-files-panel.tsx#DriveAllFilesPanel|query-wrapper|useScopedQuery|1
src/app/(app)/drive/components/drive-all-files-panel.tsx#DriveAllFilesPanel|query-wrapper|useScopedQuery|2
src/app/(app)/drive/components/drive-all-files-panel.tsx#DriveAllFilesPanel|query-wrapper|useScopedQuery|3
src/app/(app)/drive/components/drive-folder-readme.tsx#DriveFolderReadme|query-wrapper|useScopedQuery|1
src/app/(app)/drive/components/drive-make-transcript.tsx#DriveMakeTranscript|query-wrapper|useScopedQuery|1
src/app/(app)/drive/components/drive-recents-list.utils.ts#buildDriveRecentsDayGroups|map|Map|1
src/app/(app)/drive/components/drive-recents-panel.tsx#DriveRecentsPanel|query-wrapper|useScopedInfiniteQuery|1
src/app/(app)/(welcome)/components/home-continue.client.tsx#HomeContinue|query-wrapper|useScopedQuery|1
src/app/(app)/drive/components/drive-recents-tag-filter.tsx#DriveRecentsTagFilter|query-wrapper|useWorkspaceTags|1
src/app/(app)/drive/components/use-drive-catalog.ts#useDriveCatalog|query-wrapper|useScopedInfiniteQuery|1
src/app/(app)/drive/components/drive-tasks-filters.tsx#DriveTasksFilters|query-wrapper|useScopedInfiniteQuery|1
src/app/(app)/drive/components/drive-tasks-filters.tsx#DriveTasksFilters|query-wrapper|useScopedInfiniteQuery|2
src/app/(app)/drive/components/google-sheet-bar.tsx#GoogleSheetBar|query-wrapper|useScopedQuery|1
src/app/(app)/drive/components/markdown-download-menu.tsx#readExportableText|fetch|fetch|1
src/app/(app)/drive/drive-page-client.tsx#DrivePageWorkspace|query-wrapper|useScopedInfiniteQuery|1
src/app/(app)/drive/drive-page-client.tsx#DrivePageWorkspace|query-wrapper|useScopedInfiniteQuery|2
src/app/(app)/drive/drive-page-client.tsx#DrivePageWorkspace|query-wrapper|useScopedInfiniteQuery|3
src/app/(app)/drive/drive-page-client.tsx#DrivePageWorkspace|query-wrapper|useScopedQuery|1
src/app/(app)/drive/drive-page-client.tsx#DrivePageWorkspace|query-wrapper|useScopedQuery|2
src/app/(app)/drive/tables/table-attach-dialog.tsx#TableAttachDialog|query|useInfiniteQuery|1
src/app/(app)/drive/tables/table-editor.tsx#TableEditor|query|useQuery|1
src/app/(app)/drive/tables/table-editor.tsx#TableWorkspace/<callback>|storage|getItem|1
src/app/(app)/drive/tables/table-editor.tsx#TableWorkspace/applied/<callback>|map|Map|1
src/app/(app)/drive/tables/table-editor.tsx#TableWorkspace/applied|query-client|setQueryData|1
src/app/(app)/drive/tables/table-editor.tsx#TableWorkspace/getRows|query-client|getQueryData|1
src/app/(app)/drive/tables/table-editor.tsx#TableWorkspace/handleColumnMove/<callback>|query-client|setQueriesData|1
src/app/(app)/drive/tables/table-editor.tsx#TableWorkspace/latestTable|query-client|getQueriesData|1
src/app/(app)/drive/tables/table-editor.tsx#TableWorkspace/refresh|query-client|invalidateQueries|1
src/app/(app)/drive/tables/table-editor.tsx#TableWorkspace/refresh|query-client|invalidateQueries|2
src/app/(app)/drive/tables/table-editor.tsx#TableWorkspace/refresh|query-client|invalidateQueries|3
src/app/(app)/drive/tables/table-editor.tsx#TableWorkspace/savePrefs|storage|setItem|1
src/app/(app)/drive/tables/table-editor.tsx#TableWorkspace|query|useInfiniteQuery|1
src/app/(app)/drive/tables/table-editor.tsx#TableWorkspace|query|useQuery|1
src/app/(app)/drive/tables/table-editor.tsx#TableWorkspace|query|useQuery|2
src/app/(app)/drive/tables/table-mutations.ts#createTableMutations|map|Map|1
src/app/(app)/drive/tables/tables-page.tsx#TablesPage|query|useQuery|1
src/app/(app)/drive/tables/use-column-layout.ts#useColumnLayout/latestTable|query-client|getQueriesData|1
src/app/(app)/drive/tables/use-column-layout.ts#useColumnLayout/save|query-client|invalidateQueries|1
src/app/(app)/drive/tables/use-column-layout.ts#useColumnLayout/save|query-client|setQueriesData|1
src/app/(app)/drive/tables/use-sheet.tsx#useSheet/apply|map|Map|1
src/app/(app)/drive/tables/use-sheet.tsx#useSheet/deleteRows|map|Map|1
src/app/(app)/drive/tables/use-sheet.tsx#useSheet/revert|map|Map|1
src/app/(app)/drive/tables/use-sheet.tsx#useSheet/revert|map|Map|2
src/app/(app)/drive/tables/use-sheet.tsx#useSheet|map|Map|1
src/app/(app)/fundraising/components/find-investors.tsx#FindInvestors/<callback>|query-client|invalidateQueries|1
src/app/(app)/fundraising/components/find-investors.tsx#FindInvestors/decide/hide|query-client|setQueryData|1
src/app/(app)/fundraising/components/find-investors.tsx#FindInvestors/decide|query-client|cancelQueries|1
src/app/(app)/fundraising/components/find-investors.tsx#FindInvestors/decide|query-client|invalidateQueries|1
src/app/(app)/fundraising/components/find-investors.tsx#FindInvestors/decide|query-client|invalidateQueries|2
src/app/(app)/fundraising/components/find-investors.tsx#FindInvestors|query-wrapper|useInvestorSuggestions|1
src/app/(app)/fundraising/components/find-investors.tsx#useInvestorSuggestions|query-wrapper|useScopedQuery|1
src/app/(app)/fundraising/components/fundraising-board.tsx#FundraisingBoard|query-wrapper|useFundraisingPipeline|1
src/app/(app)/fundraising/components/fundraising-board.tsx#FundraisingBoard|query-wrapper|useOrganizationMembers|1
src/app/(app)/fundraising/components/intro-cell.tsx#IntroAskDialog/write|query-client|invalidateQueries|1
src/app/(app)/fundraising/components/intro-cell.tsx#IntroAskDialog/write|query-client|invalidateQueries|2
src/app/(app)/fundraising/components/outreach.tsx#Outreach/draft|query-client|invalidateQueries|1
src/app/(app)/fundraising/components/outreach.tsx#Outreach|query-wrapper|useWarmPaths|1
src/app/(app)/fundraising/components/warm-paths.tsx#WarmPaths/research|query-client|setQueryData|1
src/app/(app)/fundraising/components/warm-paths.tsx#WarmPaths|query-wrapper|useWarmPaths|1
src/app/(app)/fundraising/components/warm-paths.tsx#useWarmPaths|query-wrapper|useScopedQuery|1
src/app/(app)/fundraising/use-fundraising.ts#useFundraisingAccess|query-wrapper|useScopedQuery|1
src/app/(app)/fundraising/use-fundraising.ts#useFundraisingPipeline|query-wrapper|useScopedQuery|1
src/app/(app)/fundraising/use-fundraising.ts#useOrganizationMembers|query-wrapper|useScopedQuery|1
src/app/(app)/fundraising/use-fundraising.ts#useProspectUpdate/run|query-client|getQueryData|1
src/app/(app)/fundraising/use-fundraising.ts#useProspectUpdate/run|query-client|setQueryData|1
src/app/(app)/fundraising/use-fundraising.ts#useProspectUpdate/write|query-client|setQueryData|1
src/app/(app)/history/utils/group-soko-bot-turns.ts#groupSokoBotTurns|map|Map|1
src/app/(app)/mailboxes/[id]/threads/[threadId]/email-actions.client.tsx#EmailActionsProvider|map|Map|1
src/app/(app)/newsletter/issues/issue-preview.tsx#NewsletterIssuePreview/queryFn|fetch|fetch|1
src/app/(app)/newsletter/issues/issue-preview.tsx#NewsletterIssuePreview|query|useQuery|1
src/app/(app)/newsletter/sending-domain-card.tsx#ConnectedDomain|query-wrapper|useDomainConnect|1
src/app/(app)/newsletter/subscribers/add-from-contacts-dialog.tsx#AddFromContactsDialog|query-wrapper|useContactLists|1
src/app/(app)/newsletter/subscribers/add-from-contacts-dialog.tsx#AddFromContactsDialog|query-wrapper|useContactRows|1
src/app/(app)/newsletter/use-domain-connect.ts#useDomainConnect/queryFn|fetch|fetch|1
src/app/(app)/newsletter/use-domain-connect.ts#useDomainConnect|query|useQuery|1
src/app/(app)/personal-assistant/components/chat/message-row.tsx#collapseDelegations|map|Map|1
src/app/(app)/personal-assistant/components/chat/turn-explain.tsx#TurnExplain/queryFn|fetch|fetch|1
src/app/(app)/personal-assistant/components/chat/turn-explain.tsx#TurnExplain|query|useQuery|1
src/app/(app)/personal-assistant/components/chat/use-soko-bot-state.ts#useSokoBotState/<callback>|fetch|fetch|1
src/app/(app)/personal-assistant/components/console/tool-connectors.client.tsx#ToolConnectors|map|Map|1
src/app/(app)/personal-assistant/components/console/tool-connectors.client.tsx#ToolConnectors|query-wrapper|useCatalog|1
src/app/(app)/personal-assistant/components/console/tool-connectors.client.tsx#useCatalog|query|useQuery|1
src/app/(app)/personal-assistant/components/skills-section.client.tsx#SkillsSection/goToPage|query-client|fetchQuery|1
src/app/(app)/personal-assistant/components/skills-section.client.tsx#SkillsSection|query|useQuery|1
src/app/(app)/projects/components/brand-kit-download-button.tsx#logoType|fetch|fetch|1
src/app/(app)/projects/components/image-studio/image-studio.tsx#ImageStudio/downloadArchive|map|Map|1
src/app/(app)/projects/components/image-studio/image-studio.tsx#ImageStudio/handleDownloadBatch/<callback>|map|Map|1
src/app/(app)/projects/components/image-studio/studio-ad-download.ts#fetchStudioAd|fetch|fetch|1
src/app/(app)/projects/components/image-studio/studio-ad-headline.ts#<module>|map|Map|1
src/app/(app)/projects/components/image-studio/studio-ad-headline.ts#loadHeadlineFont/loadFaces|fetch|fetch|1
src/app/(app)/projects/components/image-studio/studio-batch-compare.tsx#StudioBatchCompareButton|query|useQuery|1
src/app/(app)/projects/components/image-studio/studio-chat.tsx#StudioChat/<callback>|storage|getItem|1
src/app/(app)/projects/components/image-studio/studio-chat.tsx#StudioChat/rememberSession|storage|removeItem|1
src/app/(app)/projects/components/image-studio/studio-chat.tsx#StudioChat/rememberSession|storage|setItem|1
src/app/(app)/projects/components/image-studio/studio-chat.tsx#StudioConversation/<callback>|fetch|fetch|1
src/app/(app)/projects/components/image-studio/studio-compare.tsx#StudioCompare/handlePick|query-client|invalidateQueries|1
src/app/(app)/projects/components/image-studio/studio-compare.tsx#StudioCompare|query|useQuery|1
src/app/(app)/projects/components/image-studio/studio-gallery.tsx#StudioGallery|map|Map|1
src/app/(app)/projects/components/image-studio/studio-image.tsx#StudioImage/classify|fetch|fetch|1
src/app/(app)/projects/components/image-studio/studio-model-scoreboard.tsx#ModelScores|query|useQuery|1
src/app/(app)/projects/components/image-studio/studio-wall-layout.ts#orderColumnCards|map|Map|1
src/app/(app)/projects/components/image-studio/use-studio-chat-intent.ts#readIntent|storage|getItem|1
src/app/(app)/projects/components/image-studio/use-studio-chat-intent.ts#useStudioChatIntent/<callback>|storage|removeItem|1
src/app/(app)/projects/components/image-studio/use-studio-chat-intent.ts#useStudioChatIntent/<callback>|storage|setItem|1
src/app/(app)/projects/components/image-studio/use-studio-state.ts#useStudioState/<callback>|fetch|fetch|1
src/app/(app)/projects/components/image-studio/use-studio-state.ts#useStudioState/<callback>|fetch|fetch|2
src/app/(app)/projects/components/project-detail-pin-button.tsx#ProjectDetailPinButton|query-wrapper|usePinnedProjects|1
src/app/(app)/projects/components/project-pin-button.tsx#ProjectPinButton/toggle/<callback>|query-client|invalidateQueries|1
src/app/(app)/projects/components/project-social-accounts.tsx#ProjectSocialAccounts|map|Map|1
src/app/(app)/projects/components/social-posts/posting-activity.ts#contributionCalendar|map|Map|1
src/app/(app)/projects/components/social-posts/posting-activity.ts#fillActivityRange|map|Map|1
src/app/(app)/projects/components/social-posts/project-social-posts.tsx#ProjectSocialPosts/handleConfirmBulkApprove|map|Map|1
src/app/(app)/projects/components/social-posts/project-social-posts.tsx#ProjectSocialPosts/toggleApproveSelection/<callback>|map|Map|1
src/app/(app)/projects/components/social-posts/project-social-posts.tsx#ProjectSocialPosts|map|Map|1
src/app/(app)/projects/components/social-posts/social-post-composer-dialog.tsx#SocialPostComposerDialog|map|Map|1
src/app/(app)/projects/components/social-posts/social-post-composer-dialog.tsx#SocialPostComposerDialog|map|Map|2
src/app/(app)/projects/components/social-posts/social-post-composer-dialog.tsx#SocialPostComposerDialog|query|useQueries|1
src/app/(app)/projects/components/social-posts/social-post-composer-dialog.tsx#SocialPostComposerDialog|query|useQuery|1
src/app/(app)/projects/components/social-posts/social-post-composer-dialog.tsx#SocialPostComposerDialog|query|useQuery|2
src/app/(app)/projects/components/social-posts/social-post-composer-dialog.tsx#SocialPostComposerDialog|query|useQuery|3
src/app/(app)/projects/components/social-posts/social-post-quote-picker.tsx#SocialPostQuotePicker|query|useInfiniteQuery|1
src/app/(app)/projects/components/social-posts/social-post-statistics.tsx#SocialPostStatistics/enqueueRefresh|query-client|invalidateQueries|1
src/app/(app)/projects/components/social-posts/social-post-statistics.tsx#SocialPostStatistics/queryFn|fetch|fetch|1
src/app/(app)/projects/components/social-posts/social-post-statistics.tsx#SocialPostStatistics|map|Map|1
src/app/(app)/projects/components/social-posts/social-post-statistics.tsx#SocialPostStatistics|query|useInfiniteQuery|1
src/app/(app)/projects/components/use-project-menu-actions.ts#useProjectMenuActions/refresh|query-client|invalidateQueries|1
src/app/(app)/projects/components/use-project-menu-actions.ts#useProjectMenuActions/refresh|query-client|invalidateQueries|2
src/app/(app)/projects/project-brand-job.ts#hasProjectBrandAutoStartAttempted|storage|getItem|1
src/app/(app)/projects/project-brand-job.ts#markProjectBrandAutoStartAttempted|storage|setItem|1
src/app/(app)/projects/project-brand-job.ts#projectBrandJobCallbacks/onStarted|storage|setItem|1
src/app/(app)/projects/project-brand-job.ts#readAttempt|storage|getItem|1
src/app/(app)/projects/project-brand-job.ts#readRaw|storage|getItem|1
src/app/(app)/projects/project-brand-job.ts#removeStored|storage|removeItem|1
src/app/(app)/projects/project-brand-job.ts#saveFailedProjectBrandGeneration|storage|setItem|1
src/app/(app)/projects/project-brand-job.ts#savePendingProjectBrandJob|storage|setItem|1
src/app/(app)/seo/components/seo-action-counts.ts#seoFixesQueue|map|Map|1
src/app/(app)/seo/components/seo-action-impact-model.ts#withFreshSeoActionImpact|map|Map|1
src/app/(app)/seo/components/seo-agent-steps.tsx#SeoStepRow|query-wrapper|useSeoConnectionStatus|1
src/app/(app)/seo/components/seo-analysis-market-model.ts#editSeoAnalysisKeywords|map|Map|1
src/app/(app)/seo/components/seo-analysis-market-model.ts#initialSeoAnalysisMarket|map|Map|1
src/app/(app)/seo/components/seo-analysis-market-model.ts#readSeoAnalysisOptions|storage|getItem|1
src/app/(app)/seo/components/seo-analysis-market-model.ts#saveSeoAnalysisOptions|storage|setItem|1
src/app/(app)/seo/components/seo-article-dates-model.ts#seoArticleHistory|map|Map|1
src/app/(app)/seo/components/seo-article-dates-model.ts#seoArticleHistory|map|Map|2
src/app/(app)/seo/components/seo-brand-model.ts#seoSiteBrandSplit|map|Map|1
src/app/(app)/seo/components/seo-brand-model.ts#seoSiteBrandSplit|map|Map|2
src/app/(app)/seo/components/seo-competitors-model.ts#competitorKeywordOptions|map|Map|1
src/app/(app)/seo/components/seo-competitors-model.ts#competitorPageOptions|map|Map|1
src/app/(app)/seo/components/seo-competitors-model.ts#mergeSiteKeywords|map|Map|1
src/app/(app)/seo/components/seo-focus-pages-model.ts#seoPagesByHost|map|Map|1
src/app/(app)/seo/components/seo-focus-pages.tsx#SeoFocusPages|map|Map|1
src/app/(app)/seo/components/seo-github-dialog.tsx#SeoGithubDialog/onSuccess|query-client|setQueryData|1
src/app/(app)/seo/components/seo-github-dialog.tsx#SeoGithubDialog|query|useQuery|1
src/app/(app)/seo/components/seo-google-connection.tsx#GoogleConnectionStep|query-wrapper|useSeoConnectionStatus|1
src/app/(app)/seo/components/seo-google-connection.tsx#GoogleConnectionStep|query-wrapper|useSeoConnectionStatus|2
src/app/(app)/seo/components/seo-index-triage-model.ts#seoIndexAssessments|map|Map|1
src/app/(app)/seo/components/seo-keyword-rows-model.ts#keywordGroups/<callback>|map|Map|1
src/app/(app)/seo/components/seo-keyword-rows-model.ts#keywordGroups|map|Map|1
src/app/(app)/seo/components/seo-keyword-rows-model.ts#keywordGroups|map|Map|2
src/app/(app)/seo/components/seo-keyword-shortlist.ts#activeSeasonalStatusByKeyword|map|Map|1
src/app/(app)/seo/components/seo-keyword-shortlist.ts#assessKeywordIdeas|map|Map|1
src/app/(app)/seo/components/seo-market-suggestions.ts#keywordDemand|map|Map|1
src/app/(app)/seo/components/seo-markets-model.ts#seoMarketEvidence|map|Map|1
src/app/(app)/seo/components/seo-measurements.tsx#SeoMeasurements|query-wrapper|useSeoConnectionStatus|1
src/app/(app)/seo/components/seo-overview-model.ts#measuresOutsideToolRanges|map|Map|1
src/app/(app)/seo/components/seo-overview-model.ts#measuresOutsideToolRanges|map|Map|2
src/app/(app)/seo/components/seo-overview-model.ts#pageDetailGuidanceRows|map|Map|1
src/app/(app)/seo/components/seo-overview-model.ts#pageDetailItems|map|Map|1
src/app/(app)/seo/components/seo-overview-model.ts#pageDetailReferences|map|Map|1
src/app/(app)/seo/components/seo-overview-model.ts#seoOverviewModel|map|Map|1
src/app/(app)/seo/components/seo-overview-model.ts#seoOverviewModel|map|Map|2
src/app/(app)/seo/components/seo-performance-model.ts#seoPeriodChange|map|Map|1
src/app/(app)/seo/components/seo-performance-model.ts#seoWeekOverWeek/weighted|map|Map|1
src/app/(app)/seo/components/seo-performance-model.ts#seoWeekOverWeek|map|Map|1
src/app/(app)/seo/components/seo-plan-handoff.tsx#SeoPlanHandoff|map|Map|1
src/app/(app)/seo/components/seo-plan-message-model.ts#seoComparePlanSteps|map|Map|1
src/app/(app)/seo/components/seo-plan-message-model.ts#seoPlanMessage|map|Map|1
src/app/(app)/seo/components/seo-plan-message-model.ts#seoStepLeverMap|map|Map|1
src/app/(app)/seo/components/seo-product-competitors.tsx#SeoProductCompetitors|map|Map|1
src/app/(app)/seo/components/seo-promotion-places-model.ts#seoCommonEase|map|Map|1
src/app/(app)/seo/components/seo-promotion-places-model.ts#seoPromotionGroups|map|Map|1
src/app/(app)/seo/components/seo-rank-history-model.ts#seoRankHistory|map|Map|1
src/app/(app)/seo/components/seo-rank-history-model.ts#seoRankHistory|map|Map|2
src/app/(app)/seo/components/seo-ranking-extras.tsx#dismissed|storage|getItem|1
src/app/(app)/seo/components/seo-ranking-extras.tsx#useRankingExtras/setHidden|storage|setItem|1
src/app/(app)/seo/components/seo-report-files-model.ts#seoReportVersions|map|Map|1
src/app/(app)/seo/components/seo-report-files-model.ts#seoTaskReportFiles|map|Map|1
src/app/(app)/seo/components/seo-report-history.ts#reportHypotheses|map|Map|1
src/app/(app)/seo/components/seo-report-history.ts#reportHypotheses|map|Map|2
src/app/(app)/seo/components/seo-report-history.ts#reportHypotheses|map|Map|3
src/app/(app)/seo/components/seo-report-history.ts#reportHypotheses|map|Map|4
src/app/(app)/seo/components/seo-report-history.ts#reportHypotheses|map|Map|5
src/app/(app)/seo/components/seo-report-plan-model.ts#seoReportPlan|map|Map|1
src/app/(app)/seo/components/seo-report-plan-model.ts#seoReportPlan|map|Map|2
src/app/(app)/seo/components/seo-review-dismissals.ts#seoReviewDismissals|map|Map|1
src/app/(app)/seo/components/seo-runs-model.ts#seoRunBatches|map|Map|1
src/app/(app)/seo/components/seo-runs-model.ts#seoRunDays|map|Map|1
src/app/(app)/seo/components/seo-runs-model.ts#seoRunDays|map|Map|2
src/app/(app)/seo/components/seo-runs.tsx#SeoRuns/<callback>|map|Map|1
src/app/(app)/seo/components/seo-search-model.ts#keywordSuggestions|map|Map|1
src/app/(app)/seo/components/seo-search-model.ts#keywordTrend|map|Map|1
src/app/(app)/seo/components/seo-search-model.ts#searchConsoleIndex|map|Map|1
src/app/(app)/seo/components/seo-search-period-insight-model.ts#seoSearchPeriodInsight/<callback>|map|Map|1
src/app/(app)/seo/components/seo-search-queries.tsx#SeoSearchQueries|query-wrapper|useSeoConnectionStatus|1
src/app/(app)/seo/components/seo-setup-model.ts#seoSetupPages|map|Map|1
src/app/(app)/seo/components/seo-site-crawl-model.ts#seoCrawlContinuations|map|Map|1
src/app/(app)/seo/components/seo-site-crawl.tsx#SeoSiteCrawl|map|Map|1
src/app/(app)/seo/components/seo-statistics-model.ts#latestSeoMeasurements|map|Map|1
src/app/(app)/seo/components/seo-statistics-model.ts#seoChartMarkers|map|Map|1
src/app/(app)/seo/components/seo-strategy-model.ts#seoStrategyCounts|map|Map|1
src/app/(app)/seo/components/seo-strategy-model.ts#seoStrategyGroupOf|map|Map|1
src/app/(app)/seo/components/seo-timeline-model.ts#buildSeoTimeline|map|Map|1
src/app/(app)/seo/components/seo-timeline-model.ts#buildSeoTimeline|map|Map|2
src/app/(app)/seo/components/seo-timeline-model.ts#seoStops|map|Map|1
src/app/(app)/seo/components/seo-timeline-model.ts#seoStops|map|Map|2
src/app/(app)/seo/components/seo-timeline-model.ts#seoStops|map|Map|3
src/app/(app)/seo/components/seo-timeline-model.ts#seoStops|map|Map|4
src/app/(app)/seo/components/seo-traffic-model.ts#readTrafficPages|storage|getItem|1
src/app/(app)/seo/components/seo-traffic-model.ts#saveTrafficPages|storage|setItem|1
src/app/(app)/seo/components/seo-traffic-model.ts#seoKeyEvents|map|Map|1
src/app/(app)/seo/components/seo-traffic-model.ts#seoTrafficPageOptions|map|Map|1
src/app/(app)/seo/components/seo-traffic-model.ts#seoTrafficPageOptions|map|Map|2
src/app/(app)/seo/components/seo-trend-model.ts#seoTrendModel|map|Map|1
src/app/(app)/seo/components/use-archive-seo-audit.ts#<module>|map|Map|1
src/app/(app)/seo/components/use-create-seo-audit.ts#useCreateSeoAudit|map|Map|1
src/app/(app)/seo/components/use-seo-analytics-line.ts#useSeoAnalyticsLine|query-wrapper|useSeoConnectionStatus|1
src/app/(app)/seo/components/use-seo-analytics-line.ts#useSeoAnalyticsLine|query-wrapper|useSeoConnectionStatus|2
src/app/(app)/seo/components/use-seo-audit-analytics.ts#useSeoAuditAnalytics|query-wrapper|useSeoConnectionStatus|1
src/app/(app)/seo/components/use-seo-audit-list.ts#useSeoAuditList/queryFn|map|Map|1
src/app/(app)/seo/components/use-seo-audit-list.ts#useSeoAuditList/read|fetch|fetch|1
src/app/(app)/seo/components/use-seo-audit-list.ts#useSeoAuditList|query|useQuery|1
src/app/(app)/seo/components/use-seo-autopilot.ts#useAutomaticProvider/queryFn|fetch|fetch|1
src/app/(app)/seo/components/use-seo-autopilot.ts#useAutomaticProvider/queryFn|query-client|invalidateQueries|1
src/app/(app)/seo/components/use-seo-autopilot.ts#useAutomaticProvider|query-wrapper|useSeoConnectionStatus|1
src/app/(app)/seo/components/use-seo-autopilot.ts#useAutomaticProvider|query|useQuery|1
src/app/(app)/seo/components/use-seo-brief.ts#useSeoBrief/invalidate|query-client|invalidateQueries|1
src/app/(app)/seo/components/use-seo-brief.ts#useSeoBrief/queryFn|fetch|fetch|1
src/app/(app)/seo/components/use-seo-brief.ts#useSeoBrief/refreshSuggestions|query-client|cancelQueries|1
src/app/(app)/seo/components/use-seo-brief.ts#useSeoBrief/refreshSuggestions|query-client|invalidateQueries|1
src/app/(app)/seo/components/use-seo-brief.ts#useSeoBrief/saveWithRevision|query-client|cancelQueries|1
src/app/(app)/seo/components/use-seo-brief.ts#useSeoBrief/saveWithRevision|query-client|setQueryData|1
src/app/(app)/seo/components/use-seo-brief.ts#useSeoBrief|query|useQuery|1
src/app/(app)/seo/components/use-seo-brief.ts#useSeoGoalSuggestion/queryFn|fetch|fetch|1
src/app/(app)/seo/components/use-seo-brief.ts#useSeoGoalSuggestion|query|useQuery|1
src/app/(app)/seo/components/use-seo-chat.ts#readSeoChat|fetch|fetch|1
src/app/(app)/seo/components/use-seo-chat.ts#useSeoChat/send|fetch|fetch|1
src/app/(app)/seo/components/use-seo-chat.ts#useSeoChat/send|query-client|setQueryData|1
src/app/(app)/seo/components/use-seo-chat.ts#useSeoChat|query|useQuery|1
src/app/(app)/seo/components/use-seo-connection.ts#useSeoConnection/connect|query-client|invalidateQueries|1
src/app/(app)/seo/components/use-seo-connection.ts#useSeoConnection/connect|query-client|setQueryData|1
src/app/(app)/seo/components/use-seo-connection.ts#useSeoConnection/disconnect|query-client|invalidateQueries|1
src/app/(app)/seo/components/use-seo-connection.ts#useSeoConnection/disconnect|query-client|resetQueries|1
src/app/(app)/seo/components/use-seo-connection.ts#useSeoConnection/resume|query-client|cancelQueries|1
src/app/(app)/seo/components/use-seo-connection.ts#useSeoConnection/resume|query-client|invalidateQueries|1
src/app/(app)/seo/components/use-seo-connection.ts#useSeoConnection/resume|query-client|setQueryData|1
src/app/(app)/seo/components/use-seo-connection.ts#useSeoConnection/resume|query-client|setQueryData|2
src/app/(app)/seo/components/use-seo-connection.ts#useSeoConnection/saveKey|query-client|cancelQueries|1
src/app/(app)/seo/components/use-seo-connection.ts#useSeoConnection/saveKey|query-client|setQueryData|1
src/app/(app)/seo/components/use-seo-connection.ts#useSeoConnectionStatus/queryFn|fetch|fetch|1
src/app/(app)/seo/components/use-seo-connection.ts#useSeoConnectionStatus|query|useQuery|1
src/app/(app)/seo/components/use-seo-connection.ts#useSeoConnection|query-wrapper|useSeoConnectionStatus|1
src/app/(app)/seo/components/use-seo-connection.ts#useSeoKeySources|query-wrapper|useSeoConnectionStatus|1
src/app/(app)/seo/components/use-seo-connection.ts#useSeoKeySources|query-wrapper|useSeoConnectionStatus|2
src/app/(app)/seo/components/use-seo-connection.ts#useSeoKeySources|query-wrapper|useSeoConnectionStatus|3
src/app/(app)/seo/components/use-seo-connection.ts#useSeoKeySources|query-wrapper|useSeoConnectionStatus|4
src/app/(app)/seo/components/use-seo-console-exports.ts#useSeoConsoleExports/onSuccess|query-client|setQueryData|1
src/app/(app)/seo/components/use-seo-console-exports.ts#useSeoConsoleExports|query|useQuery|1
src/app/(app)/seo/components/use-seo-github-dismissal.ts#isDismissed|storage|getItem|1
src/app/(app)/seo/components/use-seo-github-dismissal.ts#useSeoGithubDismissal/dismiss|storage|setItem|1
src/app/(app)/seo/components/use-seo-report-files.ts#useSeoReportFiles/mutationFn|fetch|fetch|1
src/app/(app)/seo/components/use-seo-report-files.ts#useSeoReportFiles/mutationFn|query-client|getQueriesData|1
src/app/(app)/seo/components/use-seo-report-files.ts#useSeoReportFiles/mutationFn|query-client|invalidateQueries|1
src/app/(app)/seo/components/use-seo-report-files.ts#useSeoReportFiles/mutationFn|query-client|setQueriesData|1
src/app/(app)/seo/components/use-seo-report-files.ts#useSeoReportFiles|map|Map|1
src/app/(app)/seo/components/use-seo-report-files.ts#useSeoReportFiles|query|useQuery|1
src/app/(app)/seo/components/use-seo-setup-detection.ts#useSeoSetupCheck|query-wrapper|useSeoConnectionStatus|1
src/app/(app)/seo/components/use-seo-setup-detection.ts#useSeoSetupCheck|query-wrapper|useSeoConnectionStatus|2
src/app/(app)/seo/components/use-seo-site-traffic.ts#useSeoSiteTraffic/queryFn|fetch|fetch|1
src/app/(app)/seo/components/use-seo-site-traffic.ts#useSeoSiteTraffic|query-wrapper|useSeoConnectionStatus|1
src/app/(app)/seo/components/use-seo-site-traffic.ts#useSeoSiteTraffic|query|useQuery|1
src/app/(app)/seo/components/use-seo-statistics-properties.ts#useSeoStatisticsProperties/queryFn|fetch|fetch|1
src/app/(app)/seo/components/use-seo-statistics-properties.ts#useSeoStatisticsProperties/queryFn|query-client|invalidateQueries|1
src/app/(app)/seo/components/use-seo-statistics-properties.ts#useSeoStatisticsProperties/setPropertyId|query-client|setQueryData|1
src/app/(app)/seo/components/use-seo-statistics-properties.ts#useSeoStatisticsProperties|query-wrapper|useSeoConnectionStatus|1
src/app/(app)/seo/components/use-seo-statistics-properties.ts#useSeoStatisticsProperties|query|useQuery|1
src/app/(app)/seo/components/use-seo-statistics-properties.ts#useSeoStatisticsProperties|query|useQuery|2
src/app/(app)/seo/components/use-seo-statistics.ts#useSeoStatistics|query-wrapper|useSeoConnectionStatus|1
src/app/(app)/seo/components/use-seo-web-analytics.ts#requestWebAnalytics|fetch|fetch|1
src/app/(app)/seo/components/use-seo-web-analytics.ts#useSeoWebAnalytics/onSuccess|query-client|cancelQueries|1
src/app/(app)/seo/components/use-seo-web-analytics.ts#useSeoWebAnalytics/onSuccess|query-client|invalidateQueries|1
src/app/(app)/seo/components/use-seo-web-analytics.ts#useSeoWebAnalytics/onSuccess|query-client|setQueryData|1
src/app/(app)/seo/components/use-seo-web-analytics.ts#useSeoWebAnalyticsChosen|query|useQuery|1
src/app/(app)/seo/components/use-seo-web-analytics.ts#useSeoWebAnalytics|query|useQuery|1
src/app/(app)/seo/components/use-seo-web-analytics.ts#useSeoWebAnalytics|query|useQuery|2
src/app/(app)/seo/components/use-seo-workspace.ts#useSeoWorkspace/readWorkspace|fetch|fetch|1
src/app/(app)/seo/components/use-seo-workspace.ts#useSeoWorkspace|map|Map|1
src/app/(app)/seo/components/use-seo-workspace.ts#useSeoWorkspace|query-wrapper|useSeoConnectionStatus|1
src/app/(app)/seo/components/use-seo-workspace.ts#useSeoWorkspace|query|useQuery|1
src/app/(app)/seo/components/use-seo-workspace.ts#useSeoWorkspace|query|useQuery|2
src/app/(app)/seo/seo-query.ts#<module>|map|Map|1
src/app/(app)/tasks/actions.ts#loadSanitizedTasksPageFilters|map|Map|1
src/app/(app)/tasks/components/markdown-editor.tsx#MarkdownEditor/<callback>|map|Map|1
src/app/(app)/tasks/components/markdown-editor.tsx#MarkdownEditor/<callback>|map|Map|2
src/app/(app)/tasks/components/task-activity.tsx#<module>|map|Map|1
src/app/(app)/tasks/components/task-activity.tsx#TaskActivityContent/<callback>|map|Map|1
src/app/(app)/tasks/components/task-activity.tsx#TaskActivityContent/<callback>|map|Map|2
src/app/(app)/tasks/components/task-activity.tsx#TaskActivityContent/<callback>|map|Map|3
src/app/(app)/tasks/components/task-description.tsx#TaskDescription|map|Map|1
src/app/(app)/tasks/components/task-detail-view.tsx#buildTaskDetailContext|map|Map|1
src/app/(app)/tasks/components/task-detail-view.tsx#buildTaskDetailContext|map|Map|2
src/app/(app)/tasks/components/task-jobs.tsx#TaskJobs|map|Map|1
src/app/(app)/tasks/components/task-link-task-picker-dialog.tsx#TaskPickerBody|query-wrapper|useScopedInfiniteQuery|1
src/app/(app)/tasks/components/task-navigation.ts#getStoredTasksReturnPath|storage|getItem|1
src/app/(app)/tasks/components/task-navigation.ts#getStoredTasksReturnPath|storage|getItem|2
src/app/(app)/tasks/components/task-navigation.ts#storeTasksReturnPath|storage|setItem|1
src/app/(app)/tasks/components/task-navigation.ts#storeTasksReturnPath|storage|setItem|2
src/app/(app)/tasks/components/task-navigation.ts#storeTasksReturnPath|storage|setItem|3
src/app/(app)/tasks/components/task-related-tasks.tsx#TaskRelatedTasks|map|Map|1
src/app/(app)/tasks/components/task-result-table-action.tsx#<module>|map|Map|1
src/app/(app)/tasks/components/task-schedule-copy-project-picker.tsx#TaskScheduleCopyProjectPicker|query-wrapper|useScopedInfiniteQuery|1
src/app/(app)/tasks/components/task-subtask-list.tsx#TaskSubtaskList|map|Map|1
src/app/(app)/tasks/components/task-tag-catalog.tsx#CachedCatalog/<callback>|map|Map|1
src/app/(app)/tasks/components/task-tag-catalog.tsx#CachedCatalog|query-wrapper|useWorkspaceTags|1
src/app/(app)/tasks/components/task-workspace-tag-picker.tsx#CopyTagPicker|query-wrapper|useWorkspaceTags|1
src/app/(app)/tasks/components/task-workspace-tag-picker.tsx#TagChoices/create|query-client|invalidateQueries|1
src/app/(app)/tasks/components/task-workspace-tag-picker.tsx#TagChoices/onError|query-client|invalidateQueries|1
src/app/(app)/tasks/components/task-workspace-tag-picker.tsx#TagChoices/onError|query-client|setQueryData|1
src/app/(app)/tasks/components/task-workspace-tag-picker.tsx#TagChoices/onMutate|query-client|cancelQueries|1
src/app/(app)/tasks/components/task-workspace-tag-picker.tsx#TagChoices/onMutate|query-client|getQueryData|1
src/app/(app)/tasks/components/task-workspace-tag-picker.tsx#TagChoices/onMutate|query-client|setQueryData|1
src/app/(app)/tasks/components/task-workspace-tag-picker.tsx#TagChoices/onSuccess|query-client|cancelQueries|1
src/app/(app)/tasks/components/task-workspace-tag-picker.tsx#TagChoices/onSuccess|query-client|getQueryData|1
src/app/(app)/tasks/components/task-workspace-tag-picker.tsx#TagChoices/onSuccess|query-client|invalidateQueries|1
src/app/(app)/tasks/components/task-workspace-tag-picker.tsx#TagChoices/onSuccess|query-client|setQueryData|1
src/app/(app)/tasks/components/task-workspace-tag-picker.tsx#TagChoices|query-wrapper|useWorkspaceTags|1
src/app/(app)/tasks/components/tasks-export-dialog.tsx#TasksExportSummary|query|useQuery|1
src/app/(app)/tasks/components/tasks-view-filters.tsx#TasksViewFilters|query-wrapper|useWorkspaceTags|1
src/app/(app)/tasks/components/use-task-form-model.ts#<module>|map|Map|1
src/app/(app)/tasks/components/use-task-subtask-actions.ts#useTaskSubtaskActions|query-client|getQueryData|1
src/app/(app)/tasks/components/use-task-subtasks.ts#applySubtaskChange|map|Map|1
src/app/(app)/tasks/components/use-task-subtasks.ts#invalidateSubtaskLists|query-client|invalidateQueries|1
src/app/(app)/tasks/components/use-task-subtasks.ts#useTaskSubtasks/onError|query-client|setQueryData|1
src/app/(app)/tasks/components/use-task-subtasks.ts#useTaskSubtasks/onMutate|query-client|cancelQueries|1
src/app/(app)/tasks/components/use-task-subtasks.ts#useTaskSubtasks/onMutate|query-client|getQueryData|1
src/app/(app)/tasks/components/use-task-subtasks.ts#useTaskSubtasks/onMutate|query-client|setQueryData|1
src/app/(app)/tasks/components/use-task-subtasks.ts#useTaskSubtasks/onSettled|query-client|invalidateQueries|1
src/app/(app)/tasks/components/use-task-subtasks.ts#useTaskSubtasks|query|useQuery|1
src/app/(app)/tasks/components/use-tasks-view-model.ts#useTasksBoardModel/<callback>/<callback>|map|Map|1
src/app/(app)/tasks/components/use-tasks-view-model.ts#useTasksBoardModel/<callback>|map|Map|1
src/app/(app)/tasks/components/use-tasks-view-model.ts#useTasksBoardModel/<callback>|map|Map|2
src/app/(app)/tasks/components/use-tasks-view-model.ts#useTasksBoardModel|map|Map|1
src/app/(app)/tasks/components/use-tasks-view-model.ts#withoutPendingArchiveColumn|map|Map|1
src/app/(app)/tasks/utils/agent-names.ts#buildAgentNameById|map|Map|1
src/app/(app)/tasks/utils/assignee-away.ts#awayByUser|map|Map|1
src/app/(app)/tasks/utils/board-card-reread.ts#applyBoardCardReread|map|Map|1
src/app/(app)/tasks/utils/board-card-reread.ts#applyBoardCardReread|map|Map|2
src/app/(app)/tasks/utils/board-card-reread.ts#findDoubtfulBoardCards|map|Map|1
src/app/(app)/tasks/utils/board-card-reread.ts#findDoubtfulBoardCards|map|Map|2
src/app/(app)/tasks/utils/mentioned-agents.ts#resolveMentionedAgentsById|map|Map|1
src/app/(app)/tasks/utils/merge-tasks-on-server-refresh.ts#mergeTasksOnServerRefresh|map|Map|1
src/app/(app)/tasks/utils/merge-tasks-on-server-refresh.ts#mergeTasksOnServerRefresh|map|Map|2
src/app/(app)/tasks/utils/task-activity-feed.ts#mergeTaskActivityEvents|map|Map|1
src/app/(app)/tasks/utils/task-assignee-options.ts#<callback>|map|Map|1
src/app/(app)/tasks/utils/task-assignee-options.ts#listAwayToday|map|Map|1
src/app/(app)/tasks/utils/task-assignee-options.ts#listAwayToday|map|Map|2
src/app/(app)/tasks/utils/task-column.ts#<callback>|map|Map|1
src/app/(app)/tasks/utils/task-subtask-row.ts#toSubtaskRow|map|Map|1
src/app/(app)/tasks/utils/tasks-column-page.ts#<module>|map|Map|1
src/app/(app)/tiktok-studio/components/tiktok-studio.tsx#TikTokStudio/handleCreate/<callback>|query-client|cancelQueries|1
src/app/(app)/tiktok-studio/components/tiktok-studio.tsx#TikTokStudio/handleCreate/<callback>|query-client|setQueryData|1
src/app/(app)/tiktok-studio/components/tiktok-studio.tsx#TikTokStudio|query-wrapper|useTalkingVideoHistory|1
src/app/(app)/tiktok-studio/components/use-talking-video-history.ts#fetchTalkingVideos|fetch|fetch|1
src/app/(app)/tiktok-studio/components/use-talking-video-history.ts#useTalkingVideoHistory/<callback>/queryFn|query-client|fetchQuery|1
src/app/(app)/tiktok-studio/components/use-talking-video-history.ts#useTalkingVideoHistory/<callback>/queryFn|query-client|setQueriesData|1
src/app/(app)/tiktok-studio/components/use-talking-video-history.ts#useTalkingVideoHistory/<callback>|map|Map|1
src/app/(app)/tiktok-studio/components/use-talking-video-history.ts#useTalkingVideoHistory/<callback>|map|Map|2
src/app/(app)/tiktok-studio/components/use-talking-video-history.ts#useTalkingVideoHistory|query|useInfiniteQuery|1
src/app/(app)/tiktok-studio/components/use-talking-video-history.ts#useTalkingVideoHistory|query|useQueries|1
src/app/(app)/tiktok-studio/components/use-talking-video-history.ts#useRecentTalkingVideos|query|useQuery|1
src/app/(app)/tiktok-studio/components/use-talking-video-history.ts#useTalkingVideoHistory|query-wrapper|useRecentTalkingVideos|1
src/app/(app)/tiktok-studio/components/tiktok-studio-search.tsx#TikTokStudioSearch|query-wrapper|useRecentTalkingVideos|1
src/app/(auth)/components/sign-in-error-notice.tsx#<module>|map|Map|1
src/app/(auth)/oauth/callback/page.tsx#OAuthCallbackPage/handleTokenExchange|fetch|fetch|1
src/app/api/chat/[roomId]/stream/route.ts#GET|fetch|fetch|1
src/app/api/chat/route.ts#GET|fetch|fetch|1
src/app/api/chat/route.ts#POST|fetch|fetch|1
src/app/api/projects/[projectId]/image-studio/assets/[assetId]/content/route.ts#GET|fetch|fetch|1
src/app/api/projects/[projectId]/social-statistics/export/route.ts#GET|fetch|fetch|1
src/app/api/tasks/[taskId]/card/route.ts#GET|map|Map|1
src/app/api/tasks/[taskId]/card/route.ts#GET|map|Map|2
src/app/api/transactions/export/route.ts#GET|fetch|fetch|1
src/app/api/workspaces/[workspaceId]/social-statistics/export/route.ts#GET|fetch|fetch|1
src/app/api/workspaces/[workspaceId]/social-statistics/route.ts#GET|fetch|fetch|1
src/app/global-error.tsx#readStoredTheme|storage|getItem|1
src/app/share/(page)/components/shared-task-view.tsx#SharedTaskView/<callback>|map|Map|1
src/app/share/(page)/files/[token]/password-form.tsx#SharedFilesPasswordForm/<callback>|fetch|fetch|1
src/app/share/rooms/[token]/room-sign-in.tsx#RoomSignIn/post|fetch|fetch|1
src/app/share/rooms/[token]/room-viewer.tsx#RoomQuestions/<callback>|fetch|fetch|1
src/app/share/rooms/[token]/room-viewer.tsx#RoomViewer/<callback>|fetch|fetch|1
src/components/admin/cmo-review/cmo-review-brand-panel.tsx#CmoReviewBrandPanel|query|useQuery|1
src/components/admin/evals/eval-run-cases.tsx#EvalRunCases|map|Map|1
src/components/admin/matched-channels/matched-channels-hub.tsx#MatchedChannelsHub|query|useQuery|1
src/components/admin/soko-bots/admin-soko-bot-chat-view.client.tsx#<module>|map|Map|1
src/components/admin/soko-bots/audit-operations.ts#groupAuditOperations|map|Map|1
src/components/admin/soko-bots/scenario-lab.client.tsx#ScenarioLab|query|useQuery|1
src/components/admin/soko-bots/scenario-lab.client.tsx#fetchTurn|fetch|fetch|1
src/components/admin/soko-bots/turn-model-calls.tsx#spendByModel|map|Map|1
src/components/billing/get-featured-coworkers.ts#getFeaturedCoworkers|map|Map|1
src/components/billing/organization-seats-card.tsx#SeatChangeDialogContent|query|useQuery|1
src/components/chat/chat-list-store.ts#createActiveChatRoomsStore/replaceListedRooms|map|Map|1
src/components/chat/chat-room-activity-sort.ts#withPinnedOrder|map|Map|1
src/components/chat/cmo-room-context.tsx#CmoRoomProvider/<callback>|map|Map|1
src/components/chat/cmo-room-context.tsx#CmoRoomProvider/queryFn|fetch|fetch|1
src/components/chat/cmo-room-context.tsx#CmoRoomProvider|query|useQuery|1
src/components/chat/cmo-room-context.tsx#loadCmoChatWorkTable|fetch|fetch|1
src/components/chat/cmo-room-context.tsx#loadCmoChatWorkText|fetch|fetch|1
src/components/chat/composer-wysiwyg-editor.tsx#ComposerWysiwygEditor/<callback>|map|Map|1
src/components/chat/composer-wysiwyg-editor.tsx#ComposerWysiwygEditor/<callback>|map|Map|2
src/components/chat/earlier-threads-list.tsx#EarlierThreadsList|query|useInfiniteQuery|1
src/components/chat/emoji-picker.tsx#EmojiPickerPanel|map|Map|1
src/components/chat/emoji-picker.tsx#EmojiPickerPanel|map|Map|2
src/components/chat/fetch-background-json.ts#fetchBackgroundJson|fetch|fetch|1
src/components/chat/fetch-sidebar-room-collection.ts#readCollectionJson/<callback>|map|Map|1
src/components/chat/fetch-sidebar-room-collection.ts#readQueuedParts|map|Map|1
src/components/chat/fetch-sidebar-room-collection.ts#readQueuedParts|map|Map|2
src/components/chat/fetch-sidebar-room-collection.ts#readQueuedParts|map|Map|3
src/components/chat/fetch-sidebar-room-collection.ts#sendQueuedReads/<callback>|map|Map|1
src/components/chat/personal-assistant-chrome-store.ts#<module>|map|Map|1
src/components/chat/result-previews.tsx#AuthorizedResultPreviews/queryFn|fetch|fetch|1
src/components/chat/result-previews.tsx#AuthorizedResultPreviews|query|useQuery|1
src/components/chat/room-message-results.ts#<module>|map|Map|1
src/components/chat/room-message-results.ts#byMessage|map|Map|1
src/components/chat/room-message-results.ts#fetchBatch|fetch|fetch|1
src/components/chat/room-read-overlay.ts#<module>|map|Map|1
src/components/chat/signals/fetch-catch-up-summary.ts#fetchCatchUpSummary|fetch|fetch|1
src/components/chat/signals/message-signal-bar.tsx#MessageSignalBar/taskPrompt|map|Map|1
src/components/chat/signals/message-signal-bar.tsx#MessageSignalBar/taskPrompt|map|Map|2
src/components/chat/signals/room-catch-up-line.tsx#RoomCatchUpLine|map|Map|1
src/components/chat/signals/room-catch-up-line.tsx#RoomCatchUpLine|query-wrapper|useRoomSummary|1
src/components/chat/signals/room-catch-up-line.tsx#RoomCatchUpLine|query|useQuery|1
src/components/chat/signals/room-decisions-popover.tsx#DecisionsList/<callback>|map|Map|1
src/components/chat/signals/room-decisions-popover.tsx#DecisionsList|query|useInfiniteQuery|1
src/components/chat/signals/room-summary-popover.tsx#RoomSummaryPopover|query-wrapper|useRoomSummary|1
src/components/chat/signals/room-summary-popover.tsx#useRoomSummary|query|useQuery|1
src/components/chat/skill-picker.tsx#SkillPickerPanel|query|useQuery|1
src/components/chat/sticker-picker.tsx#StickerPickerPanel/handleUpload|query-client|cancelQueries|1
src/components/chat/sticker-picker.tsx#StickerPickerPanel/handleUpload|query-client|getQueryState|1
src/components/chat/sticker-picker.tsx#StickerPickerPanel/handleUpload|query-client|invalidateQueries|1
src/components/chat/sticker-picker.tsx#StickerPickerPanel/handleUpload|query-client|setQueryData|1
src/components/chat/sticker-picker.tsx#StickerPickerPanel|query|useQuery|1
src/components/chat/unread-threads-list.tsx#UnreadThreadsList|query-wrapper|useUnreadThreadsQuery|1
src/components/chat/unread-threads-list.tsx#useUnreadThreadsQuery|query|useInfiniteQuery|1
src/components/chat/use-other-workspace-rooms.ts#OtherWorkspaceRoomsLive/refresh|query-client|invalidateQueries|1
src/components/chat/use-other-workspace-rooms.ts#readOtherWorkspaceRooms|query-client|getQueryData|1
src/components/chat/use-other-workspace-rooms.ts#useOtherWorkspaceRooms/applyPinnedOrder|query-client|setQueriesData|1
src/components/chat/use-other-workspace-rooms.ts#useOtherWorkspaceRooms/readAgain|query-client|invalidateQueries|1
src/components/chat/use-other-workspace-rooms.ts#useOtherWorkspaceRooms/replaceRoom|query-client|getQueryData|1
src/components/chat/use-other-workspace-rooms.ts#useOtherWorkspaceRooms/replaceRoom|query-client|setQueryData|1
src/components/chat/use-other-workspace-rooms.ts#useOtherWorkspaceRooms|query|useQuery|1
src/components/chat/use-thread-search-rows.ts#useThreadSearchRows|map|Map|1
src/components/contact-mention-card.tsx#ContactMentionDetails|query|useQuery|1
src/components/drive/drive-file-picker.tsx#DriveFilePickerContent|query-wrapper|useScopedQuery|1
src/components/mermaid/markdown-mermaid.ts#prepareMermaidMarkdown|map|Map|1
src/components/mermaid/markdown-mermaid.ts#prepareMermaidMarkdown|map|Map|2
src/components/mermaid/render-mermaid.ts#<module>|map|Map|1
src/components/notifications/notification-center-list.tsx#NotificationCenterList|query-wrapper|useNeedsYouDataRoomQuestions|1
src/components/notifications/notification-center-list.tsx#NotificationCenterList|query-wrapper|useNeedsYouTasks|1
src/components/notifications/notification-center-view-filter.tsx#useNeedsYouCount|query-wrapper|useNeedsYouDataRoomQuestions|1
src/components/notifications/notification-center-view-filter.tsx#useNeedsYouCount|query-wrapper|useNeedsYouTasks|1
src/components/notifications/notification-data-room-questions.tsx#NotificationDataRoomQuestions|query-wrapper|useNeedsYouDataRoomQuestions|1
src/components/notifications/notification-data-room-questions.tsx#useNeedsYouDataRoomQuestions|query-wrapper|needsYouDataRoomQuestionsQueryOptions|1
src/components/notifications/notification-data-room-questions.tsx#useNeedsYouDataRoomQuestions|query|useInfiniteQuery|1
src/components/notifications/notification-waiting-tasks.tsx#WaitingTaskAnswer|query|useQuery|1
src/components/personal-github-dialog.tsx#CusoGithubConnection|query-wrapper|usePersonalGithub|1
src/components/personal-github-dialog.tsx#PersonalGithubDialog|query-wrapper|usePersonalGithub|1
src/components/personal-github-dialog.tsx#usePersonalGithub|query|useQuery|1
src/components/ui/document-viewer.tsx#DocumentPdfBody/<callback>/<callback>|fetch|fetch|1
src/components/ui/document-viewer.tsx#DocumentTextBody/<callback>|fetch|fetch|1
src/components/ui/file-upload.tsx#FileUploadRoot/<callback>|map|Map|1
src/components/ui/image-viewer.tsx#copyImageToClipboard|fetch|fetch|1
src/components/ui/mention-textarea-utils.ts#resolveSelectedMentionKeys|map|Map|1
src/components/ui/motion-tabs.tsx#Tabs|map|Map|1
src/components/ui/voice-player.tsx#<module>|map|Map|1
src/components/ui/voice-player.tsx#decodeWaveform|fetch|fetch|1
src/contexts/notification-read-queue.ts#createNotificationReadQueue|map|Map|1
src/contexts/notification-state.ts#mergeNotificationList|map|Map|1
src/contexts/notification-state.ts#mergeUnreadCount|map|Map|1
src/hooks/effects/use-account-notice-toast.ts#useAccountNoticeToast/<callback>|storage|getItem|1
src/hooks/effects/use-account-notice-toast.ts#useAccountNoticeToast/<callback>|storage|setItem|1
src/hooks/effects/use-board-card-reread.ts#useBoardCardReread/<callback>|map|Map|1
src/hooks/effects/use-board-card-reread.ts#useBoardCardReread|map|Map|1
src/hooks/effects/use-cap-table-file.ts#useCapTableFile/<callback>|fetch|fetch|1
src/hooks/effects/use-chat-room-realtime.tsx#useChatRoomRealtime|map|Map|1
src/hooks/effects/use-create-task-modal-data.ts#useCreateTaskModalData/<callback>/<callback>|map|Map|1
src/hooks/effects/use-drive-file-preview-text.ts#useDriveFilePreviewText/<callback>/<callback>|fetch|fetch|1
src/hooks/effects/use-file-head-metadata.ts#useFileHeadMetadata/<callback>/fetchMetadata|fetch|fetch|1
src/hooks/effects/use-flash-toast.ts#queueFlashSuccessToast|storage|setItem|1
src/hooks/effects/use-flash-toast.ts#useFlashToast/<callback>|storage|getItem|1
src/hooks/effects/use-flash-toast.ts#useFlashToast/<callback>|storage|removeItem|1
src/hooks/effects/use-invalidate-project-scope-on-navigation.ts#useInvalidateProjectScopeOnNavigation/<callback>|query-client|invalidateQueries|1
src/hooks/effects/use-live-soko-bot-poll.ts#useLiveSokoBotPoll/<callback>/ask|fetch|fetch|1
src/hooks/effects/use-omi-auto-sync.ts#useOmiAutoSync/<callback>|fetch|fetch|1
src/hooks/effects/use-org-presence-map.ts#<module>|map|Map|1
src/hooks/effects/use-org-presence-map.ts#useOrgPresenceMapSync/<callback>/hydrate|map|Map|1
src/hooks/effects/use-org-presence-map.ts#useOrgPresenceMapSync/<callback>/tearDownSubscription|map|Map|1
src/hooks/effects/use-org-presence-map.ts#useOrgPresenceMapSync/<callback>|map|Map|1
src/hooks/effects/use-org-presence-publisher.ts#useOrgPresencePublisher/<callback>|map|Map|1
src/hooks/effects/use-other-workspace-rooms-live-sync.ts#<module>|map|Map|1
src/hooks/effects/use-other-workspace-rooms-live-sync.ts#useOtherWorkspaceRoomsLiveSync/<callback>/updateRooms|query-client|setQueriesData|1
src/hooks/effects/use-push-preference.ts#usePushPreference/<callback>|query-client|cancelQueries|1
src/hooks/effects/use-push-preference.ts#usePushPreference/<callback>|query-client|setQueryData|1
src/hooks/effects/use-push-preference.ts#usePushPreference|query-wrapper|getMyPreferencesQueryOptions|1
src/hooks/effects/use-push-preference.ts#usePushPreference|query-wrapper|getPushDevicesQueryOptions|1
src/hooks/effects/use-push-preference.ts#usePushPreference|query|useQuery|1
src/hooks/effects/use-push-preference.ts#usePushPreference|query|useQuery|2
src/hooks/effects/use-push-recovery.ts#readRecoveryStamp|storage|getItem|1
src/hooks/effects/use-push-recovery.ts#writeRecoveryStamp|storage|removeItem|1
src/hooks/effects/use-push-recovery.ts#writeRecoveryStamp|storage|setItem|1
src/hooks/effects/use-refresh-prefetched-page.ts#<module>|map|Map|1
src/hooks/effects/use-remembered-project-scope.ts#forgetProjectScopes|storage|removeItem|1
src/hooks/effects/use-remembered-project-scope.ts#readRememberedScope|storage|getItem|1
src/hooks/effects/use-remembered-project-scope.ts#writeRememberedScope|storage|removeItem|1
src/hooks/effects/use-remembered-project-scope.ts#writeRememberedScope|storage|setItem|1
src/hooks/effects/use-resolver-svg-markup.ts#useResolverSvgMarkup/<callback>/fetchSvgOrNull|fetch|fetch|1
src/hooks/effects/use-room-questions.ts#useRoomQuestions/<callback>|fetch|fetch|1
src/hooks/effects/use-room-route-bootstrap.ts#useRoomRouteBootstrap/<callback>|query-client|setQueryData|1
src/hooks/effects/use-scheduled-timeout.ts#useScheduledTimeoutMap|map|Map|1
src/hooks/effects/use-soko-bot-activity-probe.ts#useSokoBotActivityProbe/<callback>/probe|fetch|fetch|1
src/hooks/effects/use-spreadsheet-file.ts#useSpreadsheetFile/<callback>|fetch|fetch|1
src/hooks/effects/use-studio-chat-draft.ts#useStudioChatDraft/<callback>|storage|getItem|1
src/hooks/effects/use-studio-chat-draft.ts#useStudioChatDraft/handleDraftChange|storage|setItem|1
src/hooks/effects/use-studio-chat-draft.ts#useStudioChatDraft/restoreFailedMessage|storage|setItem|1
src/hooks/effects/use-talking-video-history-cancel.ts#useTalkingVideoHistoryCancel/<callback>|query-client|cancelQueries|1
src/hooks/effects/use-task-follow-after-setup.ts#rememberFollowAfterSetup|storage|setItem|1
src/hooks/effects/use-task-follow-after-setup.ts#takeFollowAfterSetup|storage|getItem|1
src/hooks/effects/use-task-follow-after-setup.ts#takeFollowAfterSetup|storage|removeItem|1
src/hooks/effects/use-task-link-card-recheck.ts#startRecheck/refresh|query-client|invalidateQueries|1
src/hooks/effects/use-task-subtasks-cache-sync.ts#useTaskSubtasksCacheSync/<callback>|query-client|getQueryState|1
src/hooks/effects/use-task-subtasks-cache-sync.ts#useTaskSubtasksCacheSync/<callback>|query-client|setQueryData|1
src/hooks/effects/use-task-tag-suggestions.ts#useTaskTagSuggestions/<callback>/<callback>|fetch|fetch|1
src/hooks/effects/use-tasks-board-server-sync.ts#useTasksBoardServerSync/<callback>/<callback>|map|Map|1
src/hooks/effects/use-tasks-board-server-sync.ts#useTasksBoardServerSync/<callback>/<callback>|map|Map|2
src/hooks/effects/use-tasks-board-server-sync.ts#useTasksBoardServerSync/<callback>/<callback>|map|Map|3
src/hooks/effects/use-tasks-board-server-sync.ts#useTasksBoardServerSync/<callback>/<callback>|map|Map|4
src/hooks/effects/use-tasks-board-server-sync.ts#useTasksBoardServerSync/<callback>/<callback>|map|Map|5
src/hooks/effects/use-tasks-board-server-sync.ts#useTasksBoardServerSync/<callback>|map|Map|1
src/hooks/effects/use-tasks-board-server-sync.ts#useTasksBoardServerSync/<callback>|map|Map|2
src/hooks/effects/use-tasks-board-server-sync.ts#useTasksBoardServerSync/<callback>|map|Map|3
src/hooks/effects/use-tasks-restored-view-url.ts#<module>|map|Map|1
src/hooks/effects/use-team-file.ts#useTeamFile/<callback>|fetch|fetch|1
src/hooks/effects/use-track-purchase.ts#hasFired|storage|getItem|1
src/hooks/effects/use-track-purchase.ts#markFired|storage|setItem|1
src/hooks/effects/use-unread-thread-reply-counts.ts#useUnreadThreadReplyCounts/<callback>/<callback>/<callback>|map|Map|1
src/hooks/effects/use-unread-thread-reply-counts.ts#useUnreadThreadReplyCounts/<callback>/<callback>|map|Map|1
src/hooks/use-frequently-used-emojis.ts#readRaw|storage|getItem|1
src/hooks/use-frequently-used-emojis.ts#recordEmojiUse|storage|setItem|1
src/hooks/use-pinned-projects.ts#usePinnedProjects|query|useQuery|1
src/hooks/visit-log.ts#createVisitLog/readRaw|storage|getItem|1
src/hooks/visit-log.ts#createVisitLog/record|storage|setItem|1
src/hooks/use-remembered-image-size.ts#<module>|map|Map|1
src/lib/ably/ably-client-instance-id.ts#getOrCreateAblyClientInstanceId|storage|getItem|1
src/lib/ably/ably-client-instance-id.ts#getOrCreateAblyClientInstanceId|storage|setItem|1
src/lib/ably/auth.client.ts#fetchAblyBrowserAuthTokenRequest|fetch|fetch|1
src/lib/ably/auth.ts#createAuthTokenRequest|fetch|fetch|1
src/lib/ably/chat-room-auth-scope.client.ts#<module>|map|Map|1
src/lib/ably/push-consent.client.ts#readPushConsentId|storage|getItem|1
src/lib/ably/push-consent.client.ts#rememberPushConsentId|storage|setItem|1
src/lib/ably/push-device-identity.client.ts#hasPushDeviceIdentity|storage|getItem|1
src/lib/ably/push-device-identity.client.ts#rememberPushDeviceIdentity|storage|setItem|1
src/lib/ably/push-device-identity.client.ts#reservePushDeviceIdentity|storage|setItem|1
src/lib/ably/push-preference.client.ts#forgetPushPreference|storage|removeItem|1
src/lib/ably/push-preference.client.ts#readPreference|storage|getItem|1
src/lib/ably/push-preference.client.ts#rememberPushPreference|storage|setItem|1
src/lib/ably/push-work-queue.client.ts#getPushTeardownVersion|storage|getItem|1
src/lib/ably/push-work-queue.client.ts#notePushTeardown|storage|setItem|1
src/lib/ably/release-push-device.client.ts#forgetAblyPushRegistration|storage|removeItem|1
src/lib/ably/release-push-device.client.ts#forgetAblyPushRegistration|storage|removeItem|2
src/lib/ably/release-push-device.client.ts#forgetUnfinishedPushTeardown|storage|removeItem|1
src/lib/ably/release-push-device.client.ts#hasAblyPushDeviceId|storage|getItem|1
src/lib/ably/release-push-device.client.ts#hasAblyPushRegistration|storage|getItem|1
src/lib/ably/release-push-device.client.ts#hasUnfinishedPushTeardown|storage|getItem|1
src/lib/ably/release-push-device.client.ts#hasUnresolvedPushRepair|storage|getItem|1
src/lib/ably/release-push-device.client.ts#notePushTeardownStarted|storage|setItem|1
src/lib/ably/release-push-device.client.ts#readAblyPushDeviceId|storage|getItem|1
src/lib/ably/release-push-device.client.ts#readPushDeviceOwner|storage|getItem|1
src/lib/ably/release-push-device.client.ts#rememberPushDeviceOwner|storage|setItem|1
src/lib/ably/release-push-device.client.ts#setUnresolvedPushRepair|storage|removeItem|1
src/lib/ably/release-push-device.client.ts#setUnresolvedPushRepair|storage|setItem|1
src/lib/actions/organization/action.ts#parseBulkInviteEmails|map|Map|1
src/lib/ads/google-form-values.ts#googleListChanges/missing|map|Map|1
src/lib/api/admin-impersonation.ts#requestImpersonation|fetch|fetch|1
src/lib/aurora-orb.ts#<module>|map|Map|1
src/lib/aurora-orb.ts#<module>|map|Map|2
src/lib/auth/auth-email-hint.ts#clearAuthEmailHint|storage|removeItem|1
src/lib/auth/auth-email-hint.ts#clearAuthEmailHint|storage|removeItem|2
src/lib/auth/auth-email-hint.ts#clearAuthEmailHint|storage|removeItem|3
src/lib/auth/auth-email-hint.ts#rememberAuthEmailHint|storage|setItem|1
src/lib/auth/auth-email-hint.ts#rememberAuthEmailHint|storage|setItem|2
src/lib/auth/auth-email-hint.ts#rememberAuthEmailHint|storage|setItem|3
src/lib/auth/auth-email-hint.ts#takeAuthEmailHint|storage|getItem|1
src/lib/auth/auth-email-hint.ts#takeSignInHandover|storage|getItem|1
src/lib/auth/auth-email-hint.ts#takeSignUpHandover|storage|getItem|1
src/lib/auth/auth.server.client.ts#fetchCoreAuth|fetch|fetch|1
src/lib/auth/auth.server.ts#fetchCoreAuth|fetch|fetch|1
src/lib/auth/social-providers-cache.ts#getCachedCoreSocialProviders|fetch|fetch|1
src/lib/auth/social-providers-cache.ts#getCachedCoreSocialProviders|use cache: remote|use cache: remote|1
src/lib/bot-avatar/load.ts#<module>|map|Map|1
src/lib/clients/utils/proxy-core-file-content.ts#proxyCoreFileContent|fetch|fetch|1
src/lib/composio/oauth-popup-protocol.ts#rememberComposioBotId|storage|removeItem|1
src/lib/composio/oauth-popup-protocol.ts#rememberComposioBotId|storage|removeItem|2
src/lib/composio/oauth-popup-protocol.ts#rememberComposioBotId|storage|setItem|1
src/lib/composio/use-composio-oauth-popup.ts#useComposioOAuthPopup/<callback>|storage|removeItem|1
src/lib/composio/use-composio-oauth-popup.ts#useComposioOAuthPopup/<callback>|storage|setItem|1
src/lib/files-archive.ts#createFilesArchive|fetch|fetch|1
src/lib/project-scope-list.client.ts#fetchScopeList|fetch|fetch|1
src/lib/seo/search-console-warning.ts#<module>|map|Map|1
src/lib/services/admin-coworker.service.ts#mergeCoworkerLists|map|Map|1
src/lib/services/data-room-viewer.server.ts#proxyDataRoomBytes|fetch|fetch|1
src/lib/social-compose-prefill.ts#clearSocialComposePrefill|storage|removeItem|1
src/lib/social-compose-prefill.ts#peekSocialComposePrefill|storage|getItem|1
src/lib/social-compose-prefill.ts#writeSocialComposePrefill|storage|setItem|1
src/lib/spreadsheet-file.ts#readStyles|map|Map|1
src/lib/spreadsheet-file.ts#readXlsx|map|Map|1
src/lib/utils/composer-emoticons.ts#<callback>|map|Map|1
src/lib/utils/deployment-refresh.ts#hasDeploymentRefreshGuard|storage|getItem|1
src/lib/utils/deployment-refresh.ts#performDeploymentRefresh|storage|setItem|1
src/lib/utils/emoji-shortcodes.ts#<module>|map|Map|1
src/lib/utils/emoji-shortcodes.ts#buildEmojiCatalog|map|Map|1
src/lib/utils/emoji-shortcodes.ts#buildEmojiCatalog|map|Map|2
src/lib/utils/emoji-shortcodes.ts#buildEmojiCatalog|map|Map|3
src/lib/utils/emoji-shortcodes.ts#buildEmojiCatalog|map|Map|4
src/lib/utils/emoji-shortcodes.ts#rankFrequentlyUsedEmojis|map|Map|1
src/lib/utils/preference-storage.ts#readStoredPreference|storage|getItem|1
src/lib/utils/preference-storage.ts#readStoredPreference|storage|removeItem|1
src/lib/utils/preference-storage.ts#writeStoredPreference|storage|setItem|1
src/lib/utils/workspace-approval.ts#groupVendorGrantsByVendor|map|Map|1
src/lib/utils/workspace-organization.client.ts#<module>|map|Map|1
src/queries/drive.ts#invalidateDrive|query-client|cancelQueries|1
src/queries/drive.ts#invalidateDrive|query-client|findAll|1
src/queries/drive.ts#invalidateDrive|query-client|getQueryCache|1
src/queries/drive.ts#invalidateDrive|query-client|invalidateQueries|1
src/queries/drive.ts#invalidateDrive|query-client|setQueryData|1
src/queries/needs-you-data-room-questions.ts#needsYouDataRoomQuestionsQueryOptions|query|infiniteQueryOptions|1
src/queries/preferences.ts#getMyPreferencesQueryOptions|query|queryOptions|1
src/queries/push-devices.ts#clearPushDeviceSnapshot|query-client|cancelQueries|1
src/queries/push-devices.ts#clearPushDeviceSnapshot|query-client|setQueryData|1
src/queries/push-devices.ts#getPushDevicesQueryOptions|query|queryOptions|1
src/queries/push-devices.ts#refreshPushDevices|query-client|cancelQueries|1
src/queries/push-devices.ts#refreshPushDevices|query-client|invalidateQueries|1
src/queries/scoped-queries.ts#useScopedInfiniteQuery|query|useInfiniteQuery|1
src/queries/scoped-queries.ts#useScopedQuery|query|useQuery|1
src/queries/workspace-tags.ts#useWorkspaceTags|query-wrapper|useScopedQuery|1
src/app/(app)/drive/components/use-drive-tasks-filter-coworkers.ts#useDriveTasksFilterCoworkers|query-wrapper|useScopedQuery|1
src/components/drive/use-drive-organization-name.ts#useDriveOrganizationName|query-wrapper|useScopedQuery|1
`,
  request: `
src/app/(app)/documents/[id]/_lib/private-cached-document.ts#getPrivateCachedDocument|use cache: private|use cache: private|1
src/app/(app)/(welcome)/home-page-data.ts#readPrivateCachedHomeBot|use cache: private|use cache: private|1
src/app/(app)/(welcome)/home-page-data.ts#readPrivateCachedHomeGate|use cache: private|use cache: private|1
src/app/(app)/(welcome)/home-page-data.ts#readPrivateCachedHomeTop|use cache: private|use cache: private|1
src/app/(app)/ads/ads-page-data.ts#readPrivateCachedAdsPageScope|use cache: private|use cache: private|1
src/app/(app)/agents/[agentId]/jobs/_lib/get-cached-my-jobs.ts#<module>|request-cache|cache|1
src/app/(app)/agents/[agentId]/jobs/_lib/get-cached-my-jobs.ts#<module>|request-cache|cache|2
src/app/(app)/agents/[agentId]/jobs/_lib/load-job-details.ts#<module>|request-cache|cache|1
src/app/(app)/agents/agents-page-data.ts#readPrivateCachedBotDirectory|use cache: private|use cache: private|1
src/app/(app)/agents/agents-page-data.ts#readPrivateCachedBotManagement|use cache: private|use cache: private|1
src/app/(app)/agents/agents-page-data.ts#readPrivateCachedCatalog|use cache: private|use cache: private|1
src/app/(app)/agents/agents-page-data.ts#readPrivateCachedCoworkers|use cache: private|use cache: private|1
src/app/(app)/components/private-sidebar-cache.ts#<module>|request-cache|cache|1
src/app/(app)/components/private-sidebar-cache.ts#getPrivateCachedChatListArchivedAndMembers|use cache: private|use cache: private|1
src/app/(app)/components/private-sidebar-cache.ts#getPrivateCachedElsewherePins|use cache: private|use cache: private|1
src/app/(app)/components/private-sidebar-cache.ts#getPrivateCachedMembershipVisibleRooms|use cache: private|use cache: private|1
src/app/(app)/components/sidebar/components/personal-assistant-nav.tsx#<module>|request-cache|cache|1
src/app/(app)/developer/get-developer-vendor-admin-access.ts#<module>|request-cache|cache|1
src/app/(app)/projects/[projectId]/project-page-metadata.ts#readPrivateCachedProjectName|use cache: private|use cache: private|1
src/app/(app)/schedules/schedules-page-data.ts#readPrivateCachedSchedulesPageData|use cache: private|use cache: private|1
src/app/(app)/seo/seo-page-data.ts#readPrivateCachedSeoAuditIndex|use cache: private|use cache: private|1
src/app/(app)/social/social-page-data.ts#readPrivateCachedSocialPageData|use cache: private|use cache: private|1
src/app/(app)/studio/studio-page-data.ts#readPrivateCachedStudioPageData|use cache: private|use cache: private|1
src/app/(app)/tasks/archived/[taskId]/page.tsx#<module>|request-cache|cache|1
src/app/(app)/tasks/utils/private-task-detail-cache.ts#getPrivateCachedAssignedSeat|use cache: private|use cache: private|1
src/app/(app)/tasks/utils/private-task-detail-cache.ts#getPrivateCachedAvailableAgents|use cache: private|use cache: private|1
src/app/(app)/tasks/utils/private-task-detail-cache.ts#getPrivateCachedMentionableMembers|use cache: private|use cache: private|1
src/app/(app)/tasks/utils/private-task-detail-cache.ts#getPrivateCachedProject|use cache: private|use cache: private|1
src/app/(app)/tasks/utils/private-task-detail-cache.ts#getPrivateCachedViewerPlan|use cache: private|use cache: private|1
src/app/(app)/tasks/utils/private-task-detail-cache.ts#getPrivateCachedViewerSokoBot|use cache: private|use cache: private|1
src/app/(app)/tasks/utils/task-assignee-options.ts#<module>|request-cache|cache|1
src/app/(app)/tiktok-studio/tiktok-studio-page-data.ts#readPrivateCachedTikTokStudioPageData|use cache: private|use cache: private|1
src/lib/agents/core-loaders.ts#<module>|request-cache|cache|1
src/lib/agents/core-loaders.ts#<module>|request-cache|cache|2
src/lib/auth/auth.server.ts#<module>|request-cache|cache|1
src/lib/auth/auth.server.ts#<module>|request-cache|cache|2
src/lib/auth/auth.server.ts#<module>|request-cache|cache|3
src/lib/auth/auth.server.ts#<module>|request-cache|cache|4
src/lib/auth/auth.server.ts#readPrivateCachedSession|use cache: private|use cache: private|1
src/lib/auth/auth.server.ts#readRenderSession|use cache: private|use cache: private|1
src/lib/auth/organization-product-layout.tsx#isPrivateCachedProductLocked|use cache: private|use cache: private|1
src/lib/network/request-network.server.ts#<module>|request-cache|cache|1
src/lib/network/request-network.server.ts#<module>|request-cache|cache|2
src/lib/newsletter-access.server.ts#<module>|request-cache|cache|1
src/lib/services/chat-room.service.ts#<callback>|request-cache|cache|1
src/lib/services/chat-room.service.ts#<callback>|request-cache|cache|10
src/lib/services/chat-room.service.ts#<callback>|request-cache|cache|2
src/lib/services/chat-room.service.ts#<callback>|request-cache|cache|3
src/lib/services/chat-room.service.ts#<callback>|request-cache|cache|4
src/lib/services/chat-room.service.ts#<callback>|request-cache|cache|5
src/lib/services/chat-room.service.ts#<callback>|request-cache|cache|6
src/lib/services/chat-room.service.ts#<callback>|request-cache|cache|7
src/lib/services/chat-room.service.ts#<callback>|request-cache|cache|8
src/lib/services/chat-room.service.ts#<callback>|request-cache|cache|9
src/lib/services/data-room-viewer.server.ts#<module>|request-cache|cache|1
src/lib/services/design-md.service.ts#<callback>|request-cache|cache|1
src/lib/services/drive-share.server.ts#<module>|request-cache|cache|1
src/lib/services/mailbox.service.ts#<module>|request-cache|cache|1
src/lib/services/mailbox.service.ts#<module>|request-cache|cache|2
src/lib/services/newsletter.service.ts#<module>|request-cache|cache|1
src/lib/services/newsletter.service.ts#<module>|request-cache|cache|2
src/lib/services/newsletter.service.ts#<module>|request-cache|cache|3
src/lib/services/organization-seat.service.ts#<callback>|request-cache|cache|1
src/lib/services/share.service.ts#<callback>|request-cache|cache|1
src/lib/services/user.service.ts#<callback>|request-cache|cache|1
src/lib/services/user.service.ts#<callback>|request-cache|cache|2
src/lib/services/user.service.ts#<callback>|request-cache|cache|3
src/lib/services/user.service.ts#<callback>|request-cache|cache|4
src/lib/services/user.service.ts#readRenderWorkspaces|use cache: private|use cache: private|1
src/lib/ui-preferences/files-view-mode.server.ts#<module>|request-cache|cache|1
src/lib/ui-preferences/tasks-view-mode.server.ts#<module>|request-cache|cache|1
`,
  excluded: `
src/app/(app)/agents/[agentId]/jobs/components/jobs-list.utils.ts#buildJobDayGroups|map|Map|1
`,
  deferred: `
src/app/(app)/(welcome)/home-page-data.ts#readPrivateCachedHomeFeed|use cache: private|use cache: private|1
src/app/(app)/components/new-task-wizard.tsx#NewTaskWizardModal|query|useQuery|1
src/app/(app)/components/new-task-wizard.tsx#toWizardOptions|map|Map|1
src/app/(app)/drive/tables/table-create-dialog.tsx#TableCreateDialog|query|useQuery|1
src/app/(app)/drive/tables/table-create-dialog.tsx#fetchCsvFile|fetch|fetch|1
src/app/(app)/projects/[projectId]/project-overview-data.ts#readPrivateCachedProjectOverviewData|use cache: private|use cache: private|1
src/app/(app)/projects/projects-page-data.ts#readPrivateCachedProjectsPageData|use cache: private|use cache: private|1
src/app/(app)/tasks/utils/private-task-detail-cache.ts#getPrivateCachedTask|use cache: private|use cache: private|1
src/app/(app)/tasks/utils/tasks-page-data.ts#readPrivateCachedTasksPageData|use cache: private|use cache: private|1
src/app/(app)/tasks/utils/tasks-page-data.ts#readTasksPageData|map|Map|1
src/components/admin/async-search-combobox.tsx#AsyncSearchCombobox|query|useQuery|1
src/hooks/effects/use-mark-agent-unavailable.ts#<module>|map|Map|1
`,
} as const;

const VERDICTS = {
  network: {
    reason: "Network-owned query/patch, preserving the legacy Mainnet identity",
    test: "Job Network cache identity; history corpus Network ownership; scoped Project and Task tests",
  },
  shared: {
    reason:
      "Shared resource, projected fields, UI state or cache infrastructure; inspect the compiler-resolved retained type",
    test: "existing colocated tests; exact cache-site inventory",
  },
  request: {
    reason:
      "React request memoization or private cache reads immutable request headers; not a persistent server credential cache",
    test: "catalog request admission; exact cache-site inventory",
  },
  excluded: {
    reason:
      "buildJobDayGroups creates a temporary grouping Map for one render; it is not storage",
    test: "jobs-list.utils.test.ts",
  },
  deferred: {
    reason:
      "Additional mixed holder or private Router-cache proof; coordinator requires follow-up without further edits",
    test: "Follow-up timelines in 35-1-report.md; not claimed as two-Network proof",
  },
} as const;

function checkedSites() {
  return Object.entries(CHECKED_SITES).flatMap(([classification, listing]) =>
    listing
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((id) => ({
        id,
        classification,
        ...VERDICTS[classification as keyof typeof VERDICTS],
      })),
  );
}

// Keyed by site ID, so one unrelated gap never hides or pollutes another.
function reviewProblems(
  sites: CacheSite[],
  checked: { id: string }[] = checkedSites(),
) {
  const discovered = new Set(sites.map((site) => site.id));
  const listed = checked.map((site) => site.id);
  return {
    missing: [...discovered].filter((id) => !listed.includes(id)).sort(),
    stale: listed.filter((id) => !discovered.has(id)).sort(),
    duplicate: listed.filter((id, index) => listed.indexOf(id) !== index),
  };
}

// Discovers the production tree plus scratch files served by the compiler host only.
function discoverWith(scratch: Record<string, string>) {
  const host = ts.createCompilerHost(parsed.options);
  const getSourceFile = host.getSourceFile.bind(host);
  const files = new Map(
    Object.entries(scratch).map(([name, source]) => [
      path.join(WEB_ROOT, name),
      source,
    ]),
  );
  host.getSourceFile = (
    name,
    languageVersion,
    onError,
    shouldCreateNewSourceFile,
  ) =>
    files.has(name)
      ? ts.createSourceFile(
          name,
          files.get(name)!,
          typeof languageVersion === "object"
            ? languageVersion.languageVersion
            : languageVersion,
          true,
        )
      : getSourceFile(
          name,
          languageVersion,
          onError,
          shouldCreateNewSourceFile,
        );
  const program = ts.createProgram(
    [...productionRoots, ...files.keys()],
    parsed.options,
    host,
  );
  return discover(program);
}

const query = (name: string) => `
  import { queryOptions } from "@tanstack/react-query";
  import { getJob } from "@/lib/actions/job/get-job.action";
  export const ${name} = () => queryOptions({ queryKey: ["jobs", "${name}"], queryFn: () => getJob({ jobId: "${name}" }) });
`;
const SCRATCH: Record<string, string> = {
  "src/network-inventory-mutation.ts": `
      import { queryOptions as aliased } from "@tanstack/react-query";
      import { getJob } from "@/lib/actions/job/get-job.action";
      import { coreClient } from "@/lib/clients/core.client";
      const wrapper = (id: string) => aliased({ queryKey: ["jobs", id], queryFn: () => getJob({ jobId: id }) });
      export const addedQuery = () => wrapper("same-id");
      const localAlias = aliased;
      export const aliasQuery = () => localAlias({ queryKey: ["jobs", "same-id"], queryFn: () => getJob({ jobId: "same-id" }) });
      export async function mixed() { "use cache: private"; return coreClient.getTasks(); }
    `,
  // An unrelated unreviewed site must not leak into the fixture's delta.
  "src/network-inventory-unrelated.ts": query("unrelatedQuery"),
  "src/network-inventory-a.ts": query("aQuery"),
  "src/network-inventory-b.ts": query("bQuery"),
};
const isScratch = (id: string) =>
  Object.keys(SCRATCH).some((name) => id.startsWith(`${name}#`));

const NOTE_CAP = 20;

function inventoryLines(problems: ReturnType<typeof reviewProblems>) {
  return Object.entries(problems).flatMap(([kind, ids]) => [
    ...ids.slice(0, NOTE_CAP).map((id) => `${kind}: ${id}`),
    ...(ids.length > NOTE_CAP
      ? [`${kind}: … ${ids.length - NOTE_CAP} more`]
      : []),
  ]);
}

function inventoryFailure(problems: ReturnType<typeof reviewProblems>) {
  return [
    "The Network switch's cache-site list is out of date. It belongs to the Network switch owner, not to the pull request that moved a site.",
    ...inventoryLines(problems),
    "To classify a missing id, add the id unchanged as its own line inside one block of CHECKED_SITES in apps/web/src/lib/network/network-cache-inventory.test.ts: `network`, `shared`, `request`, `excluded` or `deferred` (VERDICTS says what each means). Delete a stale line there, and one copy of a duplicate.",
  ].join("\n");
}

describe("exact cache-site inventory", () => {
  // One program for both cases; one build plus scan took 9-10 s idle on mini-dev and up to ~46 s on CI (2026-12-02), so 120 s is 2.6x the worst.
  let discovered: CacheSite[] = [];
  beforeAll(() => {
    discovered = discoverWith(SCRATCH);
  }, 120_000);

  it("reports each compiler-resolved cache site missing from the classification", () => {
    const live = discovered.filter((site) => !isScratch(site.id));
    const checked = checkedSites();
    if (process.env.NETWORK_CACHE_INVENTORY_REPORT) {
      writeFileSync(
        process.env.NETWORK_CACHE_INVENTORY_REPORT,
        JSON.stringify(
          live.map((site) => ({
            ...site,
            ...checked.find((entry) => entry.id === site.id),
          })),
          null,
          2,
        ),
      );
    }
    const problems = reviewProblems(live, checked);
    expect(problems, inventoryFailure(problems)).toEqual({
      missing: [],
      stale: [],
      duplicate: [],
    });
    for (const site of live) {
      expect(site.retained).not.toBe("");
      expect(site.requestSource).not.toBe("");
      expect(site.keyFactory).toBeDefined();
    }
  });

  it("discovers an imported alias, a query wrapper and a private mixed holder added in scratch", () => {
    const ids = (file: string) =>
      discovered
        .map((site) => site.id)
        .filter((id) => id.startsWith(`src/${file}.ts#`));
    expect(ids("network-inventory-mutation")).toEqual([
      "src/network-inventory-mutation.ts#addedQuery|query-wrapper|wrapper|1",
      "src/network-inventory-mutation.ts#aliasQuery|query|localAlias|1",
      "src/network-inventory-mutation.ts#mixed|use cache: private|use cache: private|1",
      "src/network-inventory-mutation.ts#wrapper|query|aliased|1",
    ]);
    // Two independently classified files compose; the unrelated site stays missing.
    const [a, b, unrelated] = ["a", "b", "unrelated"].map((name) => {
      const found = ids(`network-inventory-${name}`);
      expect(found).toHaveLength(1);
      return found[0];
    });
    const scratchIds = [...ids("network-inventory-mutation"), a, b, unrelated];
    const classify = (...extra: string[]) => [
      ...checkedSites(),
      ...[...ids("network-inventory-mutation"), ...extra].map((id) => ({
        id,
      })),
    ];
    const missing = (checked: { id: string }[]) =>
      reviewProblems(discovered, checked).missing.filter((id) =>
        scratchIds.includes(id),
      );
    expect(missing(classify(a, b))).toEqual([unrelated]);
    expect(missing(classify(b))).toEqual([a, unrelated].sort());
    expect(missing(classify(a))).toEqual([b, unrelated].sort());
  });
});
