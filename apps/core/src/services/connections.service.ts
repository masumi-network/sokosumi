import { connectionUsage } from "@sokosumi/soko-bot";

import { getComposio } from "@/clients/composio.client";
import { PROJECT_AD_PROVIDERS } from "@/config/ads-providers";
import { getEnv } from "@/config/env";
import {
  PROJECT_SOCIAL_PROVIDERS,
  socialProviderForToolkit,
} from "@/config/social-providers";
import { ME_SOKO_BOT, memberSokoBot } from "@/helpers/soko-bot-resolver";
import prisma from "@/lib/db/prisma";
import { readGoogleAccountIdentity } from "@/lib/seo/google-account-identity";
import { SEO_CONNECTION_PROVIDERS } from "@/schemas/seo-connection.schema";
import { managesCompany } from "@/services/company.service";
import { composioEntityId } from "@/services/composio-integration-tools.service";
import { projectConnectorUserId } from "@/services/project-social-connections.service";
import { getSokoBotAvailability } from "@/services/soko-bot-availability.service";
import { listSokoBotIntegrationsForBot } from "@/services/soko-bot-integration-list.service";
import {
  type HiddenToolkit,
  listSokoBotIntegrationCatalog,
} from "@/services/soko-bot-integrations.service";

type Status = "connected" | "needs_reconnect" | "not_connected";

export interface BotRef {
  id: string;
  name: string | null;
  avatarImageUrl: string | null;
  avatarSeed: string | null;
}

export interface ConnectionAccount {
  id: string;
  label: string | null;
  avatarUrl: string | null;
  projects: string[];
  bots: BotRef[];
}

export interface ConnectionView {
  provider: string;
  name: string;
  description: string;
  logoUrl: string | null;
  category: string;
  categoryName: string;
  source: "composio" | "social" | "seo" | "ads";
  status: Status;
  via: string | null;
  owner: "you" | "team";
  ownerName: string | null;
  accountLabel: string | null;
  accounts: ConnectionAccount[];
  bots: BotRef[];
  connectionId: string | null;
  usedBy: { feature: string; href: string }[];
  scopes: string[];
  projects: string[];
  connectedAt: Date | null;
  needsReconnect: boolean;
  manageHref: string | null;
}

const GROUP_NAMES: Record<string, string> = {
  "calendar-mail": "Calendar & mail",
  social: "Social",
  "marketing-data": "Marketing & data",
  communication: "Communication",
  "crm-sales": "CRM & sales",
  developer: "Developer tools",
  "docs-storage": "Docs & storage",
  productivity: "Projects & productivity",
  finance: "Finance",
  "media-design": "Media & design",
  people: "People & learning",
  other: "More tools",
};

/** Composio has ~100 categories: these buckets keep the page to a dozen groups. */
const BUCKETS: [string, RegExp][] = [
  ["social", /social/],
  ["calendar-mail", /calendar|e-?mail|\bmail|scheduling|booking/],
  ["marketing-data", /marketing|analytics|advertis|\bads\b|seo|conversion/],
  ["communication", /communicat|chat|sms|phone|video conf|meeting|messag/],
  ["crm-sales", /crm|sales|customer|support/],
  ["developer", /developer|devops|database|server|monitor|url|hosting|code/],
  [
    "docs-storage",
    /document|note|spreadsheet|file|storage|bookmark|signature|knowledge|wiki/,
  ],
  ["finance", /payment|account|financ|fundrais|invoice|proposal|commerce/],
  [
    "productivity",
    /project|task|productiv|collaborat|time track|product manag|event/,
  ],
  ["media-design", /image|design|video|audio|media|creative/],
  ["people", /\bhr\b|recruit|talent|education|learning/],
];

const DESCRIPTIONS: Record<string, string> = {
  gmail: "Read mail, draft replies",
  googlecalendar: "Events for your calendar and Soko Bot",
  outlook: "Mail and calendar",
  slack: "Capture contacts from messages",
  twitter: "Read direct messages and followers",
  linkedin: "Post and read your page",
  x: "Post and read your account",
  instagram: "Schedule posts",
  tiktok: "Publish videos",
  facebook: "Schedule posts",
  youtube: "Publish videos",
  ga4: "Site traffic for SEO",
  search_console: "Search traffic and indexing for SEO",
  google_ads: "Run search ads",
  meta_ads: "Run Meta ads",
};

