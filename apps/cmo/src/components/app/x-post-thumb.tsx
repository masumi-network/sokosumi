import type { CmoOverview } from "@sokosumi/core-client";
import { BusinessMark, businessDisplayName, handleOf } from "../business-mark";
import { ChannelIcon } from "../channel-icon";

/**
 * A post on X as its timeline shows it, in a card's lead box: the business's
 * mark on the left, and beside it the name and handle, the opening words,
 * then its picture if it has one.
 *
 * LinkedIn and Facebook lay a post out as their feeds do: the mark beside
 * the name and the page under it, the words across the full width, and the
 * picture from edge to edge.
 */
export function XPostThumb({
  overview,
  network = "x",
  words,
  picture,
}: {
  overview: CmoOverview;
  network?: "x" | "linkedin" | "facebook";
  words: string;
  picture: string | null;
}) {
  const feed = network !== "x";
  return (
    <span
      className={`cal-thumb x-post${picture ? " x-post-picture" : ""}${
        feed ? ` post-feed post-${network}` : ""
      }`}
    >
      <span className="x-post-mark">
        <BusinessMark overview={overview} size={32} />
      </span>
      <span className="x-post-head">
        <span className="x-post-who">
          <b>{businessDisplayName(overview)}</b>
          <span>
            {feed ? "" : "@"}
            {handleOf(overview, network)}
          </span>
        </span>
        <ChannelIcon channel={network} size={13} />
      </span>
      <span className="x-post-text">{words}</span>
      {picture ? (
        <img className="x-post-img" src={picture} alt="" loading="lazy" />
      ) : null}
    </span>
  );
}
