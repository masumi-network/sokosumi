import type { CmoOverview, CmoPlan } from "@sokosumi/core-client";
import type { PictureActions } from "../../../components/app/pictures-page";
import type { ManagedGoogleAds } from "../../../lib/managed-google";
import { overview } from "./fixtures";

const plan = overview.strategy;
if (!plan) throw new Error("The ad fixture needs a strategy");

const adPlan: CmoPlan = {
  ...plan,
  calendar: [
    ...plan.calendar,
    {
      id: "e12-google_ads",
      date: "2026-11-12",
      channel: "google_ads",
      title: "Book a launch window",
      format: "search_ad",
      status: "draft",
      searchAd: {
        keywords: ["satellite launch", "book launch window"],
        headlines: ["Book a launch window", "Fly your satellite with Acme"],
        descriptions: ["See available dates and request a quote."],
        finalUrl: "https://acme.example/launch",
      },
    },
    {
      id: "e15-google_ads",
      date: "2026-11-15",
      channel: "google_ads",
      title: "Acme trial, search",
      format: "search_ad",
      status: "draft",
      adCampaign: { accountId: "acc-1", campaignId: "camp-1" },
      searchAd: {
        keywords: ["rocket simulator"],
        headlines: ["Try the Acme simulator"],
        descriptions: ["Plan your first mission for free."],
        finalUrl: "https://acme.example/trial",
      },
    },
    {
      id: "e18-meta_ads",
      date: "2026-11-18",
      channel: "meta_ads",
      title: "Meet the launch team",
      format: "image_ad",
      status: "draft",
      imageFileId: "crew",
    },
  ],
};

export const adsOverview: CmoOverview = {
  ...overview,
  strategy: adPlan,
  approvedStrategy: adPlan,
  media: [
    ...overview.media,
    { entryId: "e18-meta_ads", kind: "image", url: "/cuso/walking.svg" },
  ],
};

export const loadFixturePictures: PictureActions["loadPictures"] = async ({
  month,
}) => ({
  groups:
    month && month !== "2026-11"
      ? []
      : [
          {
            postId: "e6-linkedin",
            network: "linkedin",
            scheduledAt: "2026-11-06T09:00:00Z",
            headline: "Inside the test stand",
            title: null,
            pictureKind: null,
            slot: 0,
            postedUrl: "/cuso/walking.svg",
            reason: null,
            alternatives: [
              {
                jobId: "fixture",
                model: "Image",
                verdict: "passed",
                why: null,
                chosen: true,
                hasImage: true,
                createdAt: "2026-11-05T12:00:00Z",
              },
            ],
          },
        ],
  networks: ["linkedin"],
  months: ["2026-11"],
});

/** A USD strategy for the managed account preview. */
export function managedAdsOverview(): CmoOverview {
  if (!adPlan.ads) return adsOverview;
  const strategy = {
    ...adPlan,
    ads: { ...adPlan.ads, currency: "USD", monthly: 375 },
  };
  return { ...adsOverview, strategy, approvedStrategy: strategy };
}

/** Local sample account. Saving a renewal or limit lasts until reload. */
export function previewAdAccount(): ManagedGoogleAds {
  let cap = 37500;
  let nextCents = cap;
  let tracking = true;
  return async (input) => {
    if (input.action === "renewal") nextCents = input.amountCents;
    else if (input.action === "limit") cap = input.monthlyCapCents;
    else if (input.action === "tracking") tracking = input.enabled;
    else if (input.action !== "refresh")
      return { state: null, error: "Purchases are disabled in this preview." };
    return {
      state: {
        status: "ready",
        monthlyCapCents: cap,
        tracking,
        renewal: {
          currentCents: 37500,
          nextCents,
          maxAdBudgetCents: 250000,
          roundsUpToDollar: true,
          planCents: 50000,
          renewsAt: "2027-01-03T12:00:00Z",
        },
        funding: {
          balanceCents: 32500,
          availableCents: 30000,
          reservedCents: 2500,
          spendCents: 5000,
          updatedAt: "2026-12-18T10:00:00Z",
          holdReason: null,
        },
      },
      error: null,
    };
  };
}
