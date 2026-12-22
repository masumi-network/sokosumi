import { z } from "@hono/zod-openapi";
import {
  projectComposioFetch,
  projectComposioResponse,
  record,
} from "@/clients/composio.client";
import { ComposioToolError } from "@/clients/social-post-providers/tools";
import { PROJECT_AD_PROVIDERS } from "@/config/ads-providers";
import { downloadDriveFile } from "@/helpers/drive-file-download";
import { conflict, notFound } from "@/helpers/error";
import {
  type AdCampaign,
  type AdCampaignCreate,
  type AdCampaignDailyMetrics,
  type AdCampaignDailySeries,
  type AdCampaignStatus,
  type AdCampaignUpdate,
  type AdRange,
  AGENT_PAUSED_ONLY_MESSAGE,
  buildAdCampaign,
  completeDaysRange,
  completeRecentDaysRange,
  type MetaCampaignObjective,
  noAdMetrics,
  round,
  sumAdMetrics,
} from "@/lib/ads/campaigns";
import {
  type AdsConnectedAccount,
  type AvailableAdAccount,
  type ExecuteAdsTool,
  parseToolRow,
  parseToolRows,
  requireToolRows,
  toolRows,
  withAdsToolSession,
} from "@/lib/ads/composio-tools";
import { tryUseLogger } from "@/lib/evlog";

/**
 * Meta counts money in its own units (Marketing API, Currencies): these
 * currencies have offset 1, every other one offset 100, whatever decimals the
 * currency has elsewhere (TWD and CRC have 2, BHD and JOD have 3).
 */
const META_WHOLE_UNIT_CURRENCIES = new Set([
  "CLP",
  "COP",
  "CRC",
  "HUF",
  "ISK",
  "IDR",
  "JPY",
  "KRW",
  "PYG",
  "TWD",
  "VND",
]);

/** Decimal places Meta takes for an amount in this currency. */
export function metaFractionDigits(currency: string): number {
  return META_WHOLE_UNIT_CURRENCIES.has(currency.toUpperCase()) ? 0 : 2;
}

/** An amount in Meta's units as a decimal in the currency. */
function fromMetaUnits(amount: number, currency: string): number {
  return amount / 10 ** metaFractionDigits(currency);
}

const GET_AD_ACCOUNTS = "METAADS_GET_AD_ACCOUNTS";
const MAX_AD_ACCOUNTS = 100;
const LIST_CAMPAIGNS = "METAADS_LIST_CAMPAIGNS";
const GET_INSIGHTS = "METAADS_GET_INSIGHTS";
const GET_OBJECT = "METAADS_GET_OBJECT";
const UPDATE_CAMPAIGN = "METAADS_UPDATE_CAMPAIGN";
const CREATE_CAMPAIGN = "METAADS_CREATE_CAMPAIGN";
const PAGE_SIZE = 100;
const MAX_PAGES = 10;
const META_STATUSES: Record<string, AdCampaignStatus> = {
  ACTIVE: "ACTIVE",
  PAUSED: "PAUSED",
  CAMPAIGN_PAUSED: "PAUSED",
};

const metaAdAccountSchema = z.object({
  id: z.string().min(1),
  name: z.string().nullish(),
  currency: z.string().min(1),
  timezone_name: z.string().nullish(),
});

/** Ad accounts the connected Meta user can manage. */
export async function listMetaAdAccounts(
  input: AdsConnectedAccount,
): Promise<AvailableAdAccount[]> {
  const payload = await withAdsToolSession(
    {
      ...input,
      toolkit: PROJECT_AD_PROVIDERS.meta_ads,
      toolSlugs: [GET_AD_ACCOUNTS],
    },
    (execute) =>
      execute(GET_AD_ACCOUNTS, {
        limit: MAX_AD_ACCOUNTS,
        fields: "id,name,currency,timezone_name",
      }),
  );
  return parseToolRows(
    toolRows(payload, "data"),
    metaAdAccountSchema,
    "list Meta ad accounts",
  ).map((account) => {
    const externalAccountId = actAccountId(account.id);
    return {
      externalAccountId,
      name: account.name?.trim() || externalAccountId,
      currency: account.currency,
      timeZone: account.timezone_name ?? null,
    };
  });
}

