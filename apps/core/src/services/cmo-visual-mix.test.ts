import {
  type CmoCalendarEntry,
  socialPostPlanningSchema,
} from "@sokosumi/soko-bot";
import { expect, it } from "vitest";
import {
  chooseFeedImage,
  editorialScene,
  feedImageDirection,
  planFeedImages,
} from "./cmo-visual-mix";

const entry: CmoCalendarEntry = {
  id: "a",
  title: "Desk",
  date: "2026-12-01",
  channel: "x",
  format: "image",
  status: "draft",
};
const input = {
  purpose: "story",
  headline: "A day at work",
  slideHeadlines: null,
  visualFileIds: [],
  brandPictures: [
    { fileId: "site", kind: "page", alt: "Home" },
    { fileId: "feature", kind: "section", alt: "Details" },
    { fileId: "portrait", kind: "photo", alt: "The maker" },
  ] as const,
};

it("plans from the available product media and the actual carousel format", () => {
  expect(
    feedImageDirection("photo", { ...entry, approach: "product-led" }, true),
  ).toContain("matching brand photo ID");
  expect(
    feedImageDirection("photo", { ...entry, format: "carousel" }, true),
  ).toContain("outline each slide");
  expect(feedImageDirection("card", entry, false)).not.toContain("photo ID");
  const multiImage = feedImageDirection(
    "photo",
    { ...entry, format: "images" },
    true,
    { carousel: true },
  );
  expect(multiImage).toContain("slideHeadlines");
  expect(multiImage).toContain("slides");
});
it("rotates photographic viewpoints even across single-post writer calls", () => {
  const directions = [0, 1, 2].map((photoIndex) =>
    feedImageDirection("photo", entry, false, { photoIndex }),
  );
  expect(new Set(directions).size).toBe(3);
  expect(feedImageDirection("photo", entry, false, { photoIndex: 3 })).toBe(
    directions[0],
  );
});
it("keeps panel structure out of the conversational caption", () => {
  const direction = feedImageDirection("card", entry, false);
  expect(direction).toContain("feedCopy");
  expect(direction).not.toContain("separate lines of the draft");
  const photo = feedImageDirection("photo", entry, false);
  expect(photo).toContain("headline");
  expect(photo).toContain("working environment");
  expect(photo).toContain("feedCopy");
});
it("keeps a balanced schedule per feed across out-of-order chunks and skips humor", () => {
  const pictures = ["x", "linkedin", "instagram", "facebook"].flatMap(
    (channel) =>
      Array.from({ length: 6 }, (_, i) => ({
        ...entry,
        channel,
        id: channel + i,
      })),
  );
  const plan = planFeedImages([
    ...pictures.reverse(),
    { ...entry, angle: "industry_humor" },
    { ...entry, id: "b", status: "skipped" },
  ]);
  expect(plan.size).toBe(24);
  for (const channel of ["x", "linkedin", "instagram", "facebook"]) {
    expect(Array.from({ length: 6 }, (_, i) => plan.get(channel + i))).toEqual([
      "photo",
      "template",
      "card",
      "template",
      "photo",
      "card",
    ]);
  }
});
it("persists the chosen treatment across planning reads", () => {
  expect(
    socialPostPlanningSchema.parse({ ...entry, imageTreatment: "card" })
      .imageTreatment,
  ).toBe("card");
});
it("uses a card for one named page or section with its own short headline", () => {
  const product = { ...input, purpose: "product", visualFileIds: ["site"] };
  for (const fileId of ["site", "feature"]) {
    expect(
      chooseFeedImage(
        "template",
        { ...product, visualFileIds: [fileId] },
        "image",
        0,
      ),
    ).toBe("card");
  }
  for (const changes of [
    { visualFileIds: ["site", "feature"] },
    { visualFileIds: ["portrait"] },
    { visualFileIds: ["unknown"] },
    { visualFileIds: [] },
    { headline: " " },
    { headline: "x".repeat(61) },
  ]) {
    expect(
      chooseFeedImage("card", { ...product, ...changes }, "image", 0),
    ).toBe("template");
  }
  expect(
    chooseFeedImage(
      "card",
      { ...product, slideHeadlines: ["First", "Last"] },
      "carousel",
      2,
    ),
  ).toBe("template");
});
it("gives explicit references and incomplete slides precedence over the mix", () => {
  expect(
    chooseFeedImage("photo", { ...input, visualFileIds: ["file"] }, "image", 0),
  ).toBe("template");
  expect(
    chooseFeedImage(
      "card",
      { ...input, slideHeadlines: ["One"] },
      "carousel",
      2,
    ),
  ).toBe("template");
  expect(
    chooseFeedImage(
      "photo",
      { ...input, slideHeadlines: ["One", "Two"] },
      "carousel",
      2,
    ),
  ).toBe("card");
  expect(chooseFeedImage("photo", { ...input, headline: "" }, "image", 0)).toBe(
    "template",
  );
});
it("matches purpose and keeps copy out of the documentary brief", () => {
  for (const purpose of ["data", "comparison"])
    expect(chooseFeedImage("photo", { ...input, purpose }, "image", 0)).toBe(
      "card",
    );
  expect(
    chooseFeedImage("template", { ...input, purpose: "people" }, "image", 0),
  ).toBe("photo");
  const prompt = editorialScene("A baker weighs flour.");
  expect(prompt).toContain("A baker weighs flour.");
  expect(prompt).toContain("Turn screens away");
  expect(prompt).toContain("lower third");
  expect(prompt).toContain("anatomically");
  expect(prompt).toContain("No text");
  expect(prompt).not.toContain(input.headline);
});
