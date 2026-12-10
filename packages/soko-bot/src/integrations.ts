/**
 * External accounts a Soko Bot can connect through Composio. Tool slugs are
 * Composio's; if a slug changes upstream this is the only place to fix it.
 */
export type SokoBotIntegrationKind = "email" | "calendar";

export interface SokoBotIntegrationProvider {
  /** Stable id stored on the integration row; equals the Composio toolkit slug. */
  id: string;
  name: string;
  /** What the bot ingests from it. */
  kinds: readonly SokoBotIntegrationKind[];
  logoUrl: string;
  /** Composio tool slugs per operation. */
  tools: {
    listMessages?: string;
    getMessage?: string;
    listEvents?: string;
    /** Writes to the person's own calendar from the workspace Calendar. */
    createEvent?: string;
    updateEvent?: string;
    deleteEvent?: string;
    /** Adds and removes labels on many messages: read, unread, archive. */
    modifyMessages?: string;
    createDraft?: string;
    sendDraft?: string;
    /** Reads one draft: its message id, to match a draft found by search. */
    getDraft?: string;
    /** Downloads one attachment of a message. */
    getAttachment?: string;
  };
}

export const SOKO_BOT_INTEGRATION_PROVIDERS: readonly SokoBotIntegrationProvider[] =
  [
    {
      id: "gmail",
      logoUrl: "https://logos.composio.dev/api/gmail",
      name: "Gmail",
      kinds: ["email"],
      tools: {
        listMessages: "GMAIL_FETCH_EMAILS",
        getMessage: "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID",
        modifyMessages: "GMAIL_BATCH_MODIFY_MESSAGES",
        createDraft: "GMAIL_CREATE_EMAIL_DRAFT",
        sendDraft: "GMAIL_SEND_DRAFT",
        getDraft: "GMAIL_GET_DRAFT",
        getAttachment: "GMAIL_GET_ATTACHMENT",
      },
    },
    {
      id: "googlecalendar",
      logoUrl: "https://logos.composio.dev/api/googlecalendar",
      name: "Google Calendar",
      kinds: ["calendar"],
      tools: {
        listEvents: "GOOGLECALENDAR_EVENTS_LIST",
        createEvent: "GOOGLECALENDAR_CREATE_EVENT",
        updateEvent: "GOOGLECALENDAR_PATCH_EVENT",
        deleteEvent: "GOOGLECALENDAR_DELETE_EVENT",
      },
    },
    {
      id: "outlook",
      logoUrl: "https://logos.composio.dev/api/outlook",
      name: "Outlook",
      kinds: ["email", "calendar"],
      tools: {
        listMessages: "OUTLOOK_OUTLOOK_LIST_MESSAGES",
        getMessage: "OUTLOOK_OUTLOOK_GET_MESSAGE",
        listEvents: "OUTLOOK_OUTLOOK_CALENDAR_LIST_EVENTS",
        createEvent: "OUTLOOK_CALENDAR_CREATE_EVENT",
        updateEvent: "OUTLOOK_UPDATE_CALENDAR_EVENT",
        deleteEvent: "OUTLOOK_DELETE_CALENDAR_EVENT",
      },
    },
  ];

/**
 * Slack is a generic toolkit (the bot runs its tools through
 * `run_integration_tool`), but Core also reads it to capture contacts: whom
 * the owner talks with in direct messages and small channels. These are the
 * Composio slugs that capture calls; Core feature-detects them and skips
 * Slack when they are missing. The same walk keeps the owner's new Slack
 * messages for the inbox, and `setReadCursor` marks conversations read.
 */
export const SOKO_BOT_SLACK_CAPTURE_TOOLS = {
  provider: "slack",
  authTest: "SLACK_TEST_AUTH",
  listConversations: "SLACK_LIST_CONVERSATIONS",
  conversationMembers: "SLACK_RETRIEVE_CONVERSATION_MEMBERS_LIST",
  conversationHistory: "SLACK_FETCH_CONVERSATION_HISTORY",
  userInfo: "SLACK_RETRIEVE_DETAILED_USER_INFORMATION",
  /** Slack's conversations.mark: everything up to `ts` is read. */
  setReadCursor: "SLACK_SET_READ_CURSOR_IN_A_CONVERSATION",
} as const;

/**
 * X the same way: whom the owner writes with in direct messages, who follows
 * them and whom they follow.
 */