/** Where a Soko Bot service's Connect goes when the caller has no Soko Bot yet. */
const SOKO_BOT_SETUP = "/personal-assistant";

/** Soko Bot setup is open: the feature is on and no administrator paused it. */
async function sokoBotSetupOpen(): Promise<boolean> {
  return (
    getEnv().SOKO_BOT_ENABLED && !(await getSokoBotAvailability()).disabled
  );
}

const composioLogo = (slug: string) =>
  `https://logos.composio.dev/api/${encodeURIComponent(slug)}`;

/** The group a Composio category belongs to. */
function groupOf(categoryName: string | undefined): {
  category: string;
  categoryName: string;
} {
  const lower = (categoryName ?? "").toLowerCase();
  const slug =
    BUCKETS.find(([, pattern]) => pattern.test(lower))?.[0] ?? "other";
  return { category: slug, categoryName: GROUP_NAMES[slug] as string };
}

function view(
  base: Pick<ConnectionView, "provider" | "name" | "source"> &
    Partial<ConnectionView>,
): ConnectionView {
  const status = base.status ?? "not_connected";
  const accounts = base.accounts ?? [];
  const bots = new Map<string, BotRef>();
  for (const a of accounts) for (const b of a.bots) bots.set(b.id, b);
  return {
    description: DESCRIPTIONS[base.provider] ?? "Use it from Soko Bot",
    logoUrl: composioLogo(base.provider),
    category: "marketing-data",
    categoryName: GROUP_NAMES["marketing-data"] as string,
    status,
    via: null,
    owner: "you",
    ownerName: null,
    accountLabel: accounts[0]?.label ?? null,
    accounts,
    bots: [...bots.values()],
    connectionId: null,
    usedBy: [...connectionUsage(base.provider)],
    scopes: [],
    projects: [...new Set(accounts.flatMap((a) => a.projects))],
    connectedAt: null,
    needsReconnect: status === "needs_reconnect",
    manageHref: null,
    ...base,
  };
}

const LABEL_TTL_MS = 60 * 60 * 1000;
const labels = new Map<string, { at: number; value: string | null }>();

const IDENTITY_KEYS = [
  "email",
  "user_email",
  "email_address",
  "username",
  "user_name",
  "screen_name",
  "handle",
  "login",
  "preferred_username",
  "display_name",
  "full_name",
  "team_name",
  "workspace",
  "name",
];
const SECRET_KEY = /token|secret|password|key|credential|authorization|code/i;
/** Parts of the response that name the toolkit or the auth setup, not the person. */
const NOT_THE_ACCOUNT = new Set([
  "toolkit",
  "auth_config",
  "authConfig",
  "deprecated",
]);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The most telling identity string in a Composio connected account: an e-mail
 * first, then a handle or profile name, searched through the response and
 * never through anything that looks like a secret.
 */
function identityIn(value: unknown): string | null {
  const strings: { key: string; value: string }[] = [];
  const walk = (node: unknown, key: string, depth: number) => {
    if (depth > 4 || node === null || node === undefined) return;
    if (typeof node === "string") {
      if (!SECRET_KEY.test(key) && node.length > 0 && node.length < 120)
        strings.push({ key: key.toLowerCase(), value: node });
      return;
    }
    if (typeof node !== "object") return;
    for (const [k, v] of Object.entries(node as Record<string, unknown>))
      if (!NOT_THE_ACCOUNT.has(k)) walk(v, k, depth + 1);
  };
  walk(value, "", 0);
  const email = strings.find((s) => EMAIL.test(s.value));
  if (email) return email.value;
  for (const key of IDENTITY_KEYS) {
    const hit = strings.find((s) => s.key === key && !/^https?:/.test(s.value));
    if (hit) return hit.value;
  }
  return null;
}

/**
 * The outside account behind a Composio connection, once an hour per account:
 * the Google e-mail for Google toolkits, otherwise (or when Google shares
 * none) whatever identity the connected account carries. Null when the
 * provider shares none.
 */
