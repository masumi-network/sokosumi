import { describe, expect, it } from "vitest";
import { cmoLanguageCode, cmoRequestedLanguage } from "./cmo-strategy-language";

const site =
  "The website is written in German: set contentLanguage to German, the language its customers read, unless the owner asked for another.";

describe("content language instructions", () => {
  it("resolves speech codes or leaves detection to the speech service", () => {
    expect(cmoLanguageCode("Deutsch")).toBe("de");
    expect(cmoLanguageCode("German")).toBe("de");
    expect(cmoLanguageCode("pt-BR")).toBe("pt");
    expect(cmoLanguageCode("Unrecognized language")).toBeUndefined();
  });

  it.each([
    "Use polish on the landing page copy",
    "Use polish",
    "Write in polish.",
    "Use German engineering as our main proof",
    "Use Italian leather for product shots",
    "Switch to Greek yogurt recipes",
    "Create social posts in German cities",
    "Use English Tea Co.",
    "Use French-language courses as proof",
    "Schreibe über Reisen auf Deutschkursen",
    site,
  ])("keeps %s out of the hard language check", (text) => {
    expect(cmoRequestedLanguage(text)).toBeUndefined();
  });

  it.each([
    ["All marketing should be English.", "English"],
    ["All marketing copy should be Spanish.", "Spanish"],
    ["Use English as the content language.", "English"],
    [`${site} Write in French.`, "French"],
    ["All posts should be Spanish", "Spanish"],
    ["All copy should be in French.", "French"],
    ["Use English for all social posts.", "English"],
    ["Switch to Polish.", "Polish"],
    ["Use the polish language.", "Polish"],
    ["Bitte schreibe die Beiträge auf Deutsch.", "German"],
    ["Alle Beiträge auf Englisch, bitte.", "English"],
    ["Auf Deutsch.", "German"],
    ["Publish in Spanish.", "Spanish"],
  ])(
    "honors %s over the site default in either order",
    (instruction, language) => {
      expect(cmoRequestedLanguage([site, instruction].join("\n"))).toBe(
        language,
      );
      expect(cmoRequestedLanguage([instruction, site].join("\n"))).toBe(
        language,
      );
    },
  );
});
