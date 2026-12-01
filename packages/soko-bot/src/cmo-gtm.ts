import { CMO_CHANNELS, type CmoChannelKey } from "@sokosumi/utils";

/** How a business acquires and closes customers, used for GTM-aware channel weighting. */
export const CMO_GTM_MODELS = [
  "b2b_sales",
  "plg_saas",
  "devtool",
  "d2c_ecom",
  "local_service",
  "creator_media",
] as const;
export type CmoGtmModel = (typeof CMO_GTM_MODELS)[number];

/** How a buyer typically completes a purchase. */
export const CMO_SALES_MOTIONS = [
  "self_serve",
  "sales_led",
  "hybrid",
  "in_person",
  "direct_checkout",
] as const;
export type CmoSalesMotion = (typeof CMO_SALES_MOTIONS)[number];

/** Broad price bracket of the core offer. */
export const CMO_PRICE_TIERS = [
  "free",
  "low",
  "mid",
  "high",
  "enterprise",
] as const;
export type CmoPriceTier = (typeof CMO_PRICE_TIERS)[number];

/** Channel weighting tier within a full-coverage monthly plan. */
export const CMO_CHANNEL_TIERS = [
  "primary",
  "supporting",
  "syndicated",
] as const;
export type CmoChannelTier = (typeof CMO_CHANNEL_TIERS)[number];

export interface CmoGtmChannelTierMap {
  readonly label: string;
  readonly summary: string;
  readonly primary: readonly CmoChannelKey[];
  readonly supporting: readonly CmoChannelKey[];
  readonly syndicated: readonly CmoChannelKey[];
  readonly writerGuidance: string;
}

/**
 * Default channel tiers per business model. Every live channel stays covered
 * at full monthly volume: primary channels receive bespoke angles, offers,
 * talking videos, and search or ad focus; supporting channels receive native
 * angles for their audience; syndicated channels stay active via smart
 * cross-posting and repurposing (such as alsoOn with native captions).
 */
export const CMO_GTM_CHANNEL_TIERS: Readonly<
  Record<CmoGtmModel, CmoGtmChannelTierMap>
> = {
  b2b_sales: {
    label: "B2B sales-led",
    summary:
      "Businesses that close deals through demos, calls, or proposals with company decision-makers.",
    primary: ["linkedin", "seo", "google_ads"],
    supporting: ["x", "youtube", "newsletter"],
    syndicated: ["instagram", "facebook", "tiktok", "meta_ads"],
    writerGuidance:
      "Lead with concrete business results, named customer stories, and clear time or cost savings. Close offer posts with a direct demo, audit, or intro-call ask. Avoid hype.",
  },
  plg_saas: {
    label: "Self-serve software",
    summary:
      "Software products where people sign up, try the product themselves, and upgrade from inside the app.",
    primary: ["x", "linkedin", "seo", "youtube"],
    supporting: ["newsletter", "google_ads", "tiktok"],
    syndicated: ["instagram", "facebook", "meta_ads"],
    writerGuidance:
      "Show real workflows, product screens, and the fastest path to a first win. Close offer posts with a simple try-it-free or sign-up step.",
  },
  devtool: {
    label: "Developer tool",
    summary:
      "APIs, SDKs, libraries, and infrastructure products evaluated first by engineers and builders.",
    primary: ["x", "youtube", "seo"],
    supporting: ["linkedin", "newsletter", "google_ads"],
    syndicated: ["instagram", "facebook", "tiktok", "meta_ads"],
    writerGuidance:
      "Use technical proof, real code or architecture trade-offs, measured numbers, and links to docs or examples. Avoid marketing fluff or hype.",
  },
  d2c_ecom: {
    label: "Direct-to-consumer store",
    summary:
      "Consumer products sold directly online through a storefront or checkout page.",
    primary: ["instagram", "tiktok", "meta_ads"],
    supporting: ["youtube", "facebook", "newsletter", "google_ads"],
    syndicated: ["x", "linkedin", "seo"],
    writerGuidance:
      "Lead with visual product storytelling, real customer results, and everyday use moments. Close offer posts with a clear link to the product page.",
  },
  local_service: {
    label: "Local service",
    summary:
      "Clinics, studios, venues, hospitality, or trades serving people in a specific city or neighborhood.",
    primary: ["instagram", "facebook", "google_ads", "seo"],
    supporting: ["tiktok", "youtube", "meta_ads", "newsletter"],
    syndicated: ["linkedin", "x"],
    writerGuidance:
      "Highlight local proof, real team and customer moments, practical hours or location details, and a direct booking, call, or visit ask.",
  },
  creator_media: {
    label: "Creator or media",
    summary:
      "Newsletters, courses, podcasts, communities, or solo experts growing a direct audience.",
    primary: ["x", "youtube", "newsletter", "instagram"],
    supporting: ["tiktok", "linkedin"],
    syndicated: ["facebook", "seo", "google_ads", "meta_ads"],
    writerGuidance:
      "Write from a distinct personal point of view with concrete stories and sharp takeaways worth sharing. Close offer posts with a simple subscribe or join step.",
  },
};

