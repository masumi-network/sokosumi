import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { fixtureActions } from "../app/design-system/app/fixture-app";
import { pageContext } from "../lib/page-context";
import { cmoOverview } from "../test-fixtures/cmo";
import { AdsPage } from "./app/ads-page";
import { PhoneFeeds } from "./phone-feeds";

// META_ADS_OFFERED is off: nothing here may tell the owner to connect or ask for Meta ads.

function strategyOf(overview: ReturnType<typeof cmoOverview>) {
  if (!overview.strategy) throw new Error("The fixture has a strategy");
  return overview.strategy;
}

it("draws no stored Meta ads proposal", () => {
  const overview = cmoOverview();
  const html = renderToStaticMarkup(
    <PhoneFeeds
      overview={overview}
      strategy={{
        ...strategyOf(overview),
        calendar: [],
        proposals: [
          { channel: "meta_ads", what: "Feed ads", perMonth: 4, why: "Reach" },
        ],
      }}
    />,
  );
  expect(html).not.toContain("Meta");
});

it("does not send the owner to connect Meta for a stored piece", () => {
  const overview = cmoOverview({ adProviders: [] });
  const html = renderToStaticMarkup(
    <PhoneFeeds
      overview={overview}
      strategy={{
        ...strategyOf(overview),
        proposals: [],
        calendar: [
          {
            id: "m",
            date: "2026-11-06",
            channel: "meta_ads",
            format: "image_ad",
            title: "Ad",
            status: "draft",
          },
        ],
      }}
    />,
  );
  expect(html).toContain("Meta ads are not available yet");
  expect(html).not.toContain("in Channels to launch");
});

it("does not ask for a Meta ad or mention paying Meta on the Ads page", () => {
  const overview = cmoOverview({ adProviders: [] });
  const html = renderToStaticMarkup(
    <AdsPage
      overview={overview}
      actions={fixtureActions}
      setAdBudget={fixtureActions.setAdBudget}
      onChange={() => {}}
      openEntry={() => {}}
      openView={() => {}}
    />,
  );
  expect(html).not.toContain("Meta");
});

it("does not tell Cuso the Ads page holds Meta drafts", () => {
  expect(JSON.stringify(pageContext("ads"))).not.toContain("Meta");
});
