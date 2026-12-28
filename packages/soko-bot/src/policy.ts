import type { DecisionReceipt } from "./decision-receipts.js";
import {
  SOKO_BOT_SEO_CAPABILITIES,
  SOKO_BOT_SEO_READ_CAPABILITIES,
  SOKO_BOT_SEO_WRITE_CAPABILITIES,
} from "./seo.js";

export const SOKO_BOT_ROUTES = [
  "DIRECT_RESPONSE",
  "CLARIFY",
  "DELEGATE_TASK",
  "HIRE_AGENT",
  "MANAGE_WORK",
  "MIXED",
] as const;

export type SokoBotRoute = (typeof SOKO_BOT_ROUTES)[number];

export const SOKO_BOT_CAPABILITIES = [
  ...SOKO_BOT_SEO_CAPABILITIES,
  "refresh_context",
  "read_context",
  "find_coworkers",
  "create_task",
  "update_task",
  "archive_task",
  "assign_task",
  "get_task_status",
  "preview_result",
  "list_tasks",
  "reply_to_task",
  "update_assigned_task",
  "link_tasks",
  "set_task_parent",
  "list_followed_tasks",
  "stop_following_task",
  "find_agents",
  "get_agent_input_schema",
  "hire_agent",
  "list_x402_resources",
  "quote_x402_resource",
  "call_x402_resource",
  "get_job_status",
  "provide_job_input",
  "read_memory",
  "update_memory",
  "list_schedules",
  "create_schedule",
  "update_schedule",
  "manage_reminder",
  "delete_schedule",
  "save_task_schedule",
  "delete_task_schedule",
  "list_chats",
  "read_chat",
  "post_chat",
  "open_direct_chat",
  "ask_coworker",
  "send_message",
  "list_recipients",
  "list_files",
  "read_file",
  "list_tables",
  "read_table",
  "upload_file",
  "move_file",
  "delete_file",
  "update_emails",
  "draft_email",
  "send_email_draft",
  "save_email_attachment",
  "generate_image",
  "get_image",
  "generate_video",
  "get_video",
  "generate_edited_video",
  "generate_talking_video",
  "generate_voiceover",
  "list_skills",
  "install_skill",
  "remove_skill",
  "create_table",
  "write_table_rows",
  "update_table_columns",
  "search_contacts",
  "count_contacts",
  "get_contact",
  "list_contact_lists",
  "search_companies",
  "get_company",
  "find_contact_duplicates",
  "upsert_contact",
  "update_contact",
  "log_contact_interaction",
  "merge_contacts",
  "manage_contact_lists",
  "update_company",
  "bulk_update_contacts",
  "export_contacts_to_table",
  "find_people",
  "enrich_contact",
  "fundraising_pipeline",
  "investor_warm_paths",
  "find_investors",
  "create_project",
  "update_project",
  "list_integrations",
  "find_integrations",
  "search_inbox",
  "read_email",
  "evaluate_with_jev",
  "list_calendar_events",
  "list_integration_tools",
  "read_integration_tool",
  "run_integration_tool",
  "list_mcp_tools",
  "read_mcp_tool",
  "run_mcp_tool",
  "list_project_social_accounts",
  "get_posting_instructions",
  "list_ad_accounts",
  "list_ad_campaigns",
  "find_ad_targeting",
  "get_market_keywords",
  "get_ad_campaign",
  "create_ad_campaign",
  "update_ad_campaign",
  "edit_ad_campaign",
  "delete_ad_campaign",
  "list_social_posts",
  "list_social_post_statistics",
  "refresh_social_post_statistics",
  "list_social_account_statistics",
  "refresh_social_account_statistics",
  "get_social_post",
  "create_social_post",
  "newsletter_draft_issue",
  "get_newsletter",
  "list_newsletter_issues",
  "get_newsletter_issue",
  "get_newsletter_analytics",
  "list_newsletter_subscribers",
  "create_newsletter_issue",
  "update_newsletter_issue",
  "delete_newsletter_issue",
  "preview_newsletter_issue",
  "preview_newsletter_signup_form",
  "submit_newsletter_issue",
  "update_newsletter_settings",
  "add_newsletter_subscriber",
  "import_newsletter_subscribers",
  "add_newsletter_subscribers_from_contacts",
  "update_newsletter_subscriber",
  "remove_newsletter_subscriber",
  "update_social_post",
  "update_social_posts",
  "schedule_social_post",
  "cancel_social_post",
  "publish_social_post",
  "web_search",
  "web_fetch",
  "bash",
  "workspace_read",
  "workspace_write",
  "workspace_list",
  "workspace_search",
  "update_plan",
  "run_subagent",
  "save_brand_brain",
  "save_strategy",
  "report_update",
  "search_exa",
  "read_social_profile",
  "read_writing_skill",
  "read_skill",
  "find_style_references",
  "write_month_pieces",
  "write_strategy",
  "write_owner_email",
  "read_calendar",
  "read_strategy",
  "read_brand_brain",
  "read_report",
  "read_competitor_moves",
  "read_trend_breakouts",
  "read_trend_post",
  "manage_trend_watchlist",
  "manage_brand_pictures",
  "pause_production",
  "list_social_comments",
  "handle_social_comment",
  "read_seo",
  "research_keywords",
  "research_competitor_keywords",
  "check_search_rankings",
  "save_seo_suggestions",
  "check_competitors",
  "save_competitor_feed",
  "start_background_run",
  "list_background_runs",
  "stop_background_run",
  "wait_for",
  "workspace_import_file",
  "list_announcements",
  "save_announcement",
  "publish_announcement",
] as const;

