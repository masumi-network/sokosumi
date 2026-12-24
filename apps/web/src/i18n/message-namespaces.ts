/** Root client provider — global chrome + 404. */
export const GLOBAL_MESSAGE_PATHS = [
  "Components",
  "Library",
  "NotFound",
  // The cookie banner renders on every route, including auth and error pages,
  // so its copy has to ship with the global bundle or it renders raw keys.
  "CookieConsent",
] as const;

/** Public auth pages inherit Library and Components from the root provider. */
export const AUTH_PAGE_MESSAGE_PATHS = [
  "Auth",
  "App.Account.OAuthCallback",
  "App.Account.OAuthConsent",
  "App.Error",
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
 * What the `(app)` frame's client components read: sidebar, header, dialogs
 * and the global new-task and new-project flows. Every `(app)` page ships it,
 * so a feature's own copy belongs in `ROUTE_MESSAGE_PATHS`, not here.
 */
export const APP_SHELL_MESSAGE_PATHS = [
  "App.Activity",
  "App.Agents",
  "App.Billing",
  "App.Channels.Actions",
  "App.Channels.Browse",
  "App.Channels.CreateWizard",
  "App.Channels.Dialog",
  "App.Channels.Draft",
  "App.Channels.Empty",
  "App.Channels.External",
  "App.Channels.GroupName",
  "App.Channels.MentionAll",
  "App.Channels.Metadata",
  "App.Channels.MobileNav",
  "App.Channels.NoOrganization",
  "App.Channels.Presence",
  "App.Channels.RoomMentions",
  "App.Channels.RoomRoster",
  "App.Channels.RoomUnread",
  "App.Channels.SectionLimit",
  "App.Channels.SelfDirect",
  "App.Channels.Signals.catchUp",
  "App.Channels.Signals.needsYouCount",
  "App.Channels.Signals.needsYouSection",
  "App.Channels.ThreadRows",
  "App.Channels.UnreadNav",
  "App.Channels.Visibility",
  "App.Channels.archivedChannels",
  "App.Channels.coworkerBadge",
  "App.Channels.createChannel",
  "App.Channels.directMessages",
  "App.Channels.editChannel",
  "App.Channels.inWorkspace",
  "App.Channels.loading",
  "App.Channels.personalAssistantBadge",
  "App.Channels.pinned",
  "App.Channels.reorderPinned",
  "App.Channels.reorderPinnedDone",
  "App.Channels.title",
  "App.Contacts.grid",
  "App.Contacts.panel.automatic",
  "App.Contacts.replyStates",
  "App.Contacts.stages",
  "App.DesignMd",
  "App.Developer",
  "App.Drive.breadcrumbNavLabel",
  "App.Drive.folder",
  "App.Drive.fromDrive",
  "App.Drive.fromTable",
  "App.Drive.loadFilesError",
  "App.Drive.myDrive",
  "App.Drive.noMatchTitle",
  "App.Drive.organizationDriveFallback",
  "App.Drive.pickerEmptyMessage",
  "App.Drive.searchPlaceholder",
  "App.Drive.selectDescription",
  "App.Drive.selectTitle",
  "App.Drive.uploadFile",
  "App.EmailVerificationNotice",
  "App.Error",
  "App.Header",
  "App.HistorySearchDialog",
  "App.LowCreditsNotice",
  "App.Metadata",
  "App.Network.LinkPrompt",
  "App.Network.MainnetOnly",
  "App.Network.Notice",
  "App.Network.Strip",
  "App.NoticeDialog",
  "App.PageSearch",
  "App.ProjectScope",
  "App.Projects.Briefing",
  "App.Projects.Detail.errors",
  "App.Projects.NewProject",
  "App.Projects.Wizard",
  "App.Projects.column",
  "App.Sidebar",
  "App.Tables.attach",
  "App.Tasks.Actions",
  "App.Tasks.AgentBrief",
  "App.Tasks.Away",
  "App.Tasks.Composer",
  "App.Tasks.Detail.personalWorkspace",
  "App.Tasks.Due",
  "App.Tasks.Errors",
  "App.Tasks.Filters",
  "App.Tasks.NewTask",
  "App.Tasks.Priority",
  "App.Tasks.RunAt",
  "App.Tasks.SimilarTasks",
  "App.Tasks.Tags",
  "WorkspaceGate.Identity",
  // Notification rows read Core-stored keys under `notifications.*`.
  "notifications",
] as const;

/** Chat result cards, rendered by chat rooms, Soko Bot consoles and admin. */
const CHAT_RESULT_MESSAGE_PATHS = [
  "App.Projects.SocialPosts.preview",
  "App.Projects.SocialPosts.quote",
  "App.Projects.SocialPosts.thread",
  "App.SokoBot.Chat.decision",
  "App.SokoBot.Chat.tools",
  "App.Tasks.Detail.noAssignee",
  "App.Tasks.Detail.privateBadge",
  "App.Tasks.StatusAge",
  "App.Tasks.Subtasks",
  "App.Tasks.inResult",
  "App.Tasks.noTitle",
  "App.Tasks.unansweredMention",
] as const;

/**
 * Each `(app)` segment's own client copy, added on top of
 * `APP_SHELL_MESSAGE_PATHS` by the segment's layout.
 * `src/i18n/__tests__/client-message-coverage.test.ts` fails when a client
 * component under a segment reads a path its bags do not ship.
 */
export const ROUTE_MESSAGE_PATHS = {
  account: ["App.Account", "App.AdDataConsent", "App.TeamStandup"],
  admin: [
    ...CHAT_RESULT_MESSAGE_PATHS,
    "App.Admin",
    "App.Channels",
    "App.Chat",
    "App.Coworkers",
    "App.SokoBot.Avatar",
    "App.SokoBot.AvatarStudio",
    "App.Tables",
    "App.Tasks.Detail",
    "App.Tasks.Schedules.Dialog",
    "App.Tasks.personalAssistant",
  ],
  ads: ["App.Ads"],
  agents: ["App.Chat", "App.Network.NotFound", "App.SokoBots"],
  billing: ["App.Credits", "App.Organizations", "App.Subscriptions"],
  calendar: [
    "App.Calendar",
    "App.Company",
    "App.Projects.ProjectSocialAccounts",
    "App.Projects.SocialPosts",
    "App.Tasks.Schedules.Dialog",
  ],
  chat: [
    ...CHAT_RESULT_MESSAGE_PATHS,
    "App.Channels",
    "App.Chat.Chat",
    "App.Chat.Landing",
    "App.Chat.SokoBot",
    "App.Tables",
  ],
  company: [
    "App.Calendar",
    "App.Company",
    "App.Drive.DataRoom",
    "App.Drive.Files.retry",
    "App.Fundraising",
    "App.Organizations",
    "App.Projects.SocialPosts.status",
    "App.Projects.SocialPosts.toasts",
  ],
  competitors: ["App.Competitors"],
  connections: ["App.Connections", "App.MCP"],
  contacts: [
    "App.Contacts",
    "App.Fundraising",
    "App.Tasks.Detail.workspaceSwitchPrompt",
  ],
  developer: [
    "App.Account.ApiKeys",
    "App.Account.OAuthClients",
    "App.Channels.AddLink",
    "App.Channels.Toolbar",
    "App.Coworkers",
    "App.Tasks.Detail",
    "App.Tasks.Schedules.Dialog",
    "App.Tasks.StatusAge",
    "App.Tasks.Subtasks",
    "App.Tasks.personalAssistant",
  ],
  documents: ["App.Documents", "App.Drive.Share"],
  drive: ["App.Documents", "App.Drive", "App.Tables"],
  fundraising: ["App.Fundraising"],
  history: ["App.TransactionHistory"],
  mailboxes: [
    "App.Mailboxes.Addresses",
    "App.Mailboxes.Compose",
    "App.Mailboxes.Files",
    "App.Mailboxes.Forward",
    "App.Mailboxes.Reply",
    "App.Mailboxes.Teammate",
    "App.Mailboxes.sentByUs",
    "App.Mailboxes.Error",
    "App.Mailboxes.backToMailboxes",
    "App.Mailboxes.Formatted",
    "App.Mailboxes.access",
    "App.Mailboxes.Roster",
    "App.Mailboxes.Sharing",
  ],
  newsletter: [
    "App.Projects.Newsletter",
    "App.Projects.SocialPosts.composer.schedulePicker",
    "App.Tasks.Schedules.Dialog",
    "PublicNewsletter.Signup",
    "PublicNewsletter.subscribe",
  ],
  omi: ["App.Omi"],
  organization: ["App.AdDataConsent", "App.Organizations", "App.TeamStandup"],
  organizations: ["App.AdDataConsent", "App.Organizations", "App.TeamStandup"],
  "soko-bot": [
    ...CHAT_RESULT_MESSAGE_PATHS,
    "App.SokoBot",
    "App.SokoBots",
    "App.Tasks.Schedules.Dialog",
  ],
  projects: [
    "App.Projects.Detail",
    "App.Projects.createProjectFab",
    "App.Projects.list",
    "App.SokoBots",
  ],
  schedules: [
    "App.Seo.analysis.coverage",
    "App.Tasks.Detail.privateBadge",
    "App.Tasks.Schedule",
    "App.Tasks.Schedules",
  ],
  seo: [
    "App.Seo",
    "App.Tasks.Detail.workspaceSwitchPrompt",
    "App.Tasks.Schedules.Dialog",
    "App.Tasks.Schedules.state",
  ],
  social: [
    "App.Calendar",
    "App.Company",
    "App.Projects.PostingInstructions",
    "App.Projects.ProjectSocialAccounts",
    "App.Projects.SocialPosts",
    "App.Social",
    "App.Tasks.Schedules.Dialog",
  ],
  studio: [
    "App.Drive.uploadButton",
    "App.Projects.Detail.brand",
    "App.Projects.Detail.brandCard",
    "App.Studio",
  ],
  tables: ["App.Tables"],
  tasks: ["App.Channels.AddLink", "App.Channels.Toolbar", "App.Tasks"],
  "tiktok-studio": [
    "App.Projects.ProjectSocialAccounts",
    "App.Projects.SocialPosts",
    "App.Studio.creditsCount",
    "App.Studio.productPhotoDuplicate",
    "App.Tasks.Schedules.Dialog",
    "App.TikTokStudio",
  ],
  you: ["App.You"],
} as const satisfies Record<string, readonly string[]>;

export const SHARE_MESSAGE_PATHS = [
  "Share",
  "Components",
  "Library",
  "Auth",
  // A shared Task's Files section offers Download all; its toasts are in Components.FilesArchive.
  "App.Tasks.Detail.downloadAll",
  // A shared Job renders the Job page's header and legal footer.
  "App.Agents.Jobs.Footer",
  "App.Agents.Jobs.Header",
] as const;

export const PUBLIC_NEWSLETTER_MESSAGE_PATHS = [
  ...GLOBAL_MESSAGE_PATHS,
  "PublicNewsletter",
] as const;