const TIER_GUIDANCE: Readonly<Record<CmoChannelTier, string>> = {
  primary:
    "Primary channel: write bespoke angles, main offers, and original hooks built first for this audience.",
  supporting:
    "Supporting channel: write platform-native angles that reinforce the month's proof and stories for this audience.",
  syndicated:
    "Syndicated channel: keep copy crisp and platform-native when repurposing core stories or cross-posted videos, without inventing disconnected side campaigns.",
};

/** Canonical lowercase channel key, normalizing legacy `twitter` to `x`. */
export function normalizeCmoChannelKey(channel: string): string {
  const key = channel.trim().toLowerCase();
  return key === "twitter" ? "x" : key;
}

/** Whether a version enables opt-in GTM-model channel weighting (CMO only). */
export function cmoUsesGtmChannelWeighting(version: {
  profile?: string;
  gtmChannelWeighting?: true;
}): boolean {
  return version.profile === "cmo" && version.gtmChannelWeighting === true;
}

export function isCmoChannelTier(value: unknown): value is CmoChannelTier {
  return (
    typeof value === "string" &&
    CMO_CHANNEL_TIERS.some((tier) => tier === value)
  );
}

/** Deterministic default channel tiers for a given business model. */
export function cmoGtmChannelTiers(model: CmoGtmModel): CmoGtmChannelTierMap {
  return CMO_GTM_CHANNEL_TIERS[model];
}

/** Returns the default tier for one channel under a given business model. */
export function cmoGtmChannelTierFor(
  model: CmoGtmModel,
  channel: string,
): CmoChannelTier | null {
  const key = normalizeCmoChannelKey(channel);
  const map = CMO_GTM_CHANNEL_TIERS[model];
  if (map.primary.some((item) => item === key)) return "primary";
  if (map.supporting.some((item) => item === key)) return "supporting";
  if (map.syndicated.some((item) => item === key)) return "syndicated";
  return null;
}

/**
 * Resolves a channel's effective GTM tier: explicit strategy role when it is
 * `primary`, `supporting`, or `syndicated`, falling back to the Brand Brain
 * `gtmModel` default map when available.
 */
export function resolveCmoChannelTier(input: {
  role?: string | null;
  channel: string;
  gtmModel?: CmoGtmModel | null;
}): CmoChannelTier | null {
  if (isCmoChannelTier(input.role)) return input.role;
  if (input.gtmModel) {
    return cmoGtmChannelTierFor(input.gtmModel, input.channel);
  }
  return null;
}

/**
 * Research prompt guidance appended only when `version.gtmChannelWeighting` is
 * enabled: instructs Cuso to classify `gtmModel` (and optional `salesMotion`,
 * `priceTier`) from real site signals when saving Brand Brain essentials.
 */
export const CMO_GTM_BRAND_BRAIN_GUIDANCE = [
  "Business model classification: when saving Brand Brain essentials, set `gtmModel` to the single best match from real site signals (`b2b_sales` for demo/sales-call B2B, `plg_saas` for self-serve software trials, `devtool` for APIs/SDKs/docs-led engineering tools, `d2c_ecom` for direct online product checkout, `local_service` for a physical location or local booking area, or `creator_media` for newsletters/courses/podcasts/communities). Also set `salesMotion` (`self_serve`, `sales_led`, `hybrid`, `in_person`, or `direct_checkout`) and `priceTier` (`free`, `low`, `mid`, `high`, or `enterprise`) whenever the site's pricing, main button, docs, or location confirms them.",
].join("\n");

/**
 * Static system-prompt rule added only on CMO versions with
 * `gtmChannelWeighting: true`. Contains zero unoffered tool names so version
 * integrity stays clean across every turn profile.
 */
