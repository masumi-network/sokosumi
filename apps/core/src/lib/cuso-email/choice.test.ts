import { describe, expect, it } from "vitest";

import { businessChoices, businessLabel, pickBusiness } from "./choice";

const harbor = {
  sokoBotId: "bot-harbor",
  businessName: "Harbor Bikes",
  organizationName: "Harbor Bikes GmbH",
  websiteUrl: "https://www.harborbikes.com/",
  createdAt: new Date("2026-11-01T00:00:00Z"),
};
const acme = {
  sokoBotId: "bot-acme",
  businessName: "Acme",
  organizationName: "Acme Inc.",
  websiteUrl: "https://acme.com",
  createdAt: new Date("2026-12-01T00:00:00Z"),
};

describe("businessChoices", () => {
  it("numbers the oldest Cuso first, so a new hire adds to the end", () => {
    expect(businessChoices([acme, harbor])).toEqual([harbor, acme]);
  });
});

describe("businessLabel", () => {
  it("names the business and its site", () => {
    expect(businessLabel(harbor)).toBe("Harbor Bikes (harborbikes.com)");
    expect(businessLabel({ ...acme, websiteUrl: "" })).toBe("Acme");
  });
});

describe("pickBusiness", () => {
  const choices = [harbor, acme];

  it.each([
    ["2", acme],
    ["2.", acme],
    ["#1", harbor],
    ["  1 \n\nthanks", harbor],
    ["acme", acme],
    ["Harbor Bikes GmbH", harbor],
    ["harborbikes.com", harbor],
    ["Acme!", acme],
  ])("reads %j", (answer, expected) => {
    expect(pickBusiness(answer, choices)).toBe(expected);
  });

  it.each([["3"], ["0"], ["the bike shop"], ["It's about Acme"], [""]])(
    "never guesses from %j",
    (answer) => {
      expect(pickBusiness(answer, choices)).toBeNull();
    },
  );

  it("refuses a name two businesses share", () => {
    const twin = { ...acme, sokoBotId: "bot-acme-2", websiteUrl: "" };
    expect(pickBusiness("Acme", [harbor, acme, twin])).toBeNull();
  });
});
