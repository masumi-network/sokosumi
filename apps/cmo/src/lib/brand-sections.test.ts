import { describe, expect, it } from "vitest";

import {
  BRAND_GROUPS,
  BRAND_SECTIONS,
  type BrandSectionKey,
  companyUrl,
  fixPending,
  openQuestions,
} from "./brand-sections";

const companies = [
  { name: "Fathom Analytics", url: "https://usefathom.com" },
  { name: "Matomo", url: "https://matomo.org" },
  { name: "Google Analytics", url: "https://analytics.google.com" },
  { name: "Plausible Clone" },
];

describe("companyUrl", () => {
  it("links a name as written", () => {
    expect(companyUrl("matomo", companies)).toBe("https://matomo.org");
  });

  it("links a shorter or longer form of the name", () => {
    expect(companyUrl("Fathom", companies)).toBe("https://usefathom.com");
    expect(companyUrl("Google Analytics 4", companies)).toBe(
      "https://analytics.google.com",
    );
  });

  it("leaves unknown names and names without a link unlinked", () => {
    expect(companyUrl("Fath", companies)).toBeUndefined();
    expect(companyUrl("Plausible Clone", companies)).toBeUndefined();
  });
});

describe("fixPending", () => {
  const section = { headline: "Rivals", answer: "", findings: [] };
  it("is true only while a fix waits for Cuso", () => {
    expect(fixPending(undefined)).toBe(false);
    expect(fixPending(section)).toBe(false);
    expect(
      fixPending({
        ...section,
        fix: { note: "Not them", at: "", fixed: false },
      }),
    ).toBe(true);
    expect(
      fixPending({
        ...section,
        fix: { note: "Not them", at: "", fixed: true },
      }),
    ).toBe(false);
  });
});

describe("BRAND_SECTIONS and BRAND_GROUPS", () => {
  it("covers all 19 Brand Brain sections including useCases, technology, and team", () => {
    const keys = Object.keys(BRAND_SECTIONS) as BrandSectionKey[];
    expect(keys).toHaveLength(19);
    expect(keys).toContain("useCases");
    expect(keys).toContain("technology");
    expect(keys).toContain("team");

    const grouped = BRAND_GROUPS.flatMap((group) => group.keys);
    expect([...grouped].sort()).toEqual([...keys].sort());

    const questions = openQuestions({
      useCases: {
        answer: "Automates deployment workflows.",
        findings: [],
        openQuestions: ["Which vertical converts fastest?"],
      },
      technology: {
        answer: "REST and GraphQL APIs.",
        findings: [],
        openQuestions: ["Is SOC 2 Type II live?"],
      },
      team: {
        answer: "Founded by two engineers.",
        findings: [],
        openQuestions: ["Who speaks for the brand?"],
      },
    });
    expect(questions.map((entry) => entry.key)).toEqual([
      "useCases",
      "technology",
      "team",
    ]);
  });
});
