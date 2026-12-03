import {
  SOKO_BOT_INTEGRATION_PROVIDERS,
  SOKO_BOT_SLACK_CAPTURE_TOOLS,
  SOKO_BOT_X_CAPTURE_TOOLS,
} from "./integrations.js";

/** A product area that reads a connection. */
export type ConnectionFeature =
  | "soko-bot"
  | "calendar"
  | "contacts"
  | "fundraising"
  | "social"
  | "content-studio"
  | "seo"
  | "ads";

export interface ConnectionUse {
  feature: ConnectionFeature;
  /** Web path where the person manages that use. */
  href: string;
}

const BOT: ConnectionUse = { feature: "soko-bot", href: "/personal-assistant" };
const CALENDAR: ConnectionUse = { feature: "calendar", href: "/calendar" };
const CONTACTS: ConnectionUse = { feature: "contacts", href: "/contacts" };
const SOCIAL: ConnectionUse = { feature: "social", href: "/social" };

/**
 * Which features read each connection today, by provider (the Composio
 * toolkit slug, or the Core provider id for social, SEO and ads). Adding a
 * feature that reads a connection means adding a line here.
 */
export const CONNECTION_USAGE: Readonly<
  Record<string, readonly ConnectionUse[]>
> = {
  // listEvents, calendar meetings layer, meeting capture into Contacts.
  googlecalendar: [BOT, CALENDAR, CONTACTS],
  // inbox + draft_email, mail capture and follow-up dates, outreach drafts.
  gmail: [
    BOT,
    CONTACTS,
    { feature: "fundraising", href: "/company/fundraising" },
  ],
  outlook: [
    BOT,
    CALENDAR,
    CONTACTS,
    { feature: "fundraising", href: "/company/fundraising" },
  ],
  // Contact capture reads DMs and small channels.
  [SOKO_BOT_SLACK_CAPTURE_TOOLS.provider]: [BOT, CONTACTS],
  // X posts through Social and also feeds Contacts capture.
  [SOKO_BOT_X_CAPTURE_TOOLS.provider]: [BOT, SOCIAL, CONTACTS],
  x: [SOCIAL],
  facebook: [SOCIAL],
  youtube: [SOCIAL],
  linkedin: [SOCIAL, { feature: "content-studio", href: "/studio" }],
  instagram: [SOCIAL],
  tiktok: [SOCIAL],
  search_console: [{ feature: "seo", href: "/seo" }],
  ga4: [{ feature: "seo", href: "/seo" }],
  google_ads: [{ feature: "ads", href: "/ads" }],
  meta_ads: [{ feature: "ads", href: "/ads" }],
};

/** Any other toolkit is reachable by the bot's integration tool only. */
export function connectionUsage(provider: string): readonly ConnectionUse[] {
  return CONNECTION_USAGE[provider] ?? [BOT];
}

/** Providers with a dedicated reader in code: each needs a usage entry. */
export function connectionProvidersWithReaders(): string[] {
  return [
    ...SOKO_BOT_INTEGRATION_PROVIDERS.map((provider) => provider.id),
    SOKO_BOT_SLACK_CAPTURE_TOOLS.provider,
    SOKO_BOT_X_CAPTURE_TOOLS.provider,
  ];
}