export type SokoBotCapability = (typeof SOKO_BOT_CAPABILITIES)[number];

/**
 * The announcements every Sokosumi user sees, as a sidebar card and a popup.
 * Core offers them only to the bots listed in SOKO_BOT_ANNOUNCEMENT_BOT_IDS
 * and checks the list again on each call. Saving keeps a draft nobody sees;
 * only publish_announcement, on the owner's word in chat or in their own
 * schedule, shows or ends one.
 */
export const SOKO_BOT_ANNOUNCEMENT_CAPABILITIES = [
  "list_announcements",
  "save_announcement",
  "publish_announcement",
] as const satisfies readonly SokoBotCapability[];

export function isSokoBotAnnouncementCapability(
  value: string,
): value is (typeof SOKO_BOT_ANNOUNCEMENT_CAPABILITIES)[number] {
  return (SOKO_BOT_ANNOUNCEMENT_CAPABILITIES as readonly string[]).includes(
    value,
  );
}

/**
 * Cuso's reads of what his organized context leaves out (cmo-v23): the
 * calendar, the strategy's parts, the Brand Brain's sections, the reports and
 * the competitor moves. Read-only, capped, and only his own Project's.
 */
export const SOKO_BOT_CMO_READ_CAPABILITIES = [
  "read_calendar",
  "read_strategy",
  "read_brand_brain",
  "read_report",
  "read_competitor_moves",
] as const satisfies readonly SokoBotCapability[];

export function isSokoBotCmoReadCapability(value: string): boolean {
  return (SOKO_BOT_CMO_READ_CAPABILITIES as readonly string[]).includes(value);
}

/**
 * Opt-in CMO Trend Radar read tools. Offered only on CMO versions with
 * `trendRadar: true`, keeping frozen `cmo-v1..cmo-v29` and all non-CMO
 * versions untouched.
 */
export const SOKO_BOT_CMO_TREND_CAPABILITIES = [
  "read_trend_breakouts",
  "read_trend_post",
] as const satisfies readonly SokoBotCapability[];

export function isSokoBotCmoTrendCapability(
  value: string,
): value is (typeof SOKO_BOT_CMO_TREND_CAPABILITIES)[number] {
  return (SOKO_BOT_CMO_TREND_CAPABILITIES as readonly string[]).includes(value);
}

/**
 * Opt-in CMO Trend Radar watchlist management tool. Offered only on CMO
 * versions with `trendWatchlistChat: true`, keeping frozen `cmo-v1..cmo-v30`
 * and all non-CMO versions untouched.
 */
export const SOKO_BOT_CMO_TREND_WATCHLIST_CAPABILITIES = [
  "manage_trend_watchlist",
] as const satisfies readonly SokoBotCapability[];

