/**
 * Stable machine-readable identifiers carried in the Core API error
 * envelope's optional `kind` field.
 *
 * Consumers (the web app) MUST match on these constants instead of the
 * human-readable `message`, which may be reworded at any time. Values are
 * part of the public API contract: never change an existing value, only add
 * new ones.
 */
export const CORE_API_ERROR_KINDS = {
  AI_BUDGET_EXCEEDED: "ai_budget_exceeded",
  CALENDAR_CLIENT_UPGRADE_REQUIRED: "calendar_client_upgrade_required",
  /** CMO is invite-only: the person is not on Core's `CMO_HIRE_ALLOWLIST`. */
  CMO_HIRE_NOT_ALLOWED: "cmo_hire_not_allowed",
  /** A `/v1/cmo` write came from another app than CMO's (`CMO_OAUTH_CLIENT_ID`). */
  CMO_CLIENT_REQUIRED: "cmo_client_required",
  /** The Project has a live Cuso, so only CMO changes it (ADR 0066). */
  CMO_PROJECT_READ_ONLY: "cmo_project_read_only",
  /** The person already hired a Cuso nobody paid for; `unpaidCuso` names him. */
  CMO_UNPAID_CUSO: "cmo_unpaid_cuso",
  /** A test copy's source has no live Cuso the person can see (ADR 0073). */
  CMO_TEST_COPY_SOURCE_NOT_HIRED: "cmo_test_copy_source_not_hired",
  /** A test copy was asked for in another organization than its source's. */
  CMO_TEST_COPY_OTHER_ORGANIZATION: "cmo_test_copy_other_organization",
  /** The source is itself a test copy. */
  CMO_TEST_COPY_OF_TEST_COPY: "cmo_test_copy_of_test_copy",
  /** Only an owner or admin of the source's organization, or a tester, copies. */
  CMO_TEST_COPY_NOT_ALLOWED: "cmo_test_copy_not_allowed",
  /** The Project already watches as many competitors as it may. */
  COMPETITOR_LIMIT_REACHED: "competitor_limit_reached",
  /** Another competitor of the Project holds the name. */
  COMPETITOR_NAME_TAKEN: "competitor_name_taken",
  /** An Undo for a removal that is no longer the competitor's latest change. */
  COMPETITOR_REMOVAL_STALE: "competitor_removal_stale",
  CONCURRENCY_CONFLICT: "concurrency_conflict",
  /** A channel being added already belongs to another contact; `existingContactId` names it. */
  CONTACT_CHANNEL_TAKEN: "contact_channel_taken",
  /** The contact changed since it was read; reload and apply the edit again. */
  CONTACT_VERSION_CONFLICT: "contact_version_conflict",
  /** A coworker must send `X-Context-Organization-Id`: the context user has no personal workspace. */
  CONTEXT_ORGANIZATION_REQUIRED: "context_organization_required",
  /** Direct self-reported coworker billing is restricted to FIRST_PARTY and VERIFIED vendors. */
  COWORKER_BILLING_NOT_ALLOWED: "coworker_billing_not_allowed",
  /** Reserved: older Core still sends it, and dropping it would make Core discard runner diagnostics. */
  COWORKER_MAINNET_SPEND_DISABLED: "coworker_mainnet_spend_disabled",
  /** The Coworker grant for this workspace is paused. */
  COWORKER_GRANT_PAUSED: "coworker_grant_paused",
  /** The Coworker grant for this workspace was denied, revoked, or expired. */
  COWORKER_GRANT_REVOKED: "coworker_grant_revoked",
  /** The Coworker grant spend policy is NONE (spending disabled). */
  COWORKER_SPEND_DISABLED: "coworker_spend_disabled",
  /** Masumi payment unlockTime is less than 7 days after submitResultTime for a third-party coworker. */
  DISPUTE_WINDOW_TOO_SHORT: "dispute_window_too_short",
  /** Masumi payment dispute window has already closed (now >= unlockTime). */
  DISPUTE_WINDOW_CLOSED: "dispute_window_closed",
  /** A file or folder in a data room gets no share link; invite people to the room instead. */
  DRIVE_SHARE_IN_DATA_ROOM: "drive_share_in_data_room",
  INTEGRATION_NOT_CONFIGURED: "integration_not_configured",
  INVOICE_INVALID: "invoice_invalid",
  INVOICE_NOT_FOUND: "invoice_not_found",
  /** The API key belongs to the other Network than `X-Sokosumi-Network` names. */
  API_KEY_NETWORK_MISMATCH: "api_key_network_mismatch",
  INSUFFICIENT_BALANCE: "insufficient_balance",
  /** A valid OAuth access token without `sokosumi:api` (RFC 6750 §3.1). */
  INSUFFICIENT_SCOPE: "insufficient_scope",
  /** The feature is available on Mainnet only, not Preprod. */
  MAINNET_ONLY_FEATURE: "mainnet_only_feature",
  /** New emails from the Mailbox are paused after a spam report or failed addresses; replies go on, except to people added to them, whom `recipients` lists. */
  MAILBOX_COMPOSE_PAUSED: "mailbox_compose_paused",
  /** Core or Resend refuses to forward the email: a file's type, its size, the number of files, or an address. Nothing was sent. */
  MAILBOX_FORWARD_REFUSED: "mailbox_forward_refused",
  /** Core refuses the files of an email, or Resend refuses an email that has some: it does not reliably tell why. Nothing was sent. */
  MAILBOX_FILES_REFUSED: "mailbox_files_refused",
  /** Someone else changed who the thread is assigned to; `assignee` is who it is now, or null. */
  MAILBOX_ASSIGNEE_CHANGED: "mailbox_assignee_changed",
  /** The draft was sent, or may have been, with another text, other recipients or other files. */
  MAILBOX_DRAFT_CHANGED: "mailbox_draft_changed",
  /** Someone else writes the saved draft now, or it was saved in another window. */
  MAILBOX_SAVED_DRAFT_CHANGED: "mailbox_saved_draft_changed",
  /** The saved draft was sent or discarded. */
  MAILBOX_SAVED_DRAFT_GONE: "mailbox_saved_draft_gone",
  /** Not a plain email address, or it takes no mail, is Cuso's, or Resend refuses to send to it; `recipients` lists which, when known. */
  MAILBOX_RECIPIENT_INVALID: "mailbox_recipient_invalid",
  /** An earlier reply of the person in the thread, or new email, may be out; `unresolvedReplyId` names it, and `unresolvedKind` says when it is a forward. */
  MAILBOX_REPLY_UNRESOLVED: "mailbox_reply_unresolved",
  /** A reply would reach others than the sender saw; `recipients` lists them. */
  MAILBOX_RECIPIENTS_CHANGED: "mailbox_recipients_changed",
  /** The email takes no reply: no person wrote it, or it names no one clear address. */
  MAILBOX_EMAIL_TAKES_NO_REPLY: "mailbox_email_takes_no_reply",
  /** Someone else answered the thread, or is answering it, and the sender was not shown it; `answersKey` stands for those answers. */
  MAILBOX_THREAD_ANSWERED: "mailbox_thread_answered",
  /** The inbox already holds mail; connecting it needs a stated reason. */
  MAILBOX_HISTORY_REASON_REQUIRED: "mailbox_history_reason_required",
  /** The inbox's address is reserved; connecting it needs a stated reason. */
  MAILBOX_RESERVED_REASON_REQUIRED: "mailbox_reserved_reason_required",
  MEMBER_NOT_FOUND: "member_not_found",
  /** A Coworker's payment names another Network than `X-Sokosumi-Network`. */
  NETWORK_MISMATCH: "network_mismatch",
  /** `X-Sokosumi-Network` names no Network: only `mainnet` and `preprod` are. */
  NETWORK_UNKNOWN: "network_unknown",
  NEWSLETTER_APPROVAL_REQUIRED: "newsletter_approval_required",
  NEWSLETTER_SENDER_NOT_CONFIGURED: "newsletter_sender_not_configured",
  NEWSLETTER_NO_ACTIVE_SUBSCRIBERS: "newsletter_no_active_subscribers",
  /** The user has no workspace, or a coworker may not act in the preferred one. */
  NO_PREFERRED_WORKSPACE: "no_preferred_workspace",
  ORGANIZATION_MEMBERSHIP_REQUIRED: "organization_membership_required",
  /** The person may own or join no more organizations. */
  ORGANIZATION_LIMIT_REACHED: "organization_limit_reached",
  ORGANIZATION_NOT_FOUND: "organization_not_found",
  /** The organization has no DESIGN.md a Project could start from. */
  ORGANIZATION_DESIGN_MD_MISSING: "organization_design_md_missing",
  ORGANIZATION_ROLE_FORBIDDEN: "organization_role_forbidden",
  ORGANIZATION_SEAT_REQUIRED: "organization_seat_required",
  SEAT_CAPACITY_EXCEEDED: "seat_capacity_exceeded",
  SUBSCRIPTION_CHANGE_NOT_ALLOWED: "subscription_change_not_allowed",
  SUBSCRIPTION_NOT_ACTIVE: "subscription_not_active",
  /** Stripe could not collect the payment, so the subscription was left unchanged. */
  SUBSCRIPTION_PAYMENT_FAILED: "subscription_payment_failed",
  SUBSCRIPTION_SEATS_BELOW_ASSIGNED: "subscription_seats_below_assigned",
  FREE_CREDIT_INVALID: "free_credit_invalid",
  LAST_WORKSPACE: "last_workspace",
  PERSONAL_WORKSPACE_MISSING: "personal_workspace_missing",
  /** A person approves, publishes or sends this in Sokosumi (ADR 0077); `webUrl` links the item. */
  PERSON_APPROVAL_REQUIRED: "person_approval_required",
  /** The request names Preprod, and Preprod is switched off on this deployment. */
  PREPROD_OFF: "preprod_off",
  PREPROD_PAUSED: "preprod_paused",
  PREPROD_CONTROL_UNAVAILABLE: "preprod_control_unavailable",
  /** The request names Preprod, and the caller has no Preprod access in this Workspace. */
  PREPROD_ACCESS_REQUIRED: "preprod_access_required",
  PROJECT_DELETION_REMOVED: "project_deletion_removed",
  /** The Project already has a DESIGN.md; a copy only fills an empty one. */
  PROJECT_DESIGN_MD_EXISTS: "project_design_md_exists",
  SEO_AUDIT_ACTIVE_CHECK: "seo_audit_active_check",
  SEO_AUDIT_ACTIVE_CHAT: "seo_audit_active_chat",
  SEO_AUDIT_RESUMABLE_MONITOR: "seo_audit_resumable_monitor",
  SEO_AUDIT_TASK_SCOPE_CONFLICT: "seo_audit_task_scope_conflict",
  SEO_GSC_NOT_CONNECTED: "seo_gsc_not_connected",
  SEO_GSC_RECONNECT: "seo_gsc_reconnect",
  SEO_GSC_PROPERTY: "seo_gsc_property",
  SEO_GSC_UNAVAILABLE: "seo_gsc_unavailable",
  /** Google answered a Task read with more than Core forwards to the SEO worker. */
  SEO_GSC_RESPONSE_TOO_LARGE: "seo_gsc_response_too_large",
  SEO_GA4_NOT_CONNECTED: "seo_ga4_not_connected",
  SEO_GA4_RECONNECT: "seo_ga4_reconnect",
  SEO_GA4_PROPERTY: "seo_ga4_property",
  SEO_GA4_UNAVAILABLE: "seo_ga4_unavailable",
  /** Google Analytics answered a Task read with more than Core forwards to the SEO worker. */
  SEO_GA4_RESPONSE_TOO_LARGE: "seo_ga4_response_too_large",
  SEO_WEB_ANALYTICS_NOT_CONNECTED: "seo_web_analytics_not_connected",
  SEO_WEB_ANALYTICS_RECONNECT: "seo_web_analytics_reconnect",
  /** The provider refused the saved key: a missing permission, plan or site access. */
  SEO_WEB_ANALYTICS_REFUSED: "seo_web_analytics_refused",
  SEO_WEB_ANALYTICS_UNAVAILABLE: "seo_web_analytics_unavailable",
  SCHEDULE_RUN_STATE_CONFLICT: "schedule_run_state_conflict",
  SCHEDULE_RUN_TARGET_INVALID: "schedule_run_target_invalid",
  QUEUED_REQUIRES_RUN_AT: "queued_requires_run_at",
  RUN_AT_NOT_IN_FUTURE: "run_at_not_in_future",
  STATUS_NOT_SELECTABLE: "status_not_selectable",
  SCHEDULE_OPERATION_CONFLICT: "schedule_operation_conflict",
  SCHEDULE_REVISION_CONFLICT: "schedule_revision_conflict",
  SCHEDULE_STATE_CONFLICT: "schedule_state_conflict",
  SOCIAL_POST_REVISION_CONFLICT: "social_post_revision_conflict",
  /** A Soko Bot turn was cancelled, paused or expired; its runner stops. */
  SOKO_BOT_TURN_INACTIVE: "soko_bot_turn_inactive",
  SOKO_BOT_NETWORK_STALE: "soko_bot_network_stale",
  /** A chat runtime key may not serve its Room now: switched off, revoked access or another Network. */
  CHAT_RUNTIME_UNAVAILABLE: "chat_runtime_unavailable",
  /** A pull turn's claim lost its lease, was settled or already started; the runtime stops it. */
  CHAT_RUNTIME_TURN_INACTIVE: "chat_runtime_turn_inactive",
  SOCIAL_FACEBOOK_PAGE_REQUIRED: "social_facebook_page_required",
  SOCIAL_YOUTUBE_CHANNEL_REQUIRED: "social_youtube_channel_required",
  /** YouTube's API quota is used up; the sign-in worked and can be retried later. */
  SOCIAL_YOUTUBE_QUOTA_EXCEEDED: "social_youtube_quota_exceeded",
  TASK_WORKSPACE_TAGS_CHANGED: "task_workspace_tags_changed",
  TASK_SCHEDULE_MOVED: "task_schedule_moved",
  /** A third-party coworker spend requires human approval; `approvalId` names the parked request. */
  SPEND_APPROVAL_REQUIRED: "spend_approval_required",
  /** Another spend approval is already pending on this Task. */
  SPEND_APPROVAL_PENDING: "spend_approval_pending",
  /** The supplied spend approval voucher is missing, expired, already consumed, or mismatched. */
  SPEND_APPROVAL_INVALID: "spend_approval_invalid",
  /** The workspace policy blocks third-party coworkers from being added to Tasks. */
  THIRD_PARTY_COWORKER_BLOCKED: "third_party_coworker_blocked",
  /** Task status does not allow credit charges; only active execution statuses are chargeable. */
  TASK_STATUS_NOT_CHARGEABLE: "task_status_not_chargeable",
  /** Non-grandfathered third-party coworker attempted to call a blocked non-task route. */
  THIRD_PARTY_ROUTE_FORBIDDEN: "third_party_route_forbidden",
  /** The Task moved to another status than the caller's `expectedStatus` precondition. */
  TASK_STATUS_CONFLICT: "task_status_conflict",
  WORKSPACE_HAS_DEPENDENTS: "workspace_has_dependents",
  CHANNEL_SLUG_TAKEN: "channel_slug_taken",
  PROJECT_IDENTIFIER_TAKEN: "project_identifier_taken",
} as const;

export type CoreApiErrorKind =
  (typeof CORE_API_ERROR_KINDS)[keyof typeof CORE_API_ERROR_KINDS];
