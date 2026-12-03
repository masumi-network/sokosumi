import en from "../../messages/en.json";

const APP_FEATURE_EXCLUSIONS = new Set(["SokoBot", "Admin"]);

function appMessagePathsExcluding(exclusions: ReadonlySet<string>): string[] {
  const app = (en as { App?: Record<string, unknown> }).App ?? {};
  return Object.keys(app)
    .filter((key) => !exclusions.has(key))
    .map((key) => `App.${key}`);
}

/** Root client provider — global chrome + 404. */
export const GLOBAL_MESSAGE_PATHS = [
  "Components",
  "Library",
  "NotFound",
  // The cookie banner renders on every route, including auth and error pages,
  // so its copy has to ship with the global bundle or it renders raw keys.
  "CookieConsent",
] as const;

/** Auth + invitation/join flows + workspace gate shell. */
export const AUTH_MESSAGE_PATHS = [
  "Auth",
  "Library",
  "Components",
  "Join",
  "AcceptInvitation",
  "WorkspaceGate",
  "App.Account",
  // Create-organization wizard brand step on /setup.
  "App.DesignMd",
  // `(flows)/error.tsx` and the Core-unavailable notice on /setup both render
  // these; without them the card shows `App.Error.title` and friends.
  "App.Error",
] as const;

/** `/setup/assistant`: setup's bag plus the Soko Bot create form it reuses. */
export const SETUP_ASSISTANT_MESSAGE_PATHS = [
  ...AUTH_MESSAGE_PATHS,
  "App.SokoBot.Create",
  "App.SokoBot.Chat",
  "App.SokoBot.Avatar",
  // The picture step's look designer; without it every control is a raw key.
  "App.SokoBot.AvatarStudio",
  // The optional mail and calendar connect step reuses the chat card's copy.
  "App.Chat.SokoBot",
] as const;

/**
 * App shell chrome for nested Soko Bot/Admin providers.
 * Widened beyond the minimal sketch where sidebar/header overlays need keys.
 */
export const APP_SHELL_MESSAGE_PATHS = [
  "Components",
  "Library",
  // Account Legal drill reopens the banner; nested app/Soko Bot/Admin
  // boundaries replace the global bag, so CookieConsent must travel with them.
  "CookieConsent",
  // Header switcher create dialog reuses WorkspaceGate.Identity cards.
  "WorkspaceGate",
  "App.Sidebar",
  "App.Header",
  "App.PageSearch",
  "App.Error",
  "App.EmailVerificationNotice",
  "App.LowCreditsNotice",
  "App.NoticeDialog",
  "App.HistorySearchDialog",
  "App.TransactionHistory",
  // SOK-1202 project scope switcher lives in the sidebar and header.
  "App.ProjectScope",
  "App.Projects.column.activity",
  "App.Metadata",
  "App.enabled",
  "App.disabled",
  "App.delete",
  "App.cancel",
  "App.save",
  "App.DesignMd",
  "App.Subscriptions",
  "App.Account",
  "App.Billing",
  "App.Channels.Presence",
  "App.Coworkers",
  "App.Developer",
  "App.MCP",
  // Admin and Soko Bot routes render `TaskDetailView`, whose client pieces
  // read these task namespaces.
  "App.Tasks.Detail",
  "App.Tasks.Due",
  "App.Tasks.Filters.statusOptions",
  "App.Tasks.Priority.levels",
  "App.Tasks.RunAt.badge",
  "App.Tasks.StatusAge",
  "App.Tasks.Tags",
  // Chat result cards name a Soko Bot follow-up's recurrence with the Task
  // schedule labels, and Soko Bot routes render those cards too.
  "App.Tasks.Schedule.option",
] as const;

/** Default authenticated app bag — all App.* except SokoBot/Admin. */
export const APP_MESSAGE_PATHS = [
  "App.SokoBot.Chat.decision",
  "App.SokoBot.Chat.tools",
  "Components",
  "Library",
  "CookieConsent",
  "WorkspaceGate",
  "notifications",
  ...appMessagePathsExcluding(APP_FEATURE_EXCLUSIONS),
] as const;

export const SOKO_BOT_MESSAGE_PATHS = [
  ...APP_SHELL_MESSAGE_PATHS,
  "App.SokoBot",
  // The Settings / Agents tabs above the console.
  "App.Agents.Tabs",
  // An archived shared bot's page (`/soko-bots/[id]`) offers Restore.
  "App.SokoBots.Shared.Archived",
  // The console's Archive shares its dialog with the Soko Bots list.
  "App.SokoBots.Archive",
  "App.Projects.SocialPosts.preview",
  // The console's New schedule form reuses the Task schedule "When" picker.
  "App.Tasks.Schedules.Dialog.When",
] as const;

export const ADMIN_MESSAGE_PATHS = [
  ...APP_SHELL_MESSAGE_PATHS,
  "App.Admin",
  // A turn's "How I got this" dialog is the chat's.
  "App.Chat.SokoBot.Conversation",
] as const;

export const SHARE_MESSAGE_PATHS = [
  "Share",
  "Components",
  "Library",
  "Auth",
  // A shared Task's Files section offers Download all; its toasts are in Components.FilesArchive.
  "App.Tasks.Detail.downloadAll",
] as const;

export const PUBLIC_NEWSLETTER_MESSAGE_PATHS = [
  ...GLOBAL_MESSAGE_PATHS,
  "PublicNewsletter",
] as const;
