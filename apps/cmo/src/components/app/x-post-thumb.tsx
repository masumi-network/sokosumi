import type { CmoOverview } from "@sokosumi/core-client";
import { BusinessMark, businessDisplayName, handleOf } from "../business-mark";
import { ChannelIcon } from "../channel-icon";

/**
 * A post on X as its timeline shows it, in a card's lead box: the business's
 * mark on the left, and beside it the name and handle, the opening words,
 * then its picture if it has one.
 */
export function XPostThumb({
  overview,
  words,
  picture,
}: {
  overview: CmoOverview;
  words: string;
  picture: string | null;
}) {
  return (
    <span
      className={
        picture ? "cal-thumb x-post x-post-picture" : "cal-thumb x-post"
      }
    >
      <span className="x-post-mark">
        <BusinessMark overview={overview} size={32} />
      </span>
      <span className="x-post-head">
        <span className="x-post-who">
          <b>{businessDisplayName(overview)}</b>
          <span>@{handleOf(overview, "x")}</span>
        </span>
        <ChannelIcon channel="x" size={13} />
      </span>
      <span className="x-post-text">{words}</span>
      {picture ? (
        <img className="x-post-img" src={picture} alt="" loading="lazy" />
      ) : null}
    </span>
  );
}