export function isSokoBotCmoTrendWatchlistCapability(
  value: string,
): value is (typeof SOKO_BOT_CMO_TREND_WATCHLIST_CAPABILITIES)[number] {
  return (
    SOKO_BOT_CMO_TREND_WATCHLIST_CAPABILITIES as readonly string[]
  ).includes(value);
}

/**
 * Opt-in CMO tool that changes the Project's brand pictures and logo from
 * chat. Offered only on CMO versions with the `cmo-brand-pictures` skill
 * (cmo-v43 on).
 */
export const SOKO_BOT_CMO_BRAND_PICTURE_CAPABILITIES = [
  "manage_brand_pictures",
] as const satisfies readonly SokoBotCapability[];

export function isSokoBotCmoBrandPictureCapability(value: string): boolean {
  return (
    SOKO_BOT_CMO_BRAND_PICTURE_CAPABILITIES as readonly string[]
  ).includes(value);
}

/**
 * Opt-in CMO tool that pauses and resumes the making of the month's pieces
 * when the owner asks in chat. Offered only on CMO versions with the
 * `cmo-production-pause` skill (cmo-v44 on).
 */
export const SOKO_BOT_CMO_PRODUCTION_PAUSE_CAPABILITIES = [
  "pause_production",
] as const satisfies readonly SokoBotCapability[];

export function isSokoBotCmoProductionPauseCapability(value: string): boolean {
  return (
    SOKO_BOT_CMO_PRODUCTION_PAUSE_CAPABILITIES as readonly string[]
  ).includes(value);
}

/**
 * Tools only CMO (Cuso) bots carry. They write the bot's own marketing
 * workspace (Brand Brain, strategy), so a CMO bot has them on every turn and
 * no other bot ever does; `applyVersionCapabilities` enforces both.
 */
export const SOKO_BOT_CMO_CAPABILITIES = [
  "save_brand_brain",
  "save_strategy",
  "report_update",
  "search_exa",
  "read_social_profile",
  // How Cuso writes each kind of piece, read before he writes it.
  "read_writing_skill",
  // Old ads, posters and labels a picture can take its look from.
  "find_style_references",
  // Core writes the month's pieces at once (cmo-v6's production run).
  "write_month_pieces",
  // Core writes, checks and saves the strategy in one step (cmo-v25).
  "write_strategy",
  // What an organized context leaves out, read when a turn needs it (cmo-v23).
  ...SOKO_BOT_CMO_READ_CAPABILITIES,
  // The daily reply round: comments on the Project's own posts.
  "list_social_comments",
  "handle_social_comment",
  // The SEO tab: the weekly audit, Search Console, keyword research, the
  // searches that name a competitor, the SEO specialist's position checks,
  // and the articles and page changes.
  "read_seo",
  "research_keywords",
  "research_competitor_keywords",
  "check_search_rankings",
  "save_seo_suggestions",
] as const satisfies readonly SokoBotCapability[];

export function isSokoBotCmoCapability(value: string): boolean {
  return (SOKO_BOT_CMO_CAPABILITIES as readonly string[]).includes(value);
}

/**
 * A Project's competitor monitoring: what Core's weekly check found, and
 * the week's feed. Core offers them to a bot only while the weekly check is
 * on for a Project it works in, and checks the Project again on each call.
 * A CMO bot always carries them: its check runs while it is paid for.
 */
export const SOKO_BOT_COMPETITOR_CAPABILITIES = [
  "check_competitors",
  "save_competitor_feed",
] as const satisfies readonly SokoBotCapability[];

export function isSokoBotCompetitorCapability(
  value: string,
): value is (typeof SOKO_BOT_COMPETITOR_CAPABILITIES)[number] {
  return (SOKO_BOT_COMPETITOR_CAPABILITIES as readonly string[]).includes(
    value,
  );
}

/**
 * Every tool on a Project's newsletter. Core offers them only while the
 * newsletter is available to the bot's Project, and checks the same scope on
 * each call. Approving, scheduling and sending stay with a person in the
 * Newsletter UI, so no tool here does any of them.
 */
