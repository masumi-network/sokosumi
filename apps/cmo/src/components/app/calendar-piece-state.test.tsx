import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PieceState } from "./calendar-piece";

function text(notSent: string, why = false): string {
  return renderToStaticMarkup(
    <PieceState status="scheduled" notSent={notSent} why={why} />,
  )
    .replace(/<[^>]+>/g, "")
    .replaceAll("&#x27;", "'");
}

describe("PieceState for a held post", () => {
  it("says a post waits for the paid plan", () => {
    const reason = "Paused until your CMO plan is paid.";
    expect(text(reason)).toContain("Paused until your plan is paid");
    expect(text(reason, true)).toContain(reason);
    expect(text(reason)).not.toContain("Retrying");
  });

  it("says a YouTube post waits for the daily reset", () => {
    const reason =
      "YouTube's daily upload limit is reached; this goes out after it resets.";
    expect(text(reason)).toContain("Waiting for YouTube's daily reset");
    expect(text(reason, true)).toContain(reason);
    expect(text(reason)).not.toContain("Retrying");
  });

  it("keeps the reconnect wait", () => {
    expect(
      text(
        "X needs reconnecting in Channels. This post goes out after you reconnect.",
      ),
    ).toContain("Waiting for a reconnect");
  });
});