export const CMO_GTM_CHANNEL_WEIGHTING_GUIDANCE = [
  "# Channel weighting by business model",
  "- Keep every live network covered at its full monthly volume; never drop channels or cut the monthly post total.",
  "- Match effort to where the best buyer already spends time: primary channels get bespoke angles, core offers, talking videos, and search or ad focus; supporting channels get native angles; syndicated channels stay active through smart repurposing and video cross-posting (`alsoOn`) with platform-native captions.",
  "- Never nag or pressure the owner to connect or confirm low-fit unconnected syndicated channels; keep drafts ready until they choose to connect them.",
  "- When presenting a strategy, add one plain sentence naming the primary channels leading the month and noting that the remaining networks stay covered through repurposing.",
  "- Read the `gtm-channel-fit` playbook whenever classifying a business model or weighting channels.",
].join("\n");

/**
 * Builds deterministic GTM weighting context for strategy generation and
 * mid-month strategy changes (gated on `version.gtmChannelWeighting`).
 */
export function cmoGtmStrategyGuidance(input: {
  gtmModel?: CmoGtmModel | null;
  salesMotion?: CmoSalesMotion | null;
  priceTier?: CmoPriceTier | null;
  connectedChannels?: readonly string[];
}): string {
  const lines: string[] = [
    "Channel weighting by business model (keep every live network at full monthly volume; never drop channels or cut post totals):",
  ];
  if (input.gtmModel) {
    const map = CMO_GTM_CHANNEL_TIERS[input.gtmModel];
    const details = [
      `model=${input.gtmModel} (${map.label})`,
      ...(input.salesMotion ? [`salesMotion=${input.salesMotion}`] : []),
      ...(input.priceTier ? [`priceTier=${input.priceTier}`] : []),
    ].join(", ");
    lines.push(`- Brand Brain classification: ${details}.`);
    lines.push(
      `- Primary channels (bespoke angles, core offers, talking videos, search/ad focus): ${map.primary.join(", ")}.`,
    );
    lines.push(
      `- Supporting channels (platform-native angles): ${map.supporting.join(", ")}.`,
    );
    lines.push(
      `- Syndicated channels (smart cross-posting via alsoOn and platform-native repurposing, zero extra asset waste): ${map.syndicated.join(", ")}.`,
    );
    if (input.connectedChannels !== undefined) {
      const connected = new Set(
        input.connectedChannels.map(normalizeCmoChannelKey),
      );
      const unconnectedSyndicated = map.syndicated.filter(
        (channel) =>
          CMO_CHANNELS[channel].group === "social" &&
          CMO_CHANNELS[channel].status === "live" &&
          !connected.has(channel),
      );
      if (unconnectedSyndicated.length > 0) {
        lines.push(
          `- Unconnected syndicated channels (${unconnectedSyndicated.join(", ")}): keep planned as ready drafts, and never nag or ask the owner to connect or confirm them.`,
        );
      }
    }
  } else {
    lines.push(
      "- Brand Brain has no gtmModel yet: infer the best-fitting model from the Brand Brain and site signals (b2b_sales, plg_saas, devtool, d2c_ecom, local_service, or creator_media) and tag each planned channel's role as primary, supporting, or syndicated while keeping full monthly volume.",
    );
  }
  lines.push(
    "- Set each channel's role to primary, supporting, or syndicated (preserving full monthly volume on every live network). In toOwner, include one plain sentence naming the primary channels leading the month and noting that the other networks stay active through smart repurposing.",
  );
  return lines.join("\n");
}

/**
 * Concise single-line channel-tier directive for per-chunk copywriting prompts
 * (used when the cached system prompt already carries the business-model rule).
 */
export function cmoGtmChannelTierGuidance(input: {
  gtmModel?: CmoGtmModel | null;
  channel: string;
  role?: string | null;
}): string {
  const tier = resolveCmoChannelTier(input);
  if (!tier) return "";
  return `Channel ${normalizeCmoChannelKey(input.channel)} (${tier}): ${TIER_GUIDANCE[tier]}`;
}

/**
 * Builds deterministic GTM buyer-fit and channel-tier guidance for month
 * copywriting (gated on `version.gtmChannelWeighting`).
 */
export function cmoGtmWriterGuidance(input: {
  gtmModel?: CmoGtmModel | null;
  channel: string;
  role?: string | null;
}): string {
  const tierLine = cmoGtmChannelTierGuidance(input);
  if (!input.gtmModel && !tierLine) return "";
  const lines: string[] = [];
  if (input.gtmModel) {
    const map = CMO_GTM_CHANNEL_TIERS[input.gtmModel];
    lines.push(
      `Business model (${input.gtmModel}, ${map.label}): ${map.writerGuidance}`,
    );
  }
  if (tierLine) {
    lines.push(tierLine);
  }
  return lines.join("\n");
}