export const SOKO_BOT_NEWSLETTER_CAPABILITIES = [
  "newsletter_draft_issue",
  "get_newsletter",
  "list_newsletter_issues",
  "get_newsletter_issue",
  "get_newsletter_analytics",
  "list_newsletter_subscribers",
  "create_newsletter_issue",
  "update_newsletter_issue",
  "delete_newsletter_issue",
  "preview_newsletter_issue",
  "preview_newsletter_signup_form",
  "submit_newsletter_issue",
  "update_newsletter_settings",
  "add_newsletter_subscriber",
  "import_newsletter_subscribers",
  "add_newsletter_subscribers_from_contacts",
  "update_newsletter_subscriber",
  "remove_newsletter_subscriber",
] as const satisfies readonly SokoBotCapability[];

export function isSokoBotNewsletterCapability(
  value: string,
): value is (typeof SOKO_BOT_NEWSLETTER_CAPABILITIES)[number] {
  return (SOKO_BOT_NEWSLETTER_CAPABILITIES as readonly string[]).includes(
    value,
  );
}

/**
 * Tools that run inside the bot's own sandbox: the web, a shell and a
 * persistent workspace. They touch no Sokosumi data, so every owner route
 * carries them; the teammate and bot-to-bot ceilings leave them out because the
 * workspace is the owner's, and Core strips them from turns it wrote itself.
 */
export const SOKO_BOT_SANDBOX_CAPABILITIES = [
  "web_search",
  "web_fetch",
  "bash",
  "workspace_read",
  "workspace_write",
  "workspace_list",
  "workspace_search",
  "update_plan",
  "run_subagent",
  "workspace_import_file",
] as const satisfies readonly SokoBotCapability[];

export function isSokoBotSandboxCapability(
  value: string,
): value is (typeof SOKO_BOT_SANDBOX_CAPABILITIES)[number] {
  return (SOKO_BOT_SANDBOX_CAPABILITIES as readonly string[]).includes(value);
}

export * from "./policy-taint.js";

export const SOKO_BOT_DIRECT_READ_CAPABILITIES = [
  ...SOKO_BOT_SEO_READ_CAPABILITIES,
  "refresh_context",
  // What a small packet (v38) lists in its map but does not show.
  "read_context",
  "get_task_status",
  "preview_result",
  "list_tasks",
  "list_followed_tasks",
  "get_job_status",
  "read_memory",
  "list_schedules",
  "list_chats",
  "read_chat",
  "list_recipients",
  "list_files",
  "read_file",
  "get_image",
  "get_video",
  "list_announcements",
  "list_skills",
  "list_tables",
  "read_table",
  "search_contacts",
  "count_contacts",
  "get_contact",
  "list_contact_lists",
  "search_companies",
  "get_company",
  "find_contact_duplicates",
  "fundraising_pipeline",
  "investor_warm_paths",
  "list_integrations",
  "find_integrations",
  "search_inbox",
  "read_email",
  // Asks Jev typed questions about text the bot passes in; changes nothing.
  "evaluate_with_jev",
  "list_calendar_events",
  "list_integration_tools",
  // Only tools Composio marks read-only; Core refuses the rest.
  "read_integration_tool",
  // The owner's MCP servers; only tools the owner labelled as reading.
  "list_mcp_tools",
  "read_mcp_tool",
  "list_project_social_accounts",
  "get_posting_instructions",
  "list_ad_accounts",
  "list_ad_campaigns",
  "find_ad_targeting",
  "get_market_keywords",
  "get_ad_campaign",
  "list_social_posts",
  "list_social_post_statistics",
  "refresh_social_post_statistics",
  "list_social_account_statistics",
  "refresh_social_account_statistics",
  "get_social_post",
  "get_newsletter",
  "list_newsletter_issues",
  "get_newsletter_issue",
  "get_newsletter_analytics",
  "list_newsletter_subscribers",
  // Renders an issue for review; it never saves or sends one.
  "preview_newsletter_issue",
  "preview_newsletter_signup_form",
  "list_background_runs",
  // Reads the marketplace listing in Sokosumi and spends nothing, so "what
  // could this cost?" is answerable below the hire route's bar. The input
  // schema stays on the hire route: fetching it calls the seller's server.
  "find_agents",
  // Reads the registry-validated spec copy Core holds; calls no seller.
  "list_x402_resources",
] as const satisfies readonly SokoBotCapability[];

