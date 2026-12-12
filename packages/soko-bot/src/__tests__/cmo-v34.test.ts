import { cmoJargonIn } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import {
  CMO_EMAIL_REPLIES,
  CMO_EMAIL_REPLIES_SKILL,
} from "../versions/cmo-email-replies-skill.js";
import {
  CMO_SOKO_BOT_VERSION_ID,
  CMO_SOKO_BOT_VERSION_IDS,
  composeSystemPrompt,
  composeTurnPreamble,
  getSokoBotVersion,
} from "../versions/index.js";
import { SKILL_INDEX } from "../versions/skill-index.js";

const shared = { name: "Cuso", ownerName: null, shared: true };

/** The words cmo-v4 keeps from Cuso (`cmo-v4.test.ts`). */
const CUSO_FORBIDDEN_WORDS =
  /Sokosumi|Soko Bot|Project Social|Newsletter UI|Ads page|Content Studio|\bDrive\b|preview_result/;

function prompt(versionId: string, occasions: string[]): string {
  const version = getSokoBotVersion(versionId);
  const turn = { clientTurnId: null, occasions };
  return `${composeSystemPrompt(version, shared, turn)}\n${composeTurnPreamble(version, shared, turn)}`;
}

describe("cmo-v34", () => {
  const cmoV33 = getSokoBotVersion("cmo-v33");
  const cmoV34 = getSokoBotVersion("cmo-v34");

  it("stays frozen after cmo-v35 becomes the hire default and only adds the email skill", () => {
    expect(CMO_SOKO_BOT_VERSION_ID).toBe("cmo-v35");
    expect(CMO_SOKO_BOT_VERSION_IDS).toContain("cmo-v34");
    expect(cmoV34.profile).toBe("cmo");
    expect(cmoV34.model).toBe(cmoV33.model);
    expect(cmoV34.systemPrompt).toBe(cmoV33.systemPrompt);
    expect(cmoV34.skills).toEqual([...cmoV33.skills, CMO_EMAIL_REPLIES_SKILL]);
    for (const line of [
      cmoV34.name,
      cmoV34.summary,
      cmoV34.releaseNote,
      ...(cmoV34.whatsNew ?? []),
    ]) {
      expect(line, line).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
      expect(line, line).not.toMatch(CUSO_FORBIDDEN_WORDS);
    }
    for (const line of cmoV34.whatsNew ?? []) {
      expect(cmoJargonIn(line), line).toEqual([]);
      expect(line.length, line).toBeLessThanOrEqual(100);
    }
  });

  it("carries the email rules in full only on a turn that came by email", () => {
    expect(SKILL_INDEX[CMO_EMAIL_REPLIES_SKILL]?.preloadOn).toEqual(["email"]);
    const chat = prompt("cmo-v34", ["chat"]);
    const email = prompt("cmo-v34", ["chat", "email"]);
    expect(chat).not.toContain(CMO_EMAIL_REPLIES.content.trim());
    expect(email).toContain(CMO_EMAIL_REPLIES.content.trim());
  });

  it("tells him the reply is an email: stands alone, app.cmo.xyz links only, no cards, approval waits", () => {
    const rules = CMO_EMAIL_REPLIES.content;
    expect(rules).toMatch(/trigger\.channel/);
    expect(rules).toMatch(/stand(?:s)? (?:on its own|alone)/i);
    expect(rules).toMatch(/https:\/\/app\.cmo\.xyz\/strategy/);
    expect(rules).toMatch(/\bcards?\b/i);
    expect(rules).toMatch(/never approves/i);
    // A waiting change reads as a proposal, or Core's claim check cuts it.
    expect(rules).toMatch(/as a proposal, not as done/);
    expect(rules).toMatch(/quoted/i);
    // The base prompt forbids links in chat; the email skill must say it wins.
    expect(rules).toMatch(/replaces the chat rule of never writing a link/);
  });

  it("names nothing Cuso may not read, in plain words", () => {
    const email = prompt("cmo-v34", ["chat", "email"]);
    expect(email).not.toMatch(CUSO_FORBIDDEN_WORDS);
    expect(CMO_EMAIL_REPLIES.content).not.toMatch(/[\u2014\u2013]/);
    for (const link of CMO_EMAIL_REPLIES.content.match(/https?:\/\/\S+/g) ??
      []) {
      expect(link, link).toMatch(/^https:\/\/app\.cmo\.xyz\//);
    }
  });

  it("leaves cmo-v33 and cmo-v32 without the email skill", () => {
    for (const id of ["cmo-v32", "cmo-v33"]) {
      expect(getSokoBotVersion(id).skills).not.toContain(
        CMO_EMAIL_REPLIES_SKILL,
      );
      expect(prompt(id, ["chat", "email"])).not.toContain(
        CMO_EMAIL_REPLIES.content.trim(),
      );
    }
  });
});