const metaCampaignSchema = z.object({
  id: z.coerce.string().min(1),
  name: z.string(),
  status: z.string().nullish(),
  effective_status: z.string().nullish(),
  objective: z.string().nullish(),
  /** Minor currency units. */
  daily_budget: z.coerce.number().nullish(),
});

/** Insights `conversions` is a number or a list of `{ value }` rows. */
const metaConversionsSchema = z
  .union([z.coerce.number(), z.array(z.object({ value: z.coerce.number() }))])
  .nullish()
  .transform((value) => {
    if (value == null) return 0;
    if (typeof value === "number") return value;
    return value.reduce((sum, row) => sum + row.value, 0);
  });

const metaInsightSchema = z.object({
  campaign_id: z.coerce.string().min(1),
  spend: z.coerce.number().nullish(),
  impressions: z.coerce.number().nullish(),
  clicks: z.coerce.number().nullish(),
  conversions: metaConversionsSchema,
});

const metaDailyInsightSchema = metaInsightSchema.extend({
  campaign_name: z.string().nullish(),
  date_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

/** The `after` cursor of the next page. */
function nextCursor(payload: Record<string, unknown> | null): string | null {
  const after = record(record(payload?.paging)?.cursors)?.after;
  return typeof after === "string" && after ? after : null;
}

/** Every row of a paged tool, at most MAX_PAGES pages; past that it logs and returns what it has. */
async function listAllRows(
  execute: ExecuteAdsTool,
  toolSlug: string,
  args: Record<string, unknown>,
  context: string,
): Promise<unknown[]> {
  const rows: unknown[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const payload = await execute(toolSlug, {
      ...args,
      limit: PAGE_SIZE,
      ...(after ? { after } : {}),
    });
    const pageRows = requireToolRows(payload, "data", context);
    rows.push(...pageRows);
    after = nextCursor(payload);
    if (!after || pageRows.length === 0) return rows;
  }
  tryUseLogger()?.warn(`${context} stopped at ${MAX_PAGES} pages`, {
    ads: { toolSlug, pages: MAX_PAGES, rows: rows.length },
  });
  return rows;
}

/**
 * Campaigns of an ad account with spend, clicks and conversions over the
 * range. Meta only returns archived and deleted campaigns when asked, which
 * we do not. The metrics window is complete UTC days excluding today, matching
 * the Google Ads `LAST_*_DAYS` presets.
 */
export async function listMetaCampaigns(
  input: AdsConnectedAccount & {
    adAccountId: string;
    currency: string;
    range: AdRange;
  },
): Promise<AdCampaign[]> {
  const { adAccountId, currency, range, ...connected } = input;
  const timeRange = completeDaysRange(range);
  const [campaignRows, insightRows] = await withAdsToolSession(
    {
      ...connected,
      toolkit: PROJECT_AD_PROVIDERS.meta_ads,
      toolSlugs: [LIST_CAMPAIGNS, GET_INSIGHTS],
    },
    (execute) =>
      Promise.all([
        listAllRows(
          execute,
          LIST_CAMPAIGNS,
          {
            ad_account_id: adAccountId,
            fields: [
              "id",
              "name",
              "status",
              "effective_status",
              "objective",
              "daily_budget",
            ],
          },
          "list Meta campaigns",
        ),
        listAllRows(
          execute,
          GET_INSIGHTS,
          {
            object_id: adAccountId,
            // Graph aggregates an `act_` object's insights per campaign at this
            // level. Verify against a live account.
            level: "campaign",
            fields: [
              "campaign_id",
              "spend",
              "impressions",
              "clicks",
              "conversions",
            ],
            // Explicit window so Meta matches Google's complete-days presets
            // instead of a relative `date_preset` that can include today.
            time_range: timeRange,
          },
          "list Meta campaign insights",
        ),
      ]),
  );
  const campaigns = parseToolRows(
    campaignRows,
    metaCampaignSchema,
    "list Meta campaigns",
  );
  const totals = sumAdMetrics(
    parseToolRows(
      insightRows,
      metaInsightSchema,
      "list Meta campaign insights",
    ).map((row) => ({
      campaignId: row.campaign_id,
      spend: row.spend ?? 0,
      impressions: row.impressions ?? 0,
      clicks: row.clicks ?? 0,
      conversions: row.conversions,
    })),
  );
  return campaigns.map((campaign) =>
    buildAdCampaign(
      {
        id: campaign.id,
        name: campaign.name,
        status:
          META_STATUSES[campaign.effective_status ?? campaign.status ?? ""] ??
          "OTHER",
        objective: campaign.objective ?? null,
        dailyBudget:
          campaign.daily_budget == null
            ? null
            : fromMetaUnits(campaign.daily_budget, currency),
      },
      totals.get(campaign.id) ?? noAdMetrics(0),
    ),
  );
}

/**
 * Daily-segmented campaign metrics over the last N complete UTC days (default
 * 8: yesterday + prior 7 days) using `time_increment: 1`.
 */
export async function listMetaCampaignDailyMetrics(
  input: AdsConnectedAccount & {
    adAccountId: string;
    currency: string;
    days?: number;
    now?: Date;
  },
): Promise<AdCampaignDailySeries[]> {
  const { adAccountId, currency, days = 8, now, ...connected } = input;
  const timeRange = completeRecentDaysRange(days, now);
  const [campaignRows, insightRows] = await withAdsToolSession(
    {
      ...connected,
      toolkit: PROJECT_AD_PROVIDERS.meta_ads,
      toolSlugs: [LIST_CAMPAIGNS, GET_INSIGHTS],
    },
    (execute) =>
      Promise.all([
        listAllRows(
          execute,
          LIST_CAMPAIGNS,
          {
            ad_account_id: adAccountId,
            fields: [
              "id",
              "name",
              "status",
              "effective_status",
              "daily_budget",
            ],
          },
          "list Meta campaigns",
        ),
        listAllRows(
          execute,
          GET_INSIGHTS,
          {
            object_id: adAccountId,
            level: "campaign",
            time_increment: 1,
            fields: [
              "campaign_id",
              "campaign_name",
              "date_start",
              "spend",
              "impressions",
              "clicks",
              "conversions",
            ],
            time_range: timeRange,
          },
          "list Meta daily campaign insights",
        ),
      ]),
  );
  const campaigns = parseToolRows(
    campaignRows,
    metaCampaignSchema,
    "list Meta campaigns",
  );
  const insights = parseToolRows(
    insightRows,
    metaDailyInsightSchema,
    "list Meta daily campaign insights",
  );
  const daysByCampaign = new Map<string, Map<string, AdCampaignDailyMetrics>>();
  for (const row of insights) {
    let byDate = daysByCampaign.get(row.campaign_id);
    if (!byDate) {
      byDate = new Map();
      daysByCampaign.set(row.campaign_id, byDate);
    }
    const existing = byDate.get(row.date_start) ?? {
      date: row.date_start,
      spend: 0,
      impressions: 0,
      clicks: 0,
      conversions: 0,
    };
    byDate.set(row.date_start, {
      date: row.date_start,
      spend: round(existing.spend + (row.spend ?? 0), 4),
      impressions: existing.impressions + (row.impressions ?? 0),
      clicks: existing.clicks + (row.clicks ?? 0),
      conversions: round(existing.conversions + row.conversions, 4),
    });
  }
  return campaigns
    .map((campaign) => ({
      campaignId: campaign.id,
      campaignName: campaign.name,
      status:
        META_STATUSES[campaign.effective_status ?? campaign.status ?? ""] ??
        "OTHER",
      dailyBudget:
        campaign.daily_budget == null
          ? null
          : round(fromMetaUnits(campaign.daily_budget, currency), 2),
      days: [...(daysByCampaign.get(campaign.id)?.values() ?? [])].sort(
        (a, b) => a.date.localeCompare(b.date),
      ),
    }))
    .sort((a, b) => a.campaignId.localeCompare(b.campaignId));
}

// Only campaigns have an objective; an ad set or ad does not.
const metaCampaignOwnerSchema = z.object({
  account_id: z.coerce.string().min(1),
  objective: z.string().min(1).nullish(),
  /** Smallest currency unit; absent when the budget is on the ad sets. */
  daily_budget: z.coerce.number().nullish(),
  status: z.string().nullish(),
});

const metaSuccessSchema = z.object({ success: z.literal(true) });

/** Meta ad account id in its `act_…` form, however it was given. */
function actAccountId(adAccountId: string): string {
  return adAccountId.startsWith("act_") ? adAccountId : `act_${adAccountId}`;
}

/**
 * A campaign of the attached ad account, or 404: Meta's tools take only a
 * campaign id, so ownership is checked before any write.
 */
async function lookUpMetaCampaign(
  execute: ExecuteAdsTool,
  adAccountId: string,
  campaignId: string,
) {
  const campaign = parseToolRow(
    await execute(GET_OBJECT, {
      object_id: campaignId,
      fields: ["id", "account_id", "objective", "daily_budget", "status"],
    }),
    metaCampaignOwnerSchema,
    "look up Meta campaign",
  );
  if (
    !campaign.objective ||
    actAccountId(campaign.account_id) !== actAccountId(adAccountId)
  ) {
    throw notFound("Campaign not found");
  }
  return campaign;
}

/**
 * Pauses, resumes and/or changes the daily budget of a campaign. The update
 * tool takes only a campaign id, so the object is read first: it must be a
 * campaign (it has an `objective`) of the attached ad account, else 404. Every
 * refusal happens before the write, which is one call carrying both fields.
 *
 * The write tool takes `daily_budget` as a decimal in the account currency,
 * while the campaign read returns it in the smallest currency unit.
 */
export async function updateMetaCampaign(
  input: AdsConnectedAccount &
    AdCampaignUpdate & { adAccountId: string; campaignId: string },
): Promise<void> {
  const {
    adAccountId,
    campaignId,
    status,
    dailyBudget,
    onlyWhilePaused,
    ...connected
  } = input;

  await withAdsToolSession(
    {
      ...connected,
      toolkit: PROJECT_AD_PROVIDERS.meta_ads,
      toolSlugs: [GET_OBJECT, UPDATE_CAMPAIGN],
    },
    async (execute) => {
      const campaign = await lookUpMetaCampaign(
        execute,
        adAccountId,
        campaignId,
      );
      if (onlyWhilePaused && campaign.status !== "PAUSED") {
        throw conflict(AGENT_PAUSED_ONLY_MESSAGE);
      }
      if (dailyBudget !== undefined && !campaign.daily_budget) {
        throw conflict("This campaign's budget is set on its ad sets");
      }

      const result = await execute(UPDATE_CAMPAIGN, {
        campaign_id: campaignId,
        ...(status !== undefined ? { status } : {}),
        ...(dailyBudget !== undefined ? { daily_budget: dailyBudget } : {}),
      });
      if (!metaSuccessSchema.safeParse(result).success) {
        throw new ComposioToolError({
          message: "update Meta campaign was not applied",
        });
      }
    },
  );
}

/**
 * Deletes a campaign by setting its status to DELETED through the update path.
 * The object is read first, as for an update: it must be a campaign of the
 * attached ad account, else 404. That is the only refusal point; the write is
 * one call.
 */
export async function deleteMetaCampaign(
  input: AdsConnectedAccount & { adAccountId: string; campaignId: string },
): Promise<void> {
  const { adAccountId, campaignId, ...connected } = input;

  await withAdsToolSession(
    {
      ...connected,
      toolkit: PROJECT_AD_PROVIDERS.meta_ads,
      toolSlugs: [GET_OBJECT, UPDATE_CAMPAIGN],
    },
    async (execute) => {
      await lookUpMetaCampaign(execute, adAccountId, campaignId);

      const result = await execute(UPDATE_CAMPAIGN, {
        campaign_id: campaignId,
        status: "DELETED",
      });
      if (!metaSuccessSchema.safeParse(result).success) {
        throw new ComposioToolError({
          message: "delete Meta campaign was not applied",
        });
      }
    },
  );
}

const createResultSchema = z.object({
  id: z.string().min(1),
  success: z.literal(true),
});

/**
 * Creates a paused campaign with a daily budget and returns its id. The tool
 * takes `daily_budget` as a decimal in the account currency, and the campaign
 * never has a special ad category.
 */
export async function createMetaCampaign(
  input: AdsConnectedAccount &
    AdCampaignCreate & {
      adAccountId: string;
      objective: MetaCampaignObjective;
    },
): Promise<string> {
  const { adAccountId, name, dailyBudget, objective, ...connected } = input;

  return withAdsToolSession(
    {
      ...connected,
      toolkit: PROJECT_AD_PROVIDERS.meta_ads,
      toolSlugs: [CREATE_CAMPAIGN],
    },
    async (execute) => {
      const result = await execute(CREATE_CAMPAIGN, {
        account_id: actAccountId(adAccountId),
        name,
        objective,
        status: "PAUSED",
        daily_budget: dailyBudget,
        special_ad_categories: [],
      });
      if (result?.success === false) {
        throw new ComposioToolError({
          message: "create Meta campaign was not applied",
        });
      }
      return parseToolRow(result, createResultSchema, "create Meta campaign")
        .id;
    },
  );
}

const metaId = z.string().regex(/^\d+$/);
const graphId = z.object({ id: metaId });

interface MetaInput extends AdsConnectedAccount {
  adAccountId: string;
  currency: string;
}

async function graph(
  input: MetaInput,
  path: string,
  params: Record<string, unknown>,
  method: "GET" | "POST" = "GET",
) {
  const response = await projectComposioFetch("/api/v3/tools/execute/proxy", {
    method: "POST",
    jsonBody: {
      connected_account_id: input.connectedAccountId,
      user_id: input.executorUserId,
      endpoint: `https://graph.facebook.com/v25.0/${path}`,
      method,
      ...(method === "POST"
        ? { body: params }
        : {
            parameters: Object.entries(params).map(([name, value]) => ({
              name,
              value: String(value),
              type: "query",
            })),
          }),
    },
  });
  const { status, data } = parseToolRow(
    await projectComposioResponse<unknown>(response, "Meta Ads"),
    z.object({ status: z.number(), data: z.unknown() }),
    "Meta Ads",
  );
  if (status < 200 || status >= 300 || record(data)?.error) {
    const reason = record(record(data)?.error)?.error_user_msg;
    throw conflict(
      typeof reason === "string"
        ? reason.slice(0, 350)
        : "Meta refused the request. Check Page permissions, the ad account and the creative in Ads Manager.",
    );
  }
  return data;
}

async function verifyMetaCurrency(input: MetaInput) {
  const account = actAccountId(input.adAccountId);
  if (!/^act_\d+$/.test(account))
    throw conflict("Reconnect your Meta ad account.");
  const result = parseToolRow(
    await graph(input, account, { fields: "currency" }),
    z.object({ currency: z.string() }),
    "Meta currency",
  );
  if (result.currency !== input.currency)
    throw conflict(
      "Your Meta billing currency differs from your strategy. Check the connected account.",
    );
  return account;
}

export async function metaAudience(input: MetaInput, language: string) {
  const account = await verifyMetaCurrency(input);
  const pages = parseToolRow(
    await graph(input, `${account}/promote_pages`, {
      fields: "id,name",
      limit: 100,
    }),
    z.object({ data: z.array(graphId.extend({ name: z.string() })) }),
    "Meta Pages",
  ).data;
  if (!pages.length)
    throw conflict(
      "Link a Facebook Page to this ad account and grant permission to advertise on it.",
    );
  const languageName = new Intl.DisplayNames(["en"], { type: "language" }).of(
    language,
  );
  if (!languageName)
    throw conflict("Choose a language in your market settings.");
  const locales = parseToolRow(
    await graph(input, "search", {
      type: "adlocale",
      q: languageName,
      locale: "en_US",
    }),
    z.object({
      data: z.array(
        z.object({ key: z.coerce.number().int().positive(), name: z.string() }),
      ),
    }),
    "Meta languages",
  )
    .data.filter(
      (row) =>
        row.name === languageName || row.name.startsWith(languageName + " ("),
    )
    .map((row) => row.key);
  if (!locales.length)
    throw conflict(
      "Meta could not match the language in your market settings.",
    );
  return { pages, locales };
}

export const metaPreviewSchema = z.object({
  entryId: z.string(),
  name: z.string(),
  currency: z.string(),
  maxDaily: z.number(),
  country: z.string(),
  language: z.string(),
  locales: z.array(z.number()),
  pages: z.array(graphId.extend({ name: z.string() })),
  headline: z.string(),
  primary: z.string(),
  description: z.string(),
  button: z.string(),
  url: z.string(),
  media: z.object({ url: z.string(), kind: z.enum(["image", "video"]) }),
  account: z.string(),
  revision: z.string(),
});
export const metaPackageSchema = z.object({
  preview: metaPreviewSchema,
  pageId: metaId,
  dailyBudget: z.number().positive(),
  campaignId: metaId,
  adSetId: metaId,
  creativeId: metaId,
  adId: metaId,
});
export type MetaPackage = z.infer<typeof metaPackageSchema>;

async function metaStory(
  input: MetaInput,
  preview: MetaPackage["preview"],
  pageId: string,
) {
  const { account, media, url, button, primary, headline, description } =
    preview;
  const message = {
    message: primary,
    call_to_action: { type: button, value: { link: url } },
  };
  if (media.kind === "video") {
    const video = parseToolRow(
      await graph(
        input,
        `${account}/advideos`,
        { file_url: media.url },
        "POST",
      ),
      graphId,
      "Meta video",
    );
    for (let i = 0; i < 10; i++) {
      const details = parseToolRow(
        await graph(input, video.id, { fields: "picture,status" }),
        z.object({
          picture: z.string().optional(),
          status: z.object({ video_status: z.string() }),
        }),
        "Meta video status",
      );
      if (details.status.video_status === "error") break;
      if (details.status.video_status === "ready" && details.picture)
        return {
          page_id: pageId,
          video_data: {
            ...message,
            video_id: video.id,
            image_url: details.picture,
            title: headline,
            link_description: description,
          },
        };
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    throw conflict(
      "Meta hasn't prepared the video. Check the upload in Ads Manager before retrying.",
    );
  }
  const { bytes } = await downloadDriveFile(media.url, {
    maxBytes: 8 * 1024 * 1024,
    timeoutMs: 20000,
    acceptsMimeType: (mime) =>
      ["image/jpeg", "image/png", "image/webp"].includes(mime),
  }).catch(() => {
    throw conflict("Use an available JPEG, PNG or WebP image under 8 MB.");
  });
  const uploaded = parseToolRow(
    await graph(
      input,
      `${account}/adimages`,
      { bytes: Buffer.from(bytes).toString("base64") },
      "POST",
    ),
    z.object({
      images: z.record(z.string(), z.object({ hash: z.string().min(1) })),
    }),
    "Meta image",
  );
  const hash = Object.values(uploaded.images)[0]?.hash;
  if (!hash)
    throw conflict("Meta did not return an image. Check the ad picture.");
  return {
    page_id: pageId,
    link_data: {
      ...message,
      image_hash: hash,
      link: url,
      name: headline,
      description,
    },
  };
}

export async function createPausedMetaAd(
  input: MetaInput,
  preview: MetaPackage["preview"],
  pageId: string,
  dailyBudget: number,
): Promise<MetaPackage> {
  const { name, account, country, locales } = preview;
  const minor = Math.round(
    dailyBudget * 10 ** metaFractionDigits(input.currency),
  );
  if (
    account !== actAccountId(input.adAccountId) ||
    !preview.pages.some((page) => page.id === pageId) ||
    preview.currency !== input.currency ||
    !(dailyBudget > 0 && dailyBudget <= preview.maxDaily) ||
    fromMetaUnits(minor, input.currency) !== dailyBudget
  )
    throw conflict("Check your Facebook Page, currency and daily budget.");
  const story = await metaStory(input, preview, pageId);
  async function create(edge: string, fields: Record<string, unknown>) {
    return parseToolRow(
      await graph(input, `${account}/${edge}`, { name, ...fields }, "POST"),
      graphId,
      `create Meta ${edge}`,
    ).id;
  }
  const creativeId = await create("adcreatives", { object_story_spec: story });
  const campaignId = await create("campaigns", {
    objective: "OUTCOME_TRAFFIC",
    status: "PAUSED",
    special_ad_categories: [],
    daily_budget: minor,
    bid_strategy: "LOWEST_COST_WITHOUT_CAP",
  });
  try {
    const adSetId = await create("adsets", {
      campaign_id: campaignId,
      status: "PAUSED",
      optimization_goal: "LINK_CLICKS",
      billing_event: "IMPRESSIONS",
      destination_type: "WEBSITE",
      targeting: {
        geo_locations: { countries: [country] },
        locales,
        age_min: 18,
        age_max: 65,
        targeting_automation: { advantage_audience: 0 },
      },
    });
    const adId = await create("ads", {
      adset_id: adSetId,
      creative: { creative_id: creativeId },
      status: "PAUSED",
    });
    return {
      preview,
      pageId,
      dailyBudget,
      campaignId,
      adSetId,
      creativeId,
      adId,
    };
  } catch {
    throw conflict(
      `Meta left campaign ${campaignId} paused. Check its audience and creative in Ads Manager before retrying.`,
    );
  }
}

export async function launchMetaPackage(input: MetaInput, pack: MetaPackage) {
  const account = await verifyMetaCurrency(input);
  const { campaignId, adSetId, adId, creativeId } = pack;
  const campaign = parseToolRow(
    await graph(input, campaignId, {
      fields:
        "account_id,status,daily_budget,adsets.limit(2){id,ads.limit(2){id,creative{id}}}",
    }),
    z.object({
      account_id: metaId,
      status: z.string(),
      daily_budget: z.coerce.number(),
      adsets: z.object({
        data: z.array(
          graphId.extend({
            ads: z.object({
              data: z.array(graphId.extend({ creative: graphId })),
            }),
          }),
        ),
      }),
    }),
    "check Meta ad",
  );
  const [set] = campaign.adsets.data;
  const [ad] = set?.ads.data ?? [];
  if (
    account !== pack.preview.account ||
    actAccountId(campaign.account_id) !== account ||
    campaign.status !== "PAUSED" ||
    fromMetaUnits(campaign.daily_budget, input.currency) !== pack.dailyBudget ||
    campaign.adsets.data.length !== 1 ||
    set?.id !== adSetId ||
    set.ads.data.length !== 1 ||
    ad?.id !== adId ||
    ad.creative.id !== creativeId
  )
    throw conflict("This campaign changed in Meta. Review it in Ads Manager.");
  for (const id of [adId, adSetId, campaignId]) {
    parseToolRow(
      await graph(input, id, { status: "ACTIVE" }, "POST"),
      metaSuccessSchema,
      "activate Meta ad",
    );
  }
}
