import { cmoJargonIn } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import { CMO_NATURAL_WRITING, CMO_REPLY_GUIDANCE } from "../cmo-texts.js";
import { SOKO_BOT_CAPABILITIES } from "../policy.js";
import {
  CMO_EMAIL_REPLIES,
  CMO_EMAIL_REPLIES_SKILL,
} from "../versions/cmo-email-replies-skill.js";
import { SHARED_MEMBER_ASKER_RULE } from "../versions/cmo-v33.js";
import {
  applyVersionCapabilities,
  CMO_SOKO_BOT_VERSION_ID,
  CMO_SOKO_BOT_VERSION_IDS,
  composeSystemPrompt,
  composeTurnPreamble,
  DEFAULT_SOKO_BOT_VERSION_ID,
  getSokoBotVersion,
} from "../versions/index.js";
import { versionIntegrityProblems } from "./support/integrity.js";

const shared = { name: "Cuso", ownerName: null, shared: true };
const CUSO_FORBIDDEN_WORDS =
  /Sokosumi|Soko Bot|Project Social|Newsletter UI|Ads page|Content Studio|\bDrive\b|preview_result/;

describe("cmo-v38", () => {
  const cmoV37 = getSokoBotVersion("cmo-v37");
  const cmoV38 = getSokoBotVersion("cmo-v38");

  it("gives scheduled and requested replies the same writing rules before any skill loads", () => {
    for (const occasion of ["daily", "chat", "email", "production"] as const) {
      const prompt = composeSystemPrompt(cmoV38, shared, {
        clientTurnId: null,
        occasions: [occasion],
      });
      expect(prompt).toContain(CMO_NATURAL_WRITING);
      expect(prompt).toContain(CMO_REPLY_GUIDANCE);
    }
    const personal = composeSystemPrompt(
      getSokoBotVersion(DEFAULT_SOKO_BOT_VERSION_ID),
    );
    expect(personal).not.toContain(CMO_NATURAL_WRITING);
    expect(personal).not.toContain(CMO_REPLY_GUIDANCE);
  });

  it("keeps cmo-v38 intact and frozen with editorialSocialV38 enabled and cmo-v37 untouched after cmo-v42 becomes default", () => {
    expect(DEFAULT_SOKO_BOT_VERSION_ID).toBe("v42");
    expect(CMO_SOKO_BOT_VERSION_ID).toBe("cmo-v42");
    expect(CMO_SOKO_BOT_VERSION_IDS).toContain("cmo-v38");
    expect(cmoV38.id).toBe("cmo-v38");
    expect(cmoV38.profile).toBe("cmo");
    expect(cmoV38.texts).toBe("cmo");
    expect(cmoV38.singlePassSocialPosts).toBe(true);
    expect(cmoV38.editorialSocialV38).toBe(true);
    expect(cmoV37.editorialSocialV38).toBeUndefined();
    expect(cmoV38.strongModel).toBe("openai/gpt-6.2-sol");
    expect(cmoV38.outcomeMeasurement).toBe(true);
    expect(cmoV38.model).toBe(cmoV37.model);
    expect(cmoV38.systemPrompt).toBe(cmoV37.systemPrompt);
    expect(cmoV38.systemPrompt).toContain(SHARED_MEMBER_ASKER_RULE);
    expect(cmoV38.skills).toEqual(cmoV37.skills);
    expect(cmoV38.skills).toContain(CMO_EMAIL_REPLIES_SKILL);
    expect(cmoV38.capabilities).toEqual(cmoV37.capabilities);
    expect(cmoV38.capabilities).toContain("generate_edited_video");

    for (const line of [
      cmoV38.name,
      cmoV38.summary,
      cmoV38.releaseNote,
      ...(cmoV38.whatsNew ?? []),
    ]) {
      expect(line, line).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
      expect(line, line).not.toMatch(CUSO_FORBIDDEN_WORDS);
    }
    for (const line of cmoV38.whatsNew ?? []) {
      expect(cmoJargonIn(line), line).toEqual([]);
      expect(line.length, line).toBeLessThanOrEqual(100);
    }
  });

  it("passes version integrity checks and enforces CMO + strongModel for editorialSocialV38", () => {
    const v38Tools = applyVersionCapabilities(cmoV38, SOKO_BOT_CAPABILITIES);
    expect(v38Tools).toContain("generate_edited_video");
    expect(versionIntegrityProblems(cmoV38, v38Tools)).toEqual([]);

    const personal = getSokoBotVersion("v36");
    expect(
      versionIntegrityProblems(
        { ...personal, editorialSocialV38: true },
        applyVersionCapabilities(personal, SOKO_BOT_CAPABILITIES),
      ),
    ).toContain("editorialSocialV38 is only supported on CMO versions");

    const cmoNoStrong = getSokoBotVersion("cmo-v9");
    expect(
      versionIntegrityProblems(
        { ...cmoNoStrong, editorialSocialV38: true },
        applyVersionCapabilities(cmoNoStrong, SOKO_BOT_CAPABILITIES),
      ),
    ).toContain("editorialSocialV38 requires strongModel");
  });

  it("stays cache-invariant and preloads the email reply skill only on email turns", () => {
    const promptChat = composeSystemPrompt(cmoV38, shared, {
      clientTurnId: null,
      occasions: ["chat"],
    });
    const promptEmail = composeSystemPrompt(cmoV38, shared, {
      clientTurnId: null,
      occasions: ["chat", "email"],
    });
    expect(promptChat).toBe(promptEmail);
    expect(promptChat).toContain(SHARED_MEMBER_ASKER_RULE);

    const chatPreamble = composeTurnPreamble(cmoV38, shared, {
      clientTurnId: null,
      occasions: ["chat"],
    });
    const emailPreamble = composeTurnPreamble(cmoV38, shared, {
      clientTurnId: null,
      occasions: ["chat", "email"],
    });
    expect(chatPreamble).not.toContain(CMO_EMAIL_REPLIES.content.trim());
    expect(emailPreamble).toContain(CMO_EMAIL_REPLIES.content.trim());
  });
});
