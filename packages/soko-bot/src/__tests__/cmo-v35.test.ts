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
  sokoBotToolDescription,
} from "../versions/index.js";
import { versionIntegrityProblems } from "./support/integrity.js";

const shared = { name: "Cuso", ownerName: null, shared: true };
const CUSO_FORBIDDEN_WORDS =
  /Sokosumi|Soko Bot|Project Social|Newsletter UI|Ads page|Content Studio|\bDrive\b|preview_result/;

describe("cmo-v35", () => {
  const cmoV34 = getSokoBotVersion("cmo-v34");
  const cmoV35 = getSokoBotVersion("cmo-v35");

  it("stays frozen after cmo-v38 becomes the live CMO hire default with shared-room, email, and edited-video capabilities", () => {
    expect(DEFAULT_SOKO_BOT_VERSION_ID).toBe("v42");
    expect(CMO_SOKO_BOT_VERSION_ID).toBe("cmo-v45");
    expect(CMO_SOKO_BOT_VERSION_IDS).toContain("cmo-v35");
    expect(cmoV35.id).toBe("cmo-v35");
    expect(cmoV35.profile).toBe("cmo");
    expect(cmoV35.texts).toBe("cmo");
    expect(cmoV35.model).toBe(cmoV34.model);
    expect(cmoV35.systemPrompt).toBe(cmoV34.systemPrompt);
    expect(cmoV35.systemPrompt).toContain(SHARED_MEMBER_ASKER_RULE);
    expect(cmoV35.skills).toEqual(cmoV34.skills);
    expect(cmoV35.skills).toContain(CMO_EMAIL_REPLIES_SKILL);
    expect(cmoV35.capabilities).toEqual([
      ...(cmoV34.capabilities ?? []),
      "generate_edited_video",
    ]);

    for (const line of [
      cmoV35.name,
      cmoV35.summary,
      cmoV35.releaseNote,
      ...(cmoV35.whatsNew ?? []),
    ]) {
      expect(line, line).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
      expect(line, line).not.toMatch(CUSO_FORBIDDEN_WORDS);
    }
    for (const line of cmoV35.whatsNew ?? []) {
      expect(cmoJargonIn(line), line).toEqual([]);
      expect(line.length, line).toBeLessThanOrEqual(100);
    }
  });

  it("offers generate_edited_video on cmo-v35 without mutating frozen cmo-v34", () => {
    const v34Tools = applyVersionCapabilities(cmoV34, SOKO_BOT_CAPABILITIES);
    const v35Tools = applyVersionCapabilities(cmoV35, SOKO_BOT_CAPABILITIES);

    expect(v34Tools).not.toContain("generate_edited_video");
    expect(v35Tools).toContain("generate_edited_video");
    expect(versionIntegrityProblems(cmoV35, v35Tools)).toEqual([]);

    expect(sokoBotToolDescription("generate_video", cmoV35)).toContain(
      "generate_edited_video",
    );
    expect(sokoBotToolDescription("get_video", cmoV35)).toContain(
      "generate_edited_video",
    );
    expect(sokoBotToolDescription("generate_video", cmoV34)).not.toContain(
      "generate_edited_video",
    );
  });

  it("stays cache-invariant and preloads the email reply skill only on email turns", () => {
    const promptChat = composeSystemPrompt(cmoV35, shared, {
      clientTurnId: null,
      occasions: ["chat"],
    });
    const promptEmail = composeSystemPrompt(cmoV35, shared, {
      clientTurnId: null,
      occasions: ["chat", "email"],
    });
    expect(promptChat).toBe(promptEmail);
    expect(promptChat).toContain(SHARED_MEMBER_ASKER_RULE);

    const chatPreamble = composeTurnPreamble(cmoV35, shared, {
      clientTurnId: null,
      occasions: ["chat"],
    });
    const emailPreamble = composeTurnPreamble(cmoV35, shared, {
      clientTurnId: null,
      occasions: ["chat", "email"],
    });
    expect(chatPreamble).not.toContain(CMO_EMAIL_REPLIES.content.trim());
    expect(emailPreamble).toContain(CMO_EMAIL_REPLIES.content.trim());
  });
});
