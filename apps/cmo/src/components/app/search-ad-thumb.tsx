import type { CmoOverview } from "@sokosumi/core-client";
import type { AdEntry } from "../../lib/ads";
import { BusinessMark, businessDisplayName } from "../business-mark";

/** One possible combination. Google chooses the assets at serving time. */
export function SearchAdThumb({
  overview,
  ad,
}: {
  overview: CmoOverview;
  ad: NonNullable<AdEntry["searchAd"]>;
}) {
  const host = URL.parse(ad.finalUrl)?.hostname;
  return (
    <span className="cal-thumb cal-search-ad">
      <span className="cal-ad-source">
        <BusinessMark overview={overview} size={28} />
        <span>
          <b>Sponsored</b> · {businessDisplayName(overview)}
        </span>
        {host ? (
          <span>{[host, ad.path1, ad.path2].filter(Boolean).join(" › ")}</span>
        ) : null}
      </span>
      <span className="cal-ad-headline">
        {ad.headlines.slice(0, 2).join(" | ")}
      </span>
      <span className="cal-ad-description">{ad.descriptions[0]}</span>
    </span>
  );
}
