import { z } from "@hono/zod-openapi";

import { ZernioApiError, ZernioJobFailedError } from "@/clients/zernio.client";
import { badGateway } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { AD_RANGES, type AdRange } from "@/lib/ads/campaigns";
import {
  type OverviewViewerOptions,
  requireOverview,
  rethrow,
} from "@/routes/v1/cmo/helpers";
import { mapAdsServiceError } from "@/routes/v1/projects/[id]/ads/route-helpers";
import { cmoOverviewSchema } from "@/schemas/cmo.schema";
import {
  adCampaignSchema,
  availableAdAccountSchema,
} from "@/schemas/project-ad-account.schema";
import { weeklyReviewSchema } from "@/services/cmo-ad-tuning.service";
import {
  chooseCmoAdAccount,
  connectCmoAds,
  createCmoMetaCampaign,
  finalizeCmoAds,
  launchCmoSearchAd,
  listCmoAdCampaigns,
  listCmoAdChoices,
  setCmoAdCampaignStatus,
  setCmoMetaAdBudget,
} from "@/services/cmo-ads.service";
import {
  CmoConflictError,
  CmoForbiddenError,
  CmoNotFoundError,
  type CusoTarget,
} from "@/services/cmo-cuso.service";

/** CMO's refusals as CMO's routes answer them; provider failures as Ads does. */
export function rethrowAds(error: unknown): never {
  if (
    error instanceof CmoNotFoundError ||
    error instanceof CmoConflictError ||
    error instanceof CmoForbiddenError
  ) {
    rethrow(error);
  }
  if (
    error instanceof ZernioApiError ||
    error instanceof ZernioJobFailedError ||
    error instanceof z.ZodError
  ) {
    throw badGateway(
      "Google Ads could not confirm the change. Check status before trying again.",
    );
  }
  mapAdsServiceError(error);
}

export const errors = {
  401: jsonErrorResponse("Unauthorized"),
  403: jsonErrorResponse("Not an owner or admin"),
  404: jsonErrorResponse("Cuso is not hired, or the ad is unknown"),
  409: jsonErrorResponse("Refused: over the plan's ad budget, or not ready"),
  502: jsonErrorResponse("The ads provider failed"),
  503: jsonErrorResponse("Ads are not set up here"),
};

export const connectConfig = {
  method: "post" as const,
  tags: ["CMO"],
  description:
    "Starts connecting the owner's Meta Ads account to Cuso's Project; the owner comes back to returnUrl on CMO.xyz.",
  request: {
    params: z.object({ provider: z.enum(["meta_ads"]) }),
    body: {
      content: {
        "application/json": {
          schema: z.object({ returnUrl: z.string().url() }),
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      z.object({ redirectUrl: z.string() }).openapi("CmoAdsConnect"),
      "Sign-in started",
    ),
    ...errors,
  },
};

export const finalizeConfig = {
  method: "post" as const,
  tags: ["CMO"],
  description:
    "Finishes an ad connection once the owner is back: attaches its only ad account, or asks the owner to choose one.",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            connectionId: z.string().min(1),
            sessionUri: z.union([z.string().min(1), z.null()]),
          }),
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      z
        .object({
          state: z.enum(["connected", "none", "choose"]),
          adConnectionId: z.string().optional(),
          accounts: z.array(availableAdAccountSchema).optional(),
        })
        .openapi("CmoAdsFinalized"),
      "Connection finished",
    ),
    ...errors,
  },
};

export const choicesConfig = {
  method: "get" as const,
  tags: ["CMO"],
  description: "The ad accounts a connection reaches, for the owner to pick.",
  request: { params: z.object({ adConnectionId: z.string().uuid() }) },
  responses: {
    200: jsonSuccessResponse(
      z.object({ accounts: z.array(availableAdAccountSchema) }),
      "Ad accounts",
    ),
    ...errors,
  },
};

export const chooseConfig = {
  method: "post" as const,
  tags: ["CMO"],
  description: "Attaches the ad account the owner picked to Cuso's Project.",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            adConnectionId: z.string().uuid(),
            externalAccountId: z.string().min(1),
          }),
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(cmoOverviewSchema, "Attached"),
    ...errors,
  },
};

export const campaignsConfig = {
  method: "get" as const,
  tags: ["CMO"],
  description:
    "Every ad account on Cuso's Project with its campaigns and their numbers over the range.",
  request: {
    query: z.object({ range: z.enum(AD_RANGES).default("LAST_7_DAYS") }),
  },
  responses: {
    200: jsonSuccessResponse(
      z
        .object({
          accounts: z.array(
            z.object({
              account: z.object({
                id: z.string(),
                name: z.string(),
                provider: z.string(),
                currency: z.string(),
                monthlyBudget: z.number().optional().openapi({
                  description:
                    "Meta only: what the owner lets CMO spend a month in this account, in its currency.",
                }),
              }),
              campaigns: z.array(
                adCampaignSchema.extend({
                  reviewStatus: z.string().nullable().optional(),
                  endDate: z.string().nullable().optional(),
                }),
              ),
              failed: z.boolean(),
            }),
          ),
        })
        .openapi("CmoAdCampaigns"),
      "Campaigns",
    ),
    ...errors,
  },
};

