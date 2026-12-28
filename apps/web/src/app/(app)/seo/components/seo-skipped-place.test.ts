import { expect, it } from "vitest";
import { seoSkippedPlace } from "./seo-promotion-places-model";

it("reads a banned place out of the bot's note, whatever the sentence ends with", () => {
  const head =
    "discussions.apple.com is in 35 of 116 sets of Google results, but its terms ban promotion (https://discussions.apple.com/terms)";
  const place = {
    name: "discussions.apple.com",
    seen: 35,
    total: 116,
    terms: "https://discussions.apple.com/terms",
  };
  expect(seoSkippedPlace(`${head}, so it is no place to promote.`)).toEqual(
    place,
  );
  expect(
    seoSkippedPlace(`${head}, so direct promotion is not recommended.`),
  ).toEqual(place);
  // Any other note stays a sentence.
  expect(seoSkippedPlace("the time limit left no room")).toBeNull();
});
