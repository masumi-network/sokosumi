import { cmoJargonIn } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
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

describe("cmo-v37", () => {
  const cmoV36 = getSokoBotVersion("cmo-v36");
  const cmoV37 = getSokoBotVersion("cmo-v37");

  it("promotes cmo-v37 as the live CMO hire default with single-pass buyer-decision writing and strong model", () => {
    expect(DEFAULT_SOKO_BOT_VERSION_ID).toBe("v42");
    expect(CMO_SOKO_BOT_VERSION_ID).toBe("cmo-v37");
    expect(CMO_SOKO_BOT_VERSION_IDS).toContain("cmo-v37");
    expect(cmoV37.id).toBe("cmo-v37");
    expect(cmoV37.profile).toBe("cmo");
    expect(cmoV37.texts).toBe("cmo");
    expect(cmoV37.singlePassSocialPosts).toBe(true);
    expect(cmoV37.strongModel).toBe("openai/gpt-6.2-sol");
    expect(cmoV37.outcomeMeasurement).toBe(true);
    expect(cmoV37.model).toBe(cmoV36.model);
    expect(cmoV37.systemPrompt).toBe(cmoV36.systemPrompt);
    expect(cmoV37.systemPrompt).toContain(SHARED_MEMBER_ASKER_RULE);
    expect(cmoV37.skills).toEqual(cmoV36.skills);
    expect(cmoV37.skills).toContain(CMO_EMAIL_REPLIES_SKILL);
    expect(cmoV37.capabilities).toEqual(cmoV36.capabilities);
    expect(cmoV37.capabilities).toContain("generate_edited_video");

    for (const line of [
      cmoV37.name,
      cmoV37.summary,
      cmoV37.releaseNote,
      ...(cmoV37.whatsNew ?? []),
    ]) {
      expect(line, line).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
      expect(line, line).not.toMatch(CUSO_FORBIDDEN_WORDS);
    }
    for (const line of cmoV37.whatsNew ?? []) {
      expect(cmoJargonIn(line), line).toEqual([]);
      expect(line.length, line).toBeLessThanOrEqual(100);
    }
  });

  it("enables singlePassSocialPosts without mutating frozen cmo-v36 and passes integrity checks", () => {
    expect(cmoV36.singlePassSocialPosts).toBeUndefined();
    expect(cmoV37.singlePassSocialPosts).toBe(true);

    const v37Tools = applyVersionCapabilities(cmoV37, SOKO_BOT_CAPABILITIES);
    expect(v37Tools).toContain("generate_edited_video");
    expect(versionIntegrityProblems(cmoV37, v37Tools)).toEqual([]);
  });

  it("stays cache-invariant and preloads the email reply skill only on email turns", () => {
    const promptChat = composeSystemPrompt(cmoV37, shared, {
      clientTurnId: null,
      occasions: ["chat"],
    });
    const promptEmail = composeSystemPrompt(cmoV37, shared, {
      clientTurnId: null,
      occasions: ["chat", "email"],
    });
    expect(promptChat).toBe(promptEmail);
    expect(promptChat).toContain(SHARED_MEMBER_ASKER_RULE);

    const chatPreamble = composeTurnPreamble(cmoV37, shared, {
      clientTurnId: null,
      occasions: ["chat"],
    });
    const emailPreamble = composeTurnPreamble(cmoV37, shared, {
      clientTurnId: null,
      occasions: ["chat", "email"],
    });
    expect(chatPreamble).not.toContain(CMO_EMAIL_REPLIES.content.trim());
    expect(emailPreamble).toContain(CMO_EMAIL_REPLIES.content.trim());
  });
});
