import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  CMO_MCP_INSTRUCTIONS,
  CMO_MCP_SKILLS,
  getCmoMcpSkillCatalog,
  readCmoMcpSkills,
  skillDigest,
} from "./skills";

describe("CMO MCP SEP-2640 skills catalog", () => {
  it("loads all 8 canonical skills cleanly under SEP-2640 strict validation", async () => {
    const catalog = await getCmoMcpSkillCatalog();

    expect(catalog.entries).toHaveLength(CMO_MCP_SKILLS.length);
    expect(catalog.entries).toHaveLength(8);
    expect(catalog.entries.map((entry) => entry.uri)).toEqual([
      "skill://cuso/channels-and-billing/SKILL.md",
      "skill://cuso/chat-and-async/SKILL.md",
      "skill://cuso/competitors-and-seo/SKILL.md",
      "skill://cuso/daily-operations/SKILL.md",
      "skill://cuso/launch-video/SKILL.md",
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
      expect(entry?.resources).toEqual([
        expect.objectContaining({
          uri: `skill://cuso/${skill.slug}/SKILL.md`,
          digest: skillDigest(skill.markdown),
        }),
      ]);
    }
  });

  it("supports cuso_skills_read listing and single-skill lookup", () => {
    const list = readCmoMcpSkills();
    expect(list && "skills" in list ? list.skills : []).toHaveLength(
      CMO_MCP_SKILLS.length,
    );

    for (const slug of [
      "onboarding",
      "trend-radar",
      "competitors-and-seo",
      "launch-video",
    ]) {
      const skill = readCmoMcpSkills(slug);
      expect(skill).toMatchObject({
        slug,
        uri: `skill://cuso/${slug}/SKILL.md`,
        digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      });
    }
    expect(readCmoMcpSkills("nonexistent")).toBeNull();
  });

  it("contains zero Sokosumi branding, sparkles, or em/en dashes across instructions, bundled skills, and CLI companion skill", () => {
    const companionSkill = readFileSync(
      resolve(process.cwd(), "../../apps/cli/skills/cuso/SKILL.md"),
      "utf8",
    );
    const corpus = [
      CMO_MCP_INSTRUCTIONS,
      ...CMO_MCP_SKILLS.map((skill) => skill.markdown),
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