export const launchConfig = {
  method: "post" as const,
  tags: ["CMO"],
  description:
    "Launches a search ad Cuso wrote: builds the Google Ads campaign from it with a share of the plan's daily ad budget, then starts it. Refused past the plan's ad budget.",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({ entryId: z.string().min(1) }),
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(cmoOverviewSchema, "Launched"),
    ...errors,
  },
};

export const createMetaConfig = {
  method: "post" as const,
  tags: ["CMO"],
  description:
    "Creates a paused traffic campaign, audience, creative and ad from the reviewed draft. Only a separate owner launch can start spending.",
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z
            .object({
              entryId: z.string().trim().min(1),
              pageId: z.string().regex(/^\d+$/),
              revision: z.string().length(64),
              dailyBudget: z.number().positive(),
            })
            .strict(),
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(cmoOverviewSchema, "Paused Meta campaign created"),
    422: jsonErrorResponse("Unprocessable Entity"),
    ...errors,
  },
};

export const statusConfig = {
  method: "post" as const,
  tags: ["CMO"],
  description:
    "Pauses or starts a campaign in Cuso's Project's ad account. Starting is refused past the plan's ad budget.",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            accountId: z.string().uuid(),
            campaignId: z.string().min(1),
            status: z.enum(["ACTIVE", "PAUSED"]),
          }),
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(cmoOverviewSchema, "Changed"),
    ...errors,
  },
};

export const metaBudgetConfig = {
  method: "post" as const,
  tags: ["CMO"],
  description:
    "Sets the monthly budget of the owner's own Meta ad account, in its currency. The owner pays Meta directly; this is apart from the managed (USD) ad budget. Zero stops CMO from starting Meta ads.",
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z
            .object({
              accountId: z.string().uuid(),
              monthly: z.number().min(0).max(10_000_000).multipleOf(0.01),
            })
            .strict(),
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(cmoOverviewSchema, "Budget set"),
    422: jsonErrorResponse("Unprocessable Entity"),
    ...errors,
  },
};

/** Each ad route acts on the Cuso a CMO call names. */
export const adsActions = {
  connect: (
    target: CusoTarget,
    provider: "google_ads" | "meta_ads",
    returnUrl: string,
  ) => connectCmoAds({ ...target, provider, returnUrl }).catch(rethrowAds),
  finalize: (
    target: CusoTarget,
    body: { connectionId: string; sessionUri: string | null },
  ) => finalizeCmoAds({ ...target, ...body }).catch(rethrowAds),
  choices: async (target: CusoTarget, adConnectionId: string) => ({
    accounts: await listCmoAdChoices({ ...target, adConnectionId }).catch(
      rethrowAds,
    ),
  }),
  choose: async (
    target: CusoTarget,
    body: { adConnectionId: string; externalAccountId: string },
    options?: OverviewViewerOptions,
  ) => {
    await chooseCmoAdAccount({ ...target, ...body }).catch(rethrowAds);
    return requireOverview(target, options);
  },
  campaigns: async (target: CusoTarget, range: AdRange) => ({
    accounts: await listCmoAdCampaigns({ ...target, range }).catch(rethrowAds),
  }),
  launch: async (
    target: CusoTarget,
    entryId: string,
    options?: OverviewViewerOptions,
  ) => {
    await launchCmoSearchAd({ ...target, entryId }).catch(rethrowAds);
    return requireOverview(target, options);
  },
  createMeta: async (
    target: CusoTarget,
    body: {
      pageId: string;
      revision: string;
      dailyBudget: number;
      entryId: string;
    },
    options?: OverviewViewerOptions,
  ) => {
    await createCmoMetaCampaign({ ...target, ...body }).catch(rethrowAds);
    return requireOverview(target, options);
  },
  metaBudget: async (
    target: CusoTarget,
    body: { accountId: string; monthly: number },
    options?: OverviewViewerOptions,
  ) => {
    await setCmoMetaAdBudget({ ...target, ...body }).catch(rethrowAds);
    return requireOverview(target, options);
  },
  status: async (
    target: CusoTarget,
    body: {
      accountId: string;
      campaignId: string;
      status: "ACTIVE" | "PAUSED";
    },
    options?: OverviewViewerOptions,
  ) => {
    await setCmoAdCampaignStatus({ ...target, ...body }).catch(rethrowAds);
    return requireOverview(target, options);
  },
};

export const adReviewsResult = z
  .object({
    reviews: z.array(
      weeklyReviewSchema.omit({ decisions: true }).extend({
        decisions: z.array(
          z.object({
            index: z.number(),
            decision: z.enum(["apply", "dismiss"]),
          }),
        ),
      }),
    ),
  })
  .openapi("CmoAdReviews");
