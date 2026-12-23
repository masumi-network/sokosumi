import { describe, expect, it } from "vitest";
import { CMO_NATURAL_WRITING } from "../cmo-texts.js";
import {
  cmoWritingSkills,
  composeSystemPrompt,
  getSokoBotVersion,
  NATURAL_VOICE_WRITING_SKILL,
  renderWritingSkill,
  WRITING_SKILLS,
  writingSkillsBrief,
  writingSkillsForChannels,
} from "../index.js";

const shared = { name: "Cuso", ownerName: null, shared: true };
/** Every Cuso turn carries these lines: keep them short. */
const ALWAYS_ON_BUDGET_CHARS = 1_100;

describe("natural-voice writing skill", () => {
  it("is the one source of the lines every Cuso prompt carries", () => {
    expect(CMO_NATURAL_WRITING).toBe(
      NATURAL_VOICE_WRITING_SKILL.checklist.map((item) => item.rule).join("\n"),
    );
    expect(CMO_NATURAL_WRITING.length).toBeLessThanOrEqual(
      ALWAYS_ON_BUDGET_CHARS,
    );
    expect(CMO_NATURAL_WRITING).toContain(
      '"you can", not "this enables you to"',
    );
  });

  it("reaches chat, daily (comment replies) and production turns of the released Cuso and cmo-v41", () => {
    for (const id of ["cmo-v41", "cmo-v42", "cmo-v43", "cmo-v46"]) {
      for (const occasion of ["chat", "daily", "production"] as const) {
        const prompt = composeSystemPrompt(getSokoBotVersion(id), shared, {
          clientTurnId: null,
          occasions: [occasion],
        });
        expect(prompt).toContain(CMO_NATURAL_WRITING);
        expect(prompt).not.toContain(NATURAL_VOICE_WRITING_SKILL.content);
      }
    }
  });

  it("is listed for on-demand reading and never pasted whole into a channel brief", () => {
    for (const id of ["cmo-v41", "cmo-v42", "cmo-v43", "cmo-v46"])
      expect(
        cmoWritingSkills(getSokoBotVersion(id).skills).map((skill) => skill.id),
      ).toContain("natural-voice");
    expect(WRITING_SKILLS).toContain(NATURAL_VOICE_WRITING_SKILL);
    expect(NATURAL_VOICE_WRITING_SKILL.channels).toEqual([]);
    const everyChannel = ["linkedin", "x", "instagram", "newsletter", "seo"];
    expect(
      writingSkillsForChannels(everyChannel).map((skill) => skill.id),
    ).not.toContain("natural-voice");
    expect(writingSkillsBrief(everyChannel)).not.toContain("# Natural voice");
  });

  it("sends long copy to the full skill", () => {
    for (const id of ["newsletter", "seo"])
      expect(
        WRITING_SKILLS.find((skill) => skill.id === id)?.content,
      ).toContain("Read natural-voice first");
    const full = renderWritingSkill(NATURAL_VOICE_WRITING_SKILL);
    expect(full).toContain("## Longer copy");
    expect(full).toContain("## Sound like them");
    expect(full).toContain(
      "Write a shorter version that keeps every useful idea",
    );
  });
});
