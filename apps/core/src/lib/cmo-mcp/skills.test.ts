import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MARKETING_COUNCIL_ADVISORS } from "@sokosumi/soko-bot";
import { describe, expect, it } from "vitest";

import {
  CMO_MCP_INSTRUCTIONS,
  CMO_MCP_SKILLS,
  getCmoMcpSkillCatalog,
  readCmoMcpSkills,
  skillDigest,
} from "./skills";

describe("CMO MCP SEP-2640 skills catalog", () => {
  it("loads all 9 canonical skills and 12 Marketing Council advisor references cleanly under SEP-2640 strict validation", async () => {
    const catalog = await getCmoMcpSkillCatalog();

    expect(catalog.entries).toHaveLength(CMO_MCP_SKILLS.length);
    expect(catalog.entries).toHaveLength(9);
    expect(catalog.entries.map((entry) => entry.uri)).toEqual([
      "skill://cuso/channels-and-billing/SKILL.md",
      "skill://cuso/chat-and-async/SKILL.md",
      "skill://cuso/competitors-and-seo/SKILL.md",
      "skill://cuso/daily-operations/SKILL.md",
      "skill://cuso/launch-video/SKILL.md",
      "skill://cuso/marketing-council/SKILL.md",
      "skill://cuso/onboarding/SKILL.md",
      "skill://cuso/strategy-and-calendar/SKILL.md",
      "skill://cuso/trend-radar/SKILL.md",
    ]);

    for (const skill of CMO_MCP_SKILLS) {
      const entry = catalog.entries.find(
        (item) => item.uri === `skill://cuso/${skill.slug}/SKILL.md`,
      );
      expect(entry).toBeDefined();
      expect(entry?.frontmatter.name).toBe(skill.slug);
      expect(entry?.frontmatter.description).toBe(skill.description);
      const expectedResources = [
        expect.objectContaining({
          uri: `skill://cuso/${skill.slug}/SKILL.md`,
          digest: skillDigest(skill.markdown),
        }),
        ...Object.entries(skill.references ?? {}).map(([path, content]) =>
          expect.objectContaining({
            uri: `skill://cuso/${skill.slug}/${path}`,
            digest: skillDigest(content),
          }),
        ),
      ];
      expect(entry?.resources).toHaveLength(expectedResources.length);
      expect(entry?.resources).toEqual(
        expect.arrayContaining(expectedResources),
      );
    }

    const councilEntry = catalog.entries.find(
      (item) => item.uri === "skill://cuso/marketing-council/SKILL.md",
    );
    expect(councilEntry?.resources).toHaveLength(
      1 + MARKETING_COUNCIL_ADVISORS.length,
    );
  });

  it("supports cuso_skills_read listing, single-skill lookup, and Marketing Council progressive advisor disclosure", () => {
    const list = readCmoMcpSkills();
    expect(list && "skills" in list ? list.skills : []).toHaveLength(
      CMO_MCP_SKILLS.length,
    );

    for (const slug of [
      "onboarding",
      "trend-radar",
      "competitors-and-seo",
      "launch-video",
      "marketing-council",
    ]) {
      const skill = readCmoMcpSkills(slug);
      expect(skill).toMatchObject({
        slug,
        uri: `skill://cuso/${slug}/SKILL.md`,
        digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      });
    }

    // Progressive disclosure: base marketing-council skill omits individual dossiers
    const councilBase = readCmoMcpSkills("marketing-council");
    expect(
      councilBase && "markdown" in councilBase ? councilBase.markdown : "",
    ).not.toContain("## Seated advisor dossiers");
    expect(
      councilBase && "references" in councilBase ? councilBase.references : [],
    ).toHaveLength(MARKETING_COUNCIL_ADVISORS.length);

    // Passing advisors appends ONLY the requested dossiers
    const councilSeated = readCmoMcpSkills("marketing-council", [
      "april-dunford",
      "rory-sutherland",
    ]);
    expect(councilSeated).toMatchObject({
      slug: "marketing-council",
      advisors: ["april-dunford", "rory-sutherland"],
      references: [
        "skill://cuso/marketing-council/references/april-dunford.md",
        "skill://cuso/marketing-council/references/rory-sutherland.md",
      ],
    });
    const seatedMarkdown =
      councilSeated && "markdown" in councilSeated
        ? councilSeated.markdown
        : "";
    expect(seatedMarkdown).toContain("## Seated advisor dossiers");
    expect(seatedMarkdown).toContain("# April Dunford");
    expect(seatedMarkdown).toContain("# Rory Sutherland");
    expect(seatedMarkdown).not.toContain("# Byron Sharp");
    expect(seatedMarkdown).not.toContain("# Seth Godin");

    // Passing advisors for any other slug fails closed
    expect(() => readCmoMcpSkills("onboarding", ["april-dunford"])).toThrow(
      /only supported when slug is 'marketing-council'/,
    );
    expect(() => readCmoMcpSkills(undefined, ["april-dunford"])).toThrow(
      /only supported when slug is 'marketing-council'/,
    );
    expect(readCmoMcpSkills("nonexistent")).toBeNull();
  });

  it("contains zero Sokosumi branding, sparkles, or em/en dashes across instructions, bundled skills, companion advisor references, and CLI companion skill", () => {
    const companionSkill = readFileSync(
      resolve(process.cwd(), "../../apps/cli/skills/cuso/SKILL.md"),
      "utf8",
    );
    const corpus = [
      CMO_MCP_INSTRUCTIONS,
      ...CMO_MCP_SKILLS.map((skill) => skill.markdown),
      ...CMO_MCP_SKILLS.flatMap((skill) =>
        Object.values(skill.references ?? {}),
      ),
      companionSkill,
    ];
    for (const text of corpus) {
      expect(text).not.toMatch(/sokosumi/i);
      expect(text).not.toMatch(/\u2728|sparkles/i);
      expect(text).not.toContain("—");
      expect(text).not.toContain("–");
    }
    expect(companionSkill).toContain("https://mcp.cmo.xyz");
  });
});