const DIRECT_READ_CAPABILITIES = SOKO_BOT_DIRECT_READ_CAPABILITIES;

/** Social posts can publish externally, including edits to already queued content. */
const SOCIAL_WRITE_CAPABILITIES = [
  "create_social_post",
  "update_social_post",
  "update_social_posts",
  "schedule_social_post",
  "cancel_social_post",
  "publish_social_post",
] as const satisfies readonly SokoBotCapability[];

/** Creates campaigns (always paused), changes and deletes them in the owner's ad account. */
const ADS_WRITE_CAPABILITIES = [
  "create_ad_campaign",
  "update_ad_campaign",
  "edit_ad_campaign",
  "delete_ad_campaign",
] as const satisfies readonly SokoBotCapability[];

/** Long work the bot hands to itself in the background. */
const BACKGROUND_RUN_CAPABILITIES = [
  "start_background_run",
  "stop_background_run",
] as const satisfies readonly SokoBotCapability[];

/**
 * Follow-ups the bot sets up for itself, and the workspace's Task Schedules
 * it keeps for the owner. Core asks the owner's own chat for a change to a
 * Task Schedule someone else made.
 */
const SCHEDULE_CAPABILITIES = [
  "wait_for",
  "create_schedule",
  "update_schedule",
  "manage_reminder",
  "delete_schedule",
  "save_task_schedule",
  "delete_task_schedule",
] as const satisfies readonly SokoBotCapability[];

/**
 * The bot's own installed skills. Core allows them only in the owner's own
 * chat, when the owner asked: a skill is third-party instructions the bot
 * follows on every later turn.
 */
const SKILL_CAPABILITIES = [
  "install_skill",
  "remove_skill",
] as const satisfies readonly SokoBotCapability[];

/**
 * The workspace's shared contacts: people, their channels, interactions and
 * lists. Every member sees them, so they are writes, but nothing leaves
 * Sokosumi — web research may fill them, as the prospects feature asks.
 */
const CONTACT_WRITE_CAPABILITIES = [
  "upsert_contact",
  "update_contact",
  "log_contact_interaction",
  "merge_contacts",
  "manage_contact_lists",
  "update_company",
  "bulk_update_contacts",
  "export_contacts_to_table",
  "find_people",
  "enrich_contact",
  "find_investors",
] as const satisfies readonly SokoBotCapability[];

/** Writes into chat and the owner's Drive; not available on read-only routes. */
const CHAT_FILE_WRITE_CAPABILITIES = [
  "newsletter_draft_issue",
  "create_newsletter_issue",
  "update_newsletter_issue",
  "delete_newsletter_issue",
  // Asks a person to approve; approving and sending stay with them.
  "submit_newsletter_issue",
  // Sender, reply-to and welcome email changes also need the owner's word.
  "update_newsletter_settings",
  // Core runs these only on the owner's word in their own chat.
  "add_newsletter_subscriber",
  "import_newsletter_subscribers",
  "add_newsletter_subscribers_from_contacts",
  "update_newsletter_subscriber",
  "remove_newsletter_subscriber",
  "post_chat",
  // Starts a conversation with somebody who did not ask for one. A write in
  // the plainest sense: it puts the bot in front of a colleague.
  "open_direct_chat",
  // Opens a private channel of the owner, the bot and Coworkers and asks them
  // something. Nobody else is in it, so it is not an outward post.
  "ask_coworker",
  // Writes to whoever the bot names, in a room Core picks with a person in it.
  "send_message",
  "upload_file",
  "move_file",
  "delete_file",
  // The owner's mailbox: read state, archive, drafts. Sending is its own
  // tool, which Core allows only on the owner's word in their chat.
  "update_emails",
  "draft_email",
  "save_email_attachment",
  "generate_image",
  "generate_video",
  "generate_edited_video",
  "generate_talking_video",
  "generate_voiceover",
  "create_table",
  "write_table_rows",
  "update_table_columns",
  ...CONTACT_WRITE_CAPABILITIES,
  // The workspace's Projects: everyone sees them, nothing leaves Sokosumi.
  "create_project",
  "update_project",
  // Runs a real tool on a connected account (send, create, update). It is a
  // write in every sense, so it belongs with the writes rather than the reads.
  "run_integration_tool",
  // The same for a tool of the owner's MCP servers (ADR 0074).
  "run_mcp_tool",
  // A draft nobody sees; publishing it is Core-checked on the owner's word.
  "save_announcement",
  "publish_announcement",
] as const satisfies readonly SokoBotCapability[];