export const SOKO_BOT_X_CAPTURE_TOOLS = {
  provider: "twitter",
  me: "TWITTER_USER_LOOKUP_ME",
  dmEvents: "TWITTER_GET_RECENT_DM_EVENTS",
  followers: "TWITTER_FOLLOWERS_BY_USER_ID",
  following: "TWITTER_FOLLOWING_BY_USER_ID",
} as const;

/** Toolkits whose mail is ingested and read through the dedicated inbox tools only. */
export function isSokoBotEmailProvider(id: string): boolean {
  return getSokoBotIntegrationProvider(id)?.kinds.includes("email") ?? false;
}

/**
 * Popular Composio toolkits, shown as browsable tiles even before the live
 * catalog is reachable. Slugs are Composio toolkit slugs.
 */
export const SOKO_BOT_POPULAR_TOOLKITS: readonly {
  id: string;
  name: string;
}[] = [
  { id: "slack", name: "Slack" },
  { id: "notion", name: "Notion" },
  { id: "linear", name: "Linear" },
  { id: "github", name: "GitHub" },
  { id: "googledrive", name: "Google Drive" },
  { id: "googlesheets", name: "Google Sheets" },
  { id: "googledocs", name: "Google Docs" },
  { id: "hubspot", name: "HubSpot" },
  { id: "salesforce", name: "Salesforce" },
  { id: "jira", name: "Jira" },
  { id: "asana", name: "Asana" },
  { id: "trello", name: "Trello" },
  { id: "clickup", name: "ClickUp" },
  { id: "todoist", name: "Todoist" },
  { id: "dropbox", name: "Dropbox" },
  { id: "onedrive", name: "OneDrive" },
  { id: "microsoft_teams", name: "Microsoft Teams" },
  { id: "discord", name: "Discord" },
  { id: "zoom", name: "Zoom" },
  { id: "calendly", name: "Calendly" },
  { id: "stripe", name: "Stripe" },
  { id: "shopify", name: "Shopify" },
  { id: "airtable", name: "Airtable" },
  { id: "figma", name: "Figma" },
];

export function getSokoBotIntegrationProvider(
  id: string,
): SokoBotIntegrationProvider | null {
  return (
    SOKO_BOT_INTEGRATION_PROVIDERS.find((provider) => provider.id === id) ??
    null
  );
}

/** Normalised shapes the bot and the ingest packet work with. */
export interface SokoBotInboxMessage {
  provider: string;
  id: string;
  threadId: string | null;
  from: string;
  to: string[];
  subject: string;
  /** Short plain-text preview. */
  snippet: string;
  receivedAt: string;
  unread: boolean;
  labels: string[];
  /** When the owner answered in this thread after it arrived, from their sent mail. */
  repliedAt?: string;
}

export interface SokoBotInboxAttachment {
  /** The provider's attachment id; pass it to save_email_attachment. */
  id: string;
  filename: string;
  mimeType: string;
  /** Bytes, when the provider says. */
  size: number | null;
}

export interface SokoBotInboxMessageDetail extends SokoBotInboxMessage {
  body: string;
  attachments: SokoBotInboxAttachment[];
}

export interface SokoBotCalendarEvent {
  provider: string;
  id: string;
  title: string;
  startsAt: string;
  endsAt: string | null;
  allDay: boolean;
  location: string | null;
  attendees: string[];
  /** The provider omitted invitees or the list was shortened for this response. */
  attendeesIncomplete?: boolean;
  organizer: string | null;
  /** Authorized chat tool evidence. The link identifies a saved mailbox. A name requires agreement with the invite. */
  contactReferences?: { email: string; link: string; name?: string }[];
  description: string | null;
  link: string | null;
  /** The Meet or Teams link to join from, when the event has one. */
  joinUrl?: string | null;
  /** Google's non-meeting kinds and Outlook's out-of-office; a plain meeting has none. */
  eventType?: "workingLocation" | "outOfOffice" | "focusTime" | "birthday";
  /** The working location's label when `eventType` is `workingLocation`: home, office, or a custom name. */
  workingLocation?: string | null;
  /** Event visibility or sensitivity from the calendar provider (e.g. "private", "confidential"). */
  visibility?: string | null;
  /** Event status from the calendar provider (e.g. "cancelled", "confirmed"). */
  status?: string | null;
  /** True when the calendar owner declined this event or the provider marked it cancelled. */
  declined?: boolean;
}
