import type {
  AcknowledgeProjectSeoReviewRequest,
  AddProjectSeoPageRequest,
  CreateProjectSeoActionTaskRequest,
  CreateProjectSeoMonitorRequest,
  CreateProjectSeoScopeRequest,
  CreateTaskScheduleRunRequest,
  ImportProjectSeoAuditRequest,
  RecordProjectSeoPageChangeRequest,
  RequestProjectSeoAnalysisRequest,
  SaveProjectSeoBrandTermsRequest,
  SaveProjectSeoCompetitorRequest,
  SaveProjectSeoKeywordRequest,
  SetProjectSeoActionDismissedRequest,
  SetProjectSeoReviewDismissedRequest,
  SyncProjectSeoStatisticsRequest,
  TaskScheduleRuleReplacement,
  UpdateProjectSeoScopeRequest,
} from "@sokosumi/core-client";

/** Web intents carry generated request DTOs. Core owns their validation and authority. */
export type SeoCommand =
  | { kind: "add_page"; body: AddProjectSeoPageRequest }
  | { kind: "create_scope"; body: CreateProjectSeoScopeRequest }
  | {
      kind: "update_scope";
      scopeId: string;
      body: UpdateProjectSeoScopeRequest;
    }
  | { kind: "import_audit"; body: ImportProjectSeoAuditRequest }
  | { kind: "record_page_change"; body: RecordProjectSeoPageChangeRequest }
  | { kind: "save_brand_terms"; body: SaveProjectSeoBrandTermsRequest }
  | { kind: "create_monitor"; body: CreateProjectSeoMonitorRequest }
  | {
      kind: "monitor_state";
      monitorId: string;
      action: "pause" | "resume" | "end";
    }
  | ({
      kind: "monitor_run_now";
      monitorId: string;
    } & CreateTaskScheduleRunRequest)
  | {
      kind: "monitor_update";
      monitorId: string;
      expectedRevision: number;
      rule: TaskScheduleRuleReplacement;
    }
  | {
      kind: "request_analysis";
      body: RequestProjectSeoAnalysisRequest;
      markets?: Extract<
        NonNullable<RequestProjectSeoAnalysisRequest["fullAuditPrice"]>,
        { version: 2 }
      >["markets"];
    }
  /** The price terms never pass through the browser: the action approves them. */
  | { kind: "continue_crawl"; continues: string; idempotencyKey: string }
  | { kind: "save_keyword"; body: SaveProjectSeoKeywordRequest }
  | { kind: "save_competitor"; body: SaveProjectSeoCompetitorRequest }
  | { kind: "acknowledge_review"; body: AcknowledgeProjectSeoReviewRequest }
  | ({ kind: "set_action_dismissed" } & SetProjectSeoActionDismissedRequest)
  | { kind: "set_review_dismissed"; body: SetProjectSeoReviewDismissedRequest }
  | { kind: "create_action_task"; body: CreateProjectSeoActionTaskRequest }
  | { kind: "sync_statistics"; body: SyncProjectSeoStatisticsRequest };

/** A Google or goal decision belongs to the session that reviewed it. Older shared brief reviews identify the viewer. */
export function seoReviewIdentity(command: SeoCommand) {
  if (command.kind === "monitor_run_now" || command.kind === "continue_crawl")
    return "session";
  const analysis =
    command.kind === "request_analysis"
      ? command.body
      : command.kind === "create_monitor"
        ? command.body?.analysis
        : undefined;
  if (
    analysis?.kind === "audit_full" ||
    analysis?.lightAudit ||
    analysis?.setupGoal
  )
    return "session";
  return analysis?.sharedBrief ? "viewer" : null;
}

/** One action of one check; action ids repeat across checks. */
export function seoActionKey(action: { observationId: string; id: string }) {
  return `${action.observationId}:${action.id}`;
}

/** A manual Run uses the frozen schedule revision. Other launches use their Core idempotency key. */
export function seoLaunchKey(command: SeoCommand) {
  if (command.kind === "request_analysis") return command.body.idempotencyKey;
  if (command.kind === "create_monitor") return command.body.operationId;
  if (command.kind === "monitor_run_now")
    return `run:${command.monitorId}:${command.expectedRevision}`;
  if (command.kind === "continue_crawl") return command.idempotencyKey;
  return null;
}
