export const SEO_DATA_VISIBILITY = {
  PRIVATE: "PRIVATE",
  SHARED: "SHARED",
} as const;

export const SEO_SHARING_SCOPES = ["organization", "personal"] as const;

export function seoSharingFor(actor: { organizationId: string | null }) {
  return actor.organizationId ? SEO_SHARING_SCOPES[0] : SEO_SHARING_SCOPES[1];
}

export function seoVisibilityFor(actor: { organizationId: string | null }) {
  return actor.organizationId
    ? SEO_DATA_VISIBILITY.SHARED
    : SEO_DATA_VISIBILITY.PRIVATE;
}

/**
 * The owners whose Google rows (Search Console, GA4) a reader of the report sees.
 * In an organization Workspace a human member reads every member's rows of the report;
 * the rows stay PRIVATE so shared chat context, public reports and Soko Bots still skip them.
 * A Soko Bot and a personal Workspace read only their own rows.
 * See docs/adr/0095-seo-google-data-shares-the-report-readers.md.
 */
export function seoGoogleDataOwnerId(actor: {
  organizationId: string | null;
  userId: string;
  sokoBotId?: string;
}) {
  return actor.organizationId && !actor.sokoBotId
    ? { not: null }
    : actor.userId;
}

/** Whether a reader of the report sees a Google row of this owner, as {@link seoGoogleDataOwnerId} filters it. */
export function readsSeoGoogleDataOf(
  actor: { organizationId: string | null; userId: string; sokoBotId?: string },
  ownerId: string | null,
) {
  const owner = seoGoogleDataOwnerId(actor);
  return ownerId !== null && (typeof owner !== "string" || ownerId === owner);
}