/**
 * A turn another assistant asked for: status reads, and nothing more.
 *
 * A consulted assistant answers by finishing its turn — the reply is posted
 * for it, in the room it was asked in. It gets no `post_chat`, which means it
 * cannot summon a third assistant, so a chain is one hop deep by construction
 * rather than by a counter. That also removes the only way it could post the
 * same answer twice, and the only way a room id supplied by the asking bot
 * could steer it somewhere its own owner cannot see.
 *
 * The cost is that A cannot ask B to go and consult C. That is deliberate: an
 * assistant deciding on its own to involve another is the step with nobody in
 * the room to notice it, and a person can always ask C directly.
 */
export const SOKO_BOT_BOT_TO_BOT_CAPABILITIES = [
  "refresh_context",
  "get_task_status",
  "list_tasks",
  "get_job_status",
] as const satisfies readonly SokoBotCapability[];

/**
 * What a guest turn may call: a turn someone other than a personal bot's owner
 * asked. A guest turn is built without the owner's account, memory, disk,
 * chats, Tasks or Jobs, so this is an allowlist: a tool missing here is denied,
 * and a new tool is denied until someone adds it.
 *
 * - `list_calendar_events` answers with busy blocks and nothing else.
 * - `refresh_context` returns the guest packet again.
 * - `read_skill` reads the version's built-in skill text.
 *
 * No `update_plan`: a request's stored plan may hold an earlier owner-shaped
 * turn's text, so a guest turn has no plan to read, write or replay.
 */
export const SOKO_BOT_GUEST_CAPABILITIES = [
  "list_calendar_events",
  "refresh_context",
  "read_skill",
] as const satisfies readonly SokoBotCapability[];

export function isSokoBotGuestCapability(value: string): boolean {
  return (SOKO_BOT_GUEST_CAPABILITIES as readonly string[]).includes(value);
}

/**
 * Everything a Preprod turn may use (owner decision of 2026-11-28): talk,
 * reads that change nothing, and hiring an Agent with its status and input.
 * Every other tool writes something shared or Mainnet-only that a rebuild of
 * Preprod could not remove.
 */
export const SOKO_BOT_PREPROD_CAPABILITIES = [
  "refresh_context",
  "get_task_status",
  "list_tasks",
  "list_followed_tasks",
  "preview_result",
  "read_memory",
  "list_schedules",
  "list_chats",
  "read_chat",
  "list_files",
  "read_file",
  "list_tables",
  "read_table",
  "list_skills",
  "find_agents",
  "get_agent_input_schema",
  "hire_agent",
  "get_job_status",
  "provide_job_input",
] as const satisfies readonly SokoBotCapability[];

export function isSokoBotPreprodCapability(value: string): boolean {
  return (SOKO_BOT_PREPROD_CAPABILITIES as readonly string[]).includes(value);
}

/**
 * Whether a hire exceeds what a turn nobody asked for may commit.
 *
 * A turn with no owner message is composed from untrusted material — mail
 * subjects, calendar titles, task comments — and hiring is the one tool that
 * buys from a marketplace outright. Text that talks its way onto that route
 * must not be able to spend the balance in one go. The owner asking for a
 * hire in their own chat is unaffected.
 */
export function exceedsUnattendedHireBudget(params: {
  source: string | null;
  chainDepth: number;
  maxCredits: number;
  ceiling: number;
}): boolean {
  const unattended = params.source !== "CHAT" || params.chainDepth > 0;
  return unattended && params.maxCredits > params.ceiling;
}

/** Who an unattended turn tells the bot to ask: a shared bot has no owner. */
function unattendedAsk(shared: boolean): string {
  return shared ? "the team in your shared room" : "the owner";
}

