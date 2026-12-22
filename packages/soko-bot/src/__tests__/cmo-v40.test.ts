import { describe, expect, it } from "vitest";
import { CMO_RECOVERY_EMAILS_SKILL } from "../versions/cmo-recovery-emails-skill.js";
import { cmoWritesRecoveryEmails } from "../versions/cmo-v40.js";
import {
  applyVersionCapabilities,
  CMO_SOKO_BOT_VERSION_ID,
  CMO_SOKO_BOT_VERSION_IDS,
  getSokoBotSkillForVersion,
  getSokoBotVersion,
} from "../versions/index.js";
import { splitSkillsForTurn } from "../versions/skill-index.js";

describe("cmo-v40", () => {
  const cmoV39 = getSokoBotVersion("cmo-v39");
  const cmoV40 = getSokoBotVersion("cmo-v40");

  it("preserves the recovery emails added in cmo-v40 after cmo-v42 becomes default", () => {
    expect(CMO_SOKO_BOT_VERSION_IDS).toContain("cmo-v40");
    expect(CMO_SOKO_BOT_VERSION_ID).toBe("cmo-v45");
    expect(cmoV40.profile).toBe("cmo");
    expect(cmoV40.skills).toEqual([
      ...cmoV39.skills,
      CMO_RECOVERY_EMAILS_SKILL,
    ]);
    expect(cmoWritesRecoveryEmails(cmoV40)).toBe(true);
    expect(cmoWritesRecoveryEmails(cmoV39)).toBe(false);
  });

  it("offers write_owner_email only to cmo-v40, and only when the turn lists it", () => {
    expect(applyVersionCapabilities(cmoV40, ["write_owner_email"])).toContain(
      "write_owner_email",
    );
    expect(
      applyVersionCapabilities(cmoV39, ["write_owner_email"]),
    ).not.toContain("write_owner_email");
    expect(
      applyVersionCapabilities(cmoV40, ["list_social_posts"]),
    ).not.toContain("write_owner_email");
  });

  it("preloads the recovery skill on a recovery turn only", () => {
    expect(
      splitSkillsForTurn(cmoV40, ["event", "email", "recovery"]).preloaded,
    ).toContain(CMO_RECOVERY_EMAILS_SKILL);
    expect(
      splitSkillsForTurn(cmoV40, ["chat", "email"]).preloaded,
    ).not.toContain(CMO_RECOVERY_EMAILS_SKILL);
  });

  it("writes in CMO's words: no Sokosumi, no em dash, no link of its own", () => {
    const { content } = getSokoBotSkillForVersion(
      CMO_RECOVERY_EMAILS_SKILL,
      cmoV40,
    );
    expect(content).not.toMatch(/sokosumi/i);
    expect(content).not.toContain("—");
    expect(content).not.toMatch(/https?:\/\//);
    expect(content).toContain("write_owner_email");
    // The brief has no name; a name from the chat greeted the wrong person.
    expect(content).toContain(
      'Open with a plain greeting in the founder\'s language ("Hi," in English) and no name',
    );
  });
});