async function composioAccountLabel(
  provider: string,
  composioAccountId: string,
  sokoBotId: string,
): Promise<string | null> {
  const hit = labels.get(composioAccountId);
  if (hit && Date.now() - hit.at < LABEL_TTL_MS) return hit.value;
  let value: string | null = null;
  if (provider === "gmail" || provider === "googlecalendar") {
    value =
      (
        await readGoogleAccountIdentity({
          connectedAccountId: composioAccountId,
          executorUserId: composioEntityId(sokoBotId),
        })
      )?.email ?? null;
  }
  if (!value) {
    try {
      const composio = await getComposio();
      value = identityIn(
        await composio?.connectedAccounts.get(composioAccountId),
      );
    } catch {
      value = null;
    }
  }
  labels.set(composioAccountId, { at: Date.now(), value });
  return value;
}

/** The user id inside a Composio connector id (`sokosumi:user:<id>`). */
const ownerOf = (connectorUserId: string) =>
  connectorUserId.replace(/^sokosumi:user:/, "");

function grouped<T>(rows: T[], key: (row: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const r of rows) groups.set(key(r), [...(groups.get(key(r)) ?? []), r]);
  return [...groups.values()];
}

/**
 * One list of everything the caller can connect: the Soko Bot's Composio
 * toolkits (the whole catalog Sokosumi offers), social, SEO and ad accounts,
 * each with its accounts, their projects and the Soko Bots that can use them.
 * An owner or admin also gets the teammates' social, SEO and ad connections,
 * marked `owner: "team"`.
 */