/** Why a second hire in a turn nobody asked for was refused. */
export function unattendedSecondHireRefusal(shared: boolean): string {
  return `A turn nobody asked for may hire once. Report what you found and ask ${unattendedAsk(shared)} before hiring again.`;
}

/** Why a hire over the unattended ceiling was refused. */
export function unattendedHireOverCeilingRefusal(
  shared: boolean,
  ceiling: number,
  maxCredits: number,
): string {
  return `A turn nobody asked for may commit at most ${ceiling} credits; this asked for ${maxCredits}. ${shared ? `Ask ${unattendedAsk(true)} instead.` : "Ask the owner in their chat instead."}`;
}

/** Reads plus the sandbox: what every owner turn starts from. */
const OWNER_BASE_CAPABILITIES = [
  ...DIRECT_READ_CAPABILITIES,
  ...SOKO_BOT_SANDBOX_CAPABILITIES,
] as const;

export const SOKO_BOT_ROUTE_CAPABILITIES = {
  // A question that needs an app not connected yet waits for it (app_connected).
  // A question may buy one small piece of paid data (an x402 resource) to
  // answer it; Core limits a question turn to one such call under the
  // unattended ceiling, and to the bot's daily credit limit.
  DIRECT_RESPONSE: [
    ...OWNER_BASE_CAPABILITIES,
    "wait_for",
    "quote_x402_resource",
    "call_x402_resource",
  ],
  CLARIFY: [...OWNER_BASE_CAPABILITIES],
  DELEGATE_TASK: [
    ...SOKO_BOT_SEO_WRITE_CAPABILITIES,
    ...OWNER_BASE_CAPABILITIES,
    ...BACKGROUND_RUN_CAPABILITIES,
    ...SCHEDULE_CAPABILITIES,
    ...SKILL_CAPABILITIES,
    ...CHAT_FILE_WRITE_CAPABILITIES,
    "update_memory",
    "find_coworkers",
    "create_task",
    "update_task",
    "archive_task",
    "assign_task",
    "reply_to_task",
    "update_assigned_task",
    "link_tasks",
    "set_task_parent",
    "stop_following_task",
  ],
  HIRE_AGENT: [
    ...OWNER_BASE_CAPABILITIES,
    ...BACKGROUND_RUN_CAPABILITIES,
    ...SCHEDULE_CAPABILITIES,
    ...SKILL_CAPABILITIES,
    ...CHAT_FILE_WRITE_CAPABILITIES,
    "update_memory",
    "get_agent_input_schema",
    "hire_agent",
    "list_x402_resources",
    "quote_x402_resource",
    "call_x402_resource",
    "provide_job_input",
  ],
  MANAGE_WORK: [
    ...SOKO_BOT_SEO_WRITE_CAPABILITIES,
    ...OWNER_BASE_CAPABILITIES,
    ...BACKGROUND_RUN_CAPABILITIES,
    ...SOCIAL_WRITE_CAPABILITIES,
    ...ADS_WRITE_CAPABILITIES,
    ...SCHEDULE_CAPABILITIES,
    ...SKILL_CAPABILITIES,
    ...CHAT_FILE_WRITE_CAPABILITIES,
    "update_memory",
    "update_task",
    "archive_task",
    "assign_task",
    "reply_to_task",
    "update_assigned_task",
    "link_tasks",
    "set_task_parent",
    "stop_following_task",
    "find_coworkers",
    "create_task",
  ],
  MIXED: [...OWNER_BASE_CAPABILITIES],
} as const satisfies Record<SokoBotRoute, readonly SokoBotCapability[]>;

export const SOKO_BOT_MEMORY_LIMITS = {
  maxBytes: 16_384,
  maxEntriesPerSection: 12,
  maxEntryLength: 500,
} as const;

/**
 * The reads every owner route has, and of its writes only those listed. For
 * turns Core starts itself, whose job needs far fewer writes than the route.
 */
export function limitSokoBotWrites(
  capabilities: readonly SokoBotCapability[],
  writes: readonly SokoBotCapability[],
): SokoBotCapability[] {
  const reads: readonly SokoBotCapability[] = OWNER_BASE_CAPABILITIES;
  return capabilities.filter(
    (capability) => reads.includes(capability) || writes.includes(capability),
  );
}

