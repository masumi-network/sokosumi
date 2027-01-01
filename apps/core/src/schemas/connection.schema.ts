import { z } from "@hono/zod-openapi";

import {
  githubAccessStatusSchema,
  sokoBotIntegrationsSchema,
} from "./soko-bot-integration-auth.schema";

const botRefSchema = z.object({
  id: z.uuid(),
  name: z.string().nullable(),
  avatarImageUrl: z.string().nullable(),
  avatarSeed: z.string().nullable(),
});

/** One outside account behind a connection, with where and for whom it works. */
const connectionAccountSchema = z.object({
  id: z.string(),
  /** Handle, e-mail or account name; null when the provider shares none. */
  label: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  /** Projects this account is connected in; empty for a workspace-level one. */
  projects: z.array(z.string()),
  /** The Soko Bots that can use this account. */
  bots: z.array(botRefSchema),
});

export const connectionSchema = z
  .object({
    /** Composio toolkit slug, or the Core provider id for social, SEO and ads. */
    provider: z.string(),
    name: z.string(),
    description: z.string(),
    logoUrl: z.string().nullable(),
    /** Group slug: calendar-mail, social, marketing-data, or a Composio category. */
    category: z.string(),
    categoryName: z.string(),
    /** Which Core service owns the connect flow. */
    source: z.enum(["composio", "social", "seo", "ads"]),
    githubAccess: githubAccessStatusSchema.optional(),
    status: z.enum(["connected", "needs_reconnect", "not_connected"]),
    /** Held by the Soko Bot rather than a project: "soko-bot". */
    via: z.string().nullable(),
    /** Whose it is: the caller's, or a teammate's the caller may see as owner or admin. */
    owner: z.enum(["you", "team"]),
    ownerName: z.string().nullable(),
    /** The first account's label. */
    accountLabel: z.string().nullable(),
    accounts: z.array(connectionAccountSchema),
    /** Every Soko Bot that can use any account of this connection. */
    bots: z.array(botRefSchema),
    connectionId: z.string().nullable(),
    /** Features that read this connection now. */
    usedBy: z.array(z.object({ feature: z.string(), href: z.string() })),
    /** Plain-word access the grant gives, when Core stores it. */
    scopes: z.array(z.string()),
    /** Projects a social or ad connection is connected for; empty otherwise. */
    projects: z.array(z.string()),
    connectedAt: z.coerce.date().nullable(),
    needsReconnect: z.boolean(),
    /** Web path that manages this connection outside the Soko Bot. */
    manageHref: z.string().nullable(),
  })
  .openapi("Connection");

export const connectionsSchema = z
  .object({
    configured: z.boolean(),
    needsPersonalAssistant: z.boolean().optional(),
    githubManagedAvailable: z.boolean().optional(),
    githubApps: sokoBotIntegrationsSchema.shape.githubApps,
    connections: z.array(connectionSchema),
    /** Composio toolkits Sokosumi lists but does not offer, and why. */
    hiddenToolkits: z.array(
      z.object({
        provider: z.string(),
        name: z.string(),
        reason: z.enum([
          "not-one-click",
          "sokosumi-owned",
          "ads-project",
          "tiktok",
        ]),
      }),
    ),
  })
  .openapi("Connections");
