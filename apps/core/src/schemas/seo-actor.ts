/** The audit or Project an SEO request reads and writes. */
export type SeoOwner =
  | { kind: "project"; id: string }
  | { kind: "audit"; id: string };

export type SeoActor = {
  owner: SeoOwner;
  workspaceId: string;
  userId: string;
  organizationId: string | null;
  sokoBotId?: string;
  /** A runner that acts for the payer in `userId`: its checks wait for an open check like a Soko Bot's. */
  automated?: true;
  privateMetricsAllowed?: boolean;
};