export function capabilitiesForClassification(
  classification: TurnClassification,
): readonly SokoBotCapability[] {
  const route = SOKO_BOT_ROUTE_CAPABILITIES[classification.route];
  if (
    classification.route !== "MANAGE_WORK" ||
    classification.writeScope === "WORK"
  )
    return route;
  if (!classification.writeScope) return OWNER_BASE_CAPABILITIES;
  const writes: Record<
    Exclude<NonNullable<TurnClassification["writeScope"]>, "WORK">,
    readonly SokoBotCapability[]
  > = {
    MEMORY: ["update_memory", ...SKILL_CAPABILITIES],
    SCHEDULE: SCHEDULE_CAPABILITIES,
    CHAT: [
      "post_chat",
      "open_direct_chat",
      "ask_coworker",
      "send_message",
      "wait_for",
    ],
    // A table the owner asks for is a Files table, not a markdown file.
    FILE: [
      "upload_file",
      "move_file",
      "delete_file",
      "save_email_attachment",
      "generate_image",
      "generate_video",
      "generate_edited_video",
      "generate_talking_video",
      "generate_voiceover",
      "wait_for",
      "create_table",
      "write_table_rows",
      "update_table_columns",
      ...CONTACT_WRITE_CAPABILITIES,
    ],
    INTEGRATION: [
      "run_integration_tool",
      "run_mcp_tool",
      "update_emails",
      "draft_email",
      "send_email_draft",
    ],
    // A post's media must be in Files first; images sent in chat get there
    // through upload_file.
    SOCIAL: [...SOCIAL_WRITE_CAPABILITIES, "upload_file"],
    // One turn can make the images, save them to Files and build the campaign.
    ADS: [...ADS_WRITE_CAPABILITIES, "generate_image", "upload_file"],
  };
  return [...OWNER_BASE_CAPABILITIES, ...writes[classification.writeScope]];
}

export interface TurnClassification {
  writeScope?:
    | "WORK"
    | "MEMORY"
    | "SCHEDULE"
    | "CHAT"
    | "FILE"
    | "INTEGRATION"
    | "SOCIAL"
    | "ADS";
  candidateTaskIds?: string[];
  selectedIntentId?: string;
  continuation?: "NEW" | "CONTINUE" | "CANCEL" | "AMBIGUOUS";
  schemaVersion: 1;
  route: SokoBotRoute;
  confidence: number;
  rationaleSummary: string;
  requestedOutcome: string;
  candidateProjectIds: string[];
  candidateCoworkerIds: string[];
  candidateAgentIds: string[];
  requiresClarification: boolean;
  requiresApproval: boolean;
  proposedTaskBrief?: string;
  /** The write route Jev leaned toward but was not sure of; reads only. */
  unsureRoute?: SokoBotRoute;
  /** Jev's soft reads of a typed message: hints for context, never gates. */
  signals?: SokoBotTurnSignals;
  /** How much work Jev reads in a typed message; picks the turn's model. */
  complexity?: SokoBotTurnComplexity;
  /** Route decision receipt persisted when `version.decisionReceipts` is on. */
  decisionReceipt?: DecisionReceipt;
}

export const SOKO_BOT_TURN_COMPLEXITIES = [
  "SIMPLE",
  "NORMAL",
  "COMPLEX",
] as const;

/** Jev's label and the probability it gave each option. */
export interface SokoBotTurnComplexity {
  label: (typeof SOKO_BOT_TURN_COMPLEXITIES)[number];
  probabilities: Partial<
    Record<(typeof SOKO_BOT_TURN_COMPLEXITIES)[number], number>
  >;
}

/** Probabilities, 0–1, that a typed message does each of these. */
export interface SokoBotTurnSignals {
  refersToEarlier: number;
  statesPreference: number;
  aboutMail: number;
  aboutTasks: number;
}

export function isSokoBotCapability(value: string): value is SokoBotCapability {
  return SOKO_BOT_CAPABILITIES.some((capability) => capability === value);
}