export async function listConnections(
  userId: string,
  workspaceId: string,
): Promise<{
  configured: boolean;
  connections: ConnectionView[];
  hiddenToolkits: HiddenToolkit[];
}> {
  const manage = await managesCompany(workspaceId, userId);
  const me = projectConnectorUserId(userId);
  const projectSel = { select: { id: true, name: true } };
  const socialSel = {
    id: true,
    provider: true,
    status: true,
    connectedAt: true,
    connectorUserId: true,
    externalAccountId: true,
    externalHandle: true,
    displayName: true,
    avatarUrl: true,
    project: projectSel,
  } as const;
  const adSel = {
    id: true,
    provider: true,
    status: true,
    createdAt: true,
    connectorUserId: true,
    project: projectSel,
    accounts: {
      select: {
        id: true,
        name: true,
        externalAccountId: true,
        project: projectSel,
      },
    },
  } as const;
  const inWorkspace = { project: { workspaceId } };
  const live = { status: { not: "disconnected" } };
  const [bot, catalog, botRows, seo, social, ads] = await Promise.all([
    // Without a Soko Bot of one's own the rest still lists; its services
    // send Connect to setting one up, or stay out while setup is closed.
    memberSokoBot(userId, workspaceId, ME_SOKO_BOT).then(async (own) => ({
      setupHref: own ? null : SOKO_BOT_SETUP,
      offered: own !== null || (await sokoBotSetupOpen()),
      ...(await listSokoBotIntegrationsForBot(own?.id ?? null)),
    })),
    listSokoBotIntegrationCatalog(),
    prisma.sokoBot.findMany({
      where: { workspaceId, archivedAt: null, deletedAt: null },
      select: {
        id: true,
        name: true,
        avatarImageUrl: true,
        avatarSeed: true,
        userId: true,
        projectId: true,
      },
    }),
    prisma.seoConnection.findMany({
      where: manage
        ? { workspaceId, OR: [{ userId }, { status: "ACTIVE" }] }
        : { workspaceId, userId },
    }),
    prisma.projectSocialConnection.findMany({
      where: {
        ...inWorkspace,
        ...live,
        ...(manage ? {} : { connectorUserId: me }),
      },
      select: socialSel,
    }),
    prisma.projectAdConnection.findMany({
      where: {
        ...inWorkspace,
        ...live,
        ...(manage ? {} : { connectorUserId: me }),
      },
      select: adSel,
    }),
  ]);

  const ref = (b: (typeof botRows)[number]): BotRef => ({
    id: b.id,
    name: b.name,
    avatarImageUrl: b.avatarImageUrl,
    avatarSeed: b.avatarSeed,
  });
  /** The owner's personal bot, the project's bots and the workspace's bots. */
  const botsFor = (ownerId: string | null, projectIds: string[]): BotRef[] =>
    botRows
      .filter(
        (b) =>
          (ownerId !== null && b.userId === ownerId) ||
          (b.projectId !== null && projectIds.includes(b.projectId)) ||
          (b.userId === null && b.projectId === null),
      )
      .map(ref);

  // Names for teammates' rows.
  const strangers = [
    ...new Set([
      ...social
        .filter((s) => s.connectorUserId !== me)
        .map((s) => ownerOf(s.connectorUserId)),
      ...ads
        .filter((a) => a.connectorUserId !== me)
        .map((a) => ownerOf(a.connectorUserId)),
      ...seo.filter((s) => s.userId !== userId).map((s) => s.userId),
    ]),
  ];
  const people = strangers.length
    ? await prisma.user.findMany({
        where: { id: { in: strangers } },
        select: { id: true, name: true },
      })
    : [];
  const who = (id: string | null) =>
    people.find((p) => p.id === id)?.name ?? null;

  const rows: ConnectionView[] = await Promise.all(
    (bot.offered ? bot.integrations : []).map(async (i) => {
      const status: Status =
        i.status === "ACTIVE"
          ? "connected"
          : i.status === "FAILED" || i.status === "REVOKED"
            ? "needs_reconnect"
            : "not_connected";
      // A social toolkit the bot holds on its own is not the Social tab's
      // account, so it is named for what it is.
      const socialToolkit = socialProviderForToolkit(i.provider);
      const group = socialToolkit
        ? groupOf("social")
        : /^(gmail|googlecalendar|outlook)$/.test(i.provider)
          ? groupOf("calendar")
          : groupOf(
              catalog.entries.find((e) => e.provider === i.provider)
                ?.categories?.[0],
            );
      const own = botRows.find((b) => b.id === i.sokoBotId);
      const connected = status !== "not_connected";
      const label =
        connected && i.composioAccountId && i.sokoBotId
          ? await composioAccountLabel(
              i.provider,
              i.composioAccountId,
              i.sokoBotId,
            )
          : null;
      return view({
        provider: i.provider,
        name: socialToolkit ? socialToolkit.name : i.name,
        via: socialToolkit ? "soko-bot" : null,
        logoUrl: i.logoUrl,
        ...group,
        source: "composio",
        status,
        manageHref: bot.setupHref,
        connectionId: i.id ?? null,
        accounts: connected
          ? [
              {
                id: i.id ?? i.provider,
                label,
                avatarUrl: null,
                projects: [],
                bots: own ? [ref(own)] : [],
              },
            ]
          : [],
        connectedAt: i.connectedAt,
      });
    }),
  );
  const have = new Set(rows.map((r) => r.provider));
  for (const entry of bot.offered ? catalog.entries : []) {
    if (have.has(entry.provider) || socialProviderForToolkit(entry.provider))
      continue;
    rows.push(
      view({
        provider: entry.provider,
        name: entry.name,
        description: entry.description ?? "Use it from Soko Bot",
        logoUrl: entry.logoUrl ?? composioLogo(entry.provider),
        ...groupOf(entry.categories?.[0]),
        source: "composio",
        manageHref: bot.setupHref,
      }),
    );
  }

  // Social: one row per provider; each external account is one line.
  for (const [id, p] of Object.entries(PROJECT_SOCIAL_PROVIDERS)) {
    const owners = grouped(
      social.filter((s) => s.provider === id),
      (s) => s.connectorUserId,
    );
    for (const byOwner of owners.length ? owners : [[]]) {
      const ownerId = byOwner[0] ? ownerOf(byOwner[0].connectorUserId) : null;
      const isMine = !byOwner[0] || byOwner[0].connectorUserId === me;
      if (!isMine && !manage) continue;
      const accounts = grouped(byOwner, (s) => s.externalAccountId).map((g) => {
        const first = g[0] as (typeof social)[number];
        const handle = first.externalHandle?.replace(/^@/, "");
        return {
          id: first.id,
          label: handle ? `@${handle}` : first.displayName,
          avatarUrl: first.avatarUrl,
          projects: [...new Set(g.map((s) => s.project.name))],
          bots: botsFor(ownerId, [...new Set(g.map((s) => s.project.id))]),
        };
      });
      rows.push(
        view({
          provider: id,
          name: p.name,
          category: "social",
          categoryName: GROUP_NAMES.social as string,
          source: "social",
          logoUrl: composioLogo(p.toolkitSlug),
          status: !byOwner.length
            ? "not_connected"
            : byOwner.some((s) => s.status !== "active")
              ? "needs_reconnect"
              : "connected",
          owner: isMine ? "you" : "team",
          ownerName: isMine ? null : who(ownerId),
          accounts,
          connectionId: byOwner[0]?.id ?? null,
          connectedAt: byOwner[0]?.connectedAt ?? null,
          manageHref: "/social",
        }),
      );
    }
  }

  // SEO: a workspace-level account per person.
  for (const [id, p] of Object.entries(SEO_CONNECTION_PROVIDERS)) {
    const mine = seo.find((s) => s.provider === id && s.userId === userId);
    const entries = [
      mine ?? null,
      ...seo.filter((s) => s.provider === id && s.userId !== userId),
    ].filter((s) => s === null || s.status === "ACTIVE" || s === mine);
    for (const row of entries.length ? entries : [null]) {
      const own = row === null || row.userId === userId;
      const status: Status =
        row?.status === "ACTIVE" && row.composioAccountId
          ? "connected"
          : row?.status === "NEEDS_RECONNECT"
            ? "needs_reconnect"
            : "not_connected";
      if (!own && status !== "connected") continue;
      rows.push(
        view({
          provider: id,
          name: p.name,
          category: "marketing-data",
          categoryName: GROUP_NAMES["marketing-data"] as string,
          source: "seo",
          logoUrl: composioLogo(p.toolkit),
          status,
          owner: own ? "you" : "team",
          ownerName: own ? null : who(row?.userId ?? null),
          accounts:
            row && status !== "not_connected"
              ? [
                  {
                    id: row.id,
                    label: row.accountEmail,
                    avatarUrl: row.accountPictureUrl,
                    projects: [],
                    bots: botRows
                      .filter((b) => b.userId === row.userId)
                      .map(ref),
                  },
                ]
              : [],
          connectionId: row?.id ?? null,
          connectedAt: row?.connectedAt ?? null,
          manageHref: "/seo",
        }),
      );
    }
  }

  // Ads: a connection holds ad accounts, each tied to a project.
  for (const [id, p] of Object.entries(PROJECT_AD_PROVIDERS)) {
    const list = ads.filter((a) => a.provider === id);
    const owners = grouped(list, (a) => a.connectorUserId);
    for (const byOwner of owners.length ? owners : [[] as typeof list]) {
      const isMine = !byOwner[0] || byOwner[0].connectorUserId === me;
      if (!isMine && !manage) continue;
      const ownerId = byOwner[0] ? ownerOf(byOwner[0].connectorUserId) : null;
      const accounts: ConnectionAccount[] = byOwner.flatMap(
        (c): ConnectionAccount[] =>
          c.accounts.length
            ? c.accounts.map((a) => ({
                id: a.id,
                label: a.name,
                avatarUrl: null,
                projects: [a.project.name],
                bots: botsFor(ownerId, [a.project.id]),
              }))
            : [
                {
                  id: c.id,
                  label: null,
                  avatarUrl: null,
                  projects: [c.project.name],
                  bots: botsFor(ownerId, [c.project.id]),
                },
              ],
      );
      rows.push(
        view({
          provider: id,
          name: p.name,
          category: "marketing-data",
          categoryName: GROUP_NAMES["marketing-data"] as string,
          source: "ads",
          logoUrl: composioLogo(p.toolkitSlug),
          status: !byOwner.length
            ? "not_connected"
            : byOwner.some((a) => a.status !== "active")
              ? "needs_reconnect"
              : "connected",
          owner: isMine ? "you" : "team",
          ownerName: isMine ? null : who(ownerId),
          accounts,
          connectionId: byOwner[0]?.id ?? null,
          connectedAt: byOwner[0]?.createdAt ?? null,
          manageHref: "/ads",
        }),
      );
    }
  }

  return {
    configured: bot.configured,
    connections: rows,
    hiddenToolkits: catalog.hidden,
  };
}
