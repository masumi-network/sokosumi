import {
  getSokoBotVersion,
  MARKETING_COUNCIL_ADVISOR_IDS,
  SOKO_BOT_SKILLS,
} from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const resolveSokoBotVersion = vi.fn();
const sokoBotToolCallFindMany = vi.hoisted(() => vi.fn());
vi.mock("@/services/soko-bot-version.service", () => ({
  resolveSokoBotVersion: (id: string | null) => resolveSokoBotVersion(id),
}));
vi.mock("@/services/cmo-cuso.service", () => ({
  ONBOARDING_TURN_PREFIX: "cmo:onboarding:",
}));
vi.mock("@/lib/db/prisma", () => ({
  default: { sokoBotToolCall: { findMany: sokoBotToolCallFindMany } },
}));

const { isSkillRead, readSkill, readSkillAgain } = await import("./read-skill");
const { skillOccasions } = await import("./context");

function authorized(versionId: string, id?: string) {
  return { turn: { versionId, ...(id ? { id } : {}) } };
}

describe("read_skill", () => {
  beforeEach(() => {
    resolveSokoBotVersion.mockReset();
    sokoBotToolCallFindMany.mockReset();
    sokoBotToolCallFindMany.mockResolvedValue([]);
  });

  it("reads one of the version's skills in full", async () => {
    resolveSokoBotVersion.mockResolvedValue(getSokoBotVersion("cmo-v24"));
    const read = await readSkill(authorized("cmo-v24"), {
      skill: "cmo-strategy-v22",
    });
    expect(read.content).toBe(
      SOKO_BOT_SKILLS.find((skill) => skill.id === "cmo-strategy-v22")?.content,
    );
  });

  it("reads a writing skill for Cuso only", async () => {
    resolveSokoBotVersion.mockResolvedValue(getSokoBotVersion("cmo-v24"));
    const read = await readSkill(authorized("cmo-v24"), { skill: "linkedin" });
    expect(read.skill).toBe("linkedin");
    resolveSokoBotVersion.mockResolvedValue(getSokoBotVersion("v36"));
    await expect(
      readSkill(authorized("v36"), { skill: "linkedin" }),
    ).rejects.toThrow(/No skill "linkedin"\. Your skills: /);
  });

  it("lets a Soko Bot with the playbooks read a playbook, and nothing else of Cuso's", async () => {
    resolveSokoBotVersion.mockResolvedValue(getSokoBotVersion("v39"));
    const read = await readSkill(authorized("v39"), { skill: "landing-page" });
    expect(read.skill).toBe("landing-page");
    await expect(
      readSkill(authorized("v39"), { skill: "linkedin" }),
    ).rejects.toThrow(/No skill "linkedin"/);
    resolveSokoBotVersion.mockResolvedValue(getSokoBotVersion("v37"));
    await expect(
      readSkill(authorized("v37"), { skill: "landing-page" }),
    ).rejects.toThrow(/No skill "landing-page"/);
  });

  it("reads the whole skill again on a replayed call", async () => {
    resolveSokoBotVersion.mockResolvedValue(getSokoBotVersion("cmo-v24"));
    const strategy = SOKO_BOT_SKILLS.find(
      (skill) => skill.id === "cmo-strategy-v22",
    )?.content;
    const again = await readSkillAgain(authorized("cmo-v24"), "read_skill", {
      skill: "cmo-strategy-v22",
    });
    expect(again.content).toBe(strategy);
    expect((strategy ?? "").length).toBeGreaterThan(40_000);
    const writing = await readSkillAgain(
      authorized("cmo-v24"),
      "read_writing_skill",
      { skill: "linkedin" },
    );
    expect(writing.skill).toBe("linkedin");
    expect(isSkillRead("read_skill")).toBe(true);
    expect(isSkillRead("read_calendar")).toBe(false);
  });

  it("serves revised cmo-v23+ writing skills on read_skill and read_writing_skill while keeping frozen versions immutable", async () => {
    resolveSokoBotVersion.mockResolvedValue(getSokoBotVersion("cmo-v24"));
    const v24Tiktok = await readSkill(authorized("cmo-v24"), {
      skill: "tiktok",
    });
    expect(v24Tiktok.content).toContain("Clickbait teasers");
    expect(v24Tiktok.content).not.toContain("Wait for the last cut.\n\n#");
    const v24Instagram = await readSkillAgain(
      authorized("cmo-v24"),
      "read_writing_skill",
      { skill: "instagram" },
    );
    expect(v24Instagram.content).toContain(
      "15 to 30 vertical seconds with voiceover or on-screen text and captions",
    );
    expect(v24Instagram.content).not.toContain("five seconds with no words");

    // Frozen cmo-v22 and non-CMO versions keep the frozen base TikTok & Instagram skills.
    resolveSokoBotVersion.mockResolvedValue(getSokoBotVersion("cmo-v22"));
    const v22Tiktok = await readSkill(authorized("cmo-v22"), {
      skill: "tiktok",
    });
    expect(v22Tiktok.content).not.toContain("Clickbait teasers");
    const v22Instagram = await readSkillAgain(
      authorized("cmo-v22"),
      "read_writing_skill",
      { skill: "instagram" },
    );
    expect(v22Instagram.content).toContain("five seconds with no words");

    resolveSokoBotVersion.mockResolvedValue(getSokoBotVersion("v36"));
    const personalTiktok = await readSkillAgain(
      authorized("v36"),
      "read_writing_skill",
      { skill: "tiktok" },
    );
    expect(personalTiktok.content).not.toContain("Clickbait teasers");
  });

  it("answers an unknown id with the closest ids and every id it can read", async () => {
    resolveSokoBotVersion.mockResolvedValue(getSokoBotVersion("cmo-v24"));
    const unknown = readSkill(authorized("cmo-v24"), {
      skill: "cmo-launch-plan",
    });
    await expect(unknown).rejects.toThrow(
      /^No skill "cmo-launch-plan"\. Closest: [^.]*\blaunch-plan\b.*Your skills: .*cmo-strategy-v22.*Writing skills, read the same way:/,
    );
    await expect(
      readSkill(authorized("cmo-v24"), { skill: "cmo-seo" }),
    ).rejects.toThrow(/Closest: [^.]*\bcmo-seo-reports/);

    resolveSokoBotVersion.mockResolvedValue(getSokoBotVersion("v39"));
    await expect(
      readSkill(authorized("v39"), { skill: "v39-launch-plan" }),
    ).rejects.toThrow(
      /^No skill "v39-launch-plan"\. Closest: [^.]*\blaunch-plan\b.*Writing skills, read the same way:.*landing-page/,
    );
    await expect(
      readSkill(authorized("v39"), { skill: "v39-launch-plan" }),
    ).rejects.not.toThrow(/\blinkedin\b/);
  });

  it("refuses a skill of another version", async () => {
    resolveSokoBotVersion.mockResolvedValue(getSokoBotVersion("v36"));
    await expect(
      readSkill(authorized("v36"), { skill: "cmo-strategy-v22" }),
    ).rejects.toThrow(/No skill/);
  });

  it("applies autoResultCards skill rewrites when the version enables the flag and keeps flag-off raw", async () => {
    const v36 = getSokoBotVersion("v36");
    resolveSokoBotVersion.mockResolvedValue(v36);
    const flagOff = await readSkill(authorized("v36"), {
      skill: "result-cards-messaging",
    });
    expect(flagOff.content).toBe(
      SOKO_BOT_SKILLS.find((skill) => skill.id === "result-cards-messaging")
        ?.content,
    );

    resolveSokoBotVersion.mockResolvedValue({ ...v36, autoResultCards: true });
    const flagOn = await readSkill(authorized("v36"), {
      skill: "result-cards-messaging",
    });
    expect(flagOn.content).toContain(
      "Core attaches result cards automatically from your committed writes",
    );
    expect(flagOn.content).toContain(
      "pass `resultReferences` to `send_message`.",
    );
    expect(flagOn.content).not.toContain(
      "After each successful action below, call `preview_result`",
    );

    const socialOn = await readSkill(authorized("v36"), {
      skill: "social-posting-instructions",
    });
    expect(socialOn.content).toContain(
      "Core attaches its approval card automatically",
    );
    expect(socialOn.content).not.toContain(
      'then call `preview_result` with `{kind:"social_post",id,projectId}`',
    );
  });

  it("gates gtm-channel-fit strictly behind profile=cmo and gtmChannelWeighting=true", async () => {
    const cmoV29 = getSokoBotVersion("cmo-v29");
    resolveSokoBotVersion.mockResolvedValue(cmoV29);
    await expect(
      readSkill(authorized("cmo-v29"), { skill: "gtm-channel-fit" }),
    ).rejects.toThrow(/No skill "gtm-channel-fit"/);
    await expect(
      readSkill(authorized("cmo-v29"), { skill: "gtm-channel-fit" }),
    ).rejects.not.toThrow(
      /Writing skills, read the same way:.*gtm-channel-fit/,
    );
    await expect(
      readSkillAgain(authorized("cmo-v29"), "read_writing_skill", {
        skill: "gtm-channel-fit",
      }),
    ).rejects.toThrow(/Invalid option/);

    const v40 = getSokoBotVersion("v40");
    resolveSokoBotVersion.mockResolvedValue(v40);
    await expect(
      readSkill(authorized("v40"), { skill: "gtm-channel-fit" }),
    ).rejects.toThrow(/No skill "gtm-channel-fit"/);

    resolveSokoBotVersion.mockResolvedValue({
      ...cmoV29,
      gtmChannelWeighting: true,
    });
    const read = await readSkill(authorized("cmo-v29"), {
      skill: "gtm-channel-fit",
    });
    expect(read.skill).toBe("gtm-channel-fit");
    expect(read.content).toContain("full monthly volume");

    const replayed = await readSkillAgain(
      authorized("cmo-v29"),
      "read_writing_skill",
      { skill: "gtm-channel-fit" },
    );
    expect(replayed.skill).toBe("gtm-channel-fit");
    expect(replayed.content).toBe(read.content);
  });

  it("gates trend-adaptation strictly behind profile=cmo and trendRadar=true", async () => {
    const cmoV29 = getSokoBotVersion("cmo-v29");
    resolveSokoBotVersion.mockResolvedValue(cmoV29);
    await expect(
      readSkill(authorized("cmo-v29"), { skill: "trend-adaptation" }),
    ).rejects.toThrow(/No skill "trend-adaptation"/);
    await expect(
      readSkill(authorized("cmo-v29"), { skill: "trend-adaptation" }),
    ).rejects.not.toThrow(
      /Writing skills, read the same way:.*trend-adaptation/,
    );
    await expect(
      readSkillAgain(authorized("cmo-v29"), "read_writing_skill", {
        skill: "trend-adaptation",
      }),
    ).rejects.toThrow(/Invalid option/);

    const v40 = getSokoBotVersion("v40");
    resolveSokoBotVersion.mockResolvedValue({ ...v40, trendRadar: true });
    await expect(
      readSkill(authorized("v40"), { skill: "trend-adaptation" }),
    ).rejects.toThrow(/No skill "trend-adaptation"/);

    resolveSokoBotVersion.mockResolvedValue({
      ...cmoV29,
      trendRadar: true,
    });
    const read = await readSkill(authorized("cmo-v29"), {
      skill: "trend-adaptation",
    });
    expect(read.skill).toBe("trend-adaptation");
    expect(read.content).toContain("Adapting breakout trends");

    const replayed = await readSkillAgain(
      authorized("cmo-v29"),
      "read_writing_skill",
      { skill: "trend-adaptation" },
    );
    expect(replayed.skill).toBe("trend-adaptation");
    expect(replayed.content).toBe(read.content);
  });

  it("gates viral-storytelling and upgraded cmo-launch-video strictly behind profile=cmo and launchVideoStorytelling=true", async () => {
    const cmoV29 = getSokoBotVersion("cmo-v29");
    const baseLaunchVideo = SOKO_BOT_SKILLS.find(
      (skill) => skill.id === "cmo-launch-video",
    );

    resolveSokoBotVersion.mockResolvedValue(cmoV29);
    await expect(
      readSkill(authorized("cmo-v29"), { skill: "viral-storytelling" }),
    ).rejects.toThrow(/No skill "viral-storytelling"/);
    await expect(
      readSkillAgain(authorized("cmo-v29"), "read_writing_skill", {
        skill: "viral-storytelling",
      }),
    ).rejects.toThrow(/Invalid option/);
    const baseLaunchRead = await readSkill(authorized("cmo-v29"), {
      skill: "cmo-launch-video",
    });
    expect(baseLaunchRead.content).toBe(baseLaunchVideo?.content);

    const v40 = getSokoBotVersion("v40");
    resolveSokoBotVersion.mockResolvedValue({
      ...v40,
      launchVideoStorytelling: true,
    });
    await expect(
      readSkill(authorized("v40"), { skill: "viral-storytelling" }),
    ).rejects.toThrow(/No skill "viral-storytelling"/);

    resolveSokoBotVersion.mockResolvedValue({
      ...cmoV29,
      launchVideoStorytelling: true,
    });
    const playbook = await readSkill(authorized("cmo-v29"), {
      skill: "viral-storytelling",
    });
    expect(playbook.skill).toBe("viral-storytelling");
    expect(playbook.content).toContain("Short-form video storytelling");

    const replayed = await readSkillAgain(
      authorized("cmo-v29"),
      "read_writing_skill",
      { skill: "viral-storytelling" },
    );
    expect(replayed.skill).toBe("viral-storytelling");
    expect(replayed.content).toBe(playbook.content);

    const upgradedLaunchRead = await readSkill(authorized("cmo-v29"), {
      skill: "cmo-launch-video",
    });
    expect(upgradedLaunchRead.content).not.toBe(baseLaunchVideo?.content);
    expect(upgradedLaunchRead.content).toContain("viral-storytelling");
    expect(upgradedLaunchRead.content).toContain("spring()");
  });

  it("gates marketing-council behind profile=cmo and marketingCouncil=true and loads only seated advisor dossiers", async () => {
    const cmoV29 = getSokoBotVersion("cmo-v29");
    const v40 = getSokoBotVersion("v40");

    // Disabled on frozen cmo-v29 and non-CMO versions.
    resolveSokoBotVersion.mockResolvedValue(cmoV29);
    await expect(
      readSkill(authorized("cmo-v29"), { skill: "marketing-council" }),
    ).rejects.toThrow(/No skill "marketing-council"/);
    await expect(
      readSkillAgain(authorized("cmo-v29"), "read_writing_skill", {
        skill: "marketing-council",
      }),
    ).rejects.toThrow(/Invalid option/);

    resolveSokoBotVersion.mockResolvedValue({
      ...v40,
      marketingCouncil: true,
    });
    await expect(
      readSkill(authorized("v40"), { skill: "marketing-council" }),
    ).rejects.toThrow(/No skill "marketing-council"/);

    // Enabled on opted-in CMO version: base read returns protocol only (progressive disclosure).
    resolveSokoBotVersion.mockResolvedValue({
      ...cmoV29,
      marketingCouncil: true,
    });
    const protocolOnly = await readSkill(authorized("cmo-v29"), {
      skill: "marketing-council",
    });
    expect(protocolOnly.skill).toBe("marketing-council");
    expect(protocolOnly.content).toContain("# Marketing Council");
    expect(protocolOnly.content).not.toContain("## Seated advisor dossiers");
    expect(protocolOnly.content).not.toContain("## Core frameworks");

    // Passing seated advisors appends ONLY those deduplicated dossiers in order.
    const withSeated = await readSkill(authorized("cmo-v29"), {
      skill: "marketing-council",
      advisors: [
        "april-dunford",
        "alex-hormozi",
        "byron-sharp",
        "april-dunford",
      ],
    });
    expect(withSeated.skill).toBe("marketing-council");
    expect(withSeated.content).toContain("## Seated advisor dossiers");
    expect(withSeated.content).toContain("# April Dunford");
    expect(withSeated.content).toContain("# Alex Hormozi");
    expect(withSeated.content).toContain("# Byron Sharp");
    expect(withSeated.content).not.toContain("# Seth Godin");
    expect(withSeated).toMatchObject({
      advisors: ["april-dunford", "alex-hormozi", "byron-sharp"],
    });

    // read_writing_skill replay path returns identical seated dossier bundle.
    const replayed = await readSkillAgain(
      authorized("cmo-v29"),
      "read_writing_skill",
      {
        skill: "marketing-council",
        advisors: ["april-dunford", "alex-hormozi", "byron-sharp"],
      },
    );
    expect(replayed.content).toBe(withSeated.content);

    // Passing all 12 built-in advisors loads the full council in seating order.
    const fullCouncil = await readSkill(authorized("cmo-v29"), {
      skill: "marketing-council",
      advisors: [...MARKETING_COUNCIL_ADVISOR_IDS],
    });
    expect(fullCouncil).toMatchObject({
      skill: "marketing-council",
      advisors: [...MARKETING_COUNCIL_ADVISOR_IDS],
    });
    expect(fullCouncil.content).toContain("# April Dunford");
    expect(fullCouncil.content).toContain("# Seth Godin");
    expect(fullCouncil.content).toContain("# David Ogilvy");
    expect(fullCouncil.content).toContain("# Claude Hopkins");

    // Passing advisors on any other skill or empty/unknown advisors fails closed.
    await expect(
      readSkill(authorized("cmo-v29"), {
        skill: "linkedin",
        advisors: ["april-dunford"],
      }),
    ).rejects.toThrow(/only supported when reading "marketing-council"/);
    await expect(
      readSkillAgain(authorized("cmo-v29"), "read_writing_skill", {
        skill: "linkedin",
        advisors: ["april-dunford"],
      }),
    ).rejects.toThrow(/only supported when reading "marketing-council"/);
    await expect(
      readSkill(authorized("cmo-v29"), {
        skill: "cmo-launch-video",
        advisors: ["april-dunford"],
      }),
    ).rejects.toThrow(/only supported when reading "marketing-council"/);
    await expect(
      readSkill(authorized("cmo-v29"), {
        skill: "marketing-council",
        advisors: [],
      }),
    ).rejects.toThrow();
    await expect(
      readSkillAgain(authorized("cmo-v29"), "read_writing_skill", {
        skill: "marketing-council",
        advisors: [],
      }),
    ).rejects.toThrow();
    await expect(
      readSkill(authorized("cmo-v29"), {
        skill: "marketing-council",
        advisors: ["not-an-advisor"],
      }),
    ).rejects.toThrow(/Invalid option/);
  });

  it("applies lean closeout and multi-post account guard on read_skill for v42 while keeping v40 and v41 unchanged", async () => {
    resolveSokoBotVersion.mockResolvedValue(getSokoBotVersion("v40"));
    const v40Skill = await readSkill(authorized("v40"), {
      skill: "social-posting-account",
    });
    resolveSokoBotVersion.mockResolvedValue(getSokoBotVersion("v41"));
    const v41Skill = await readSkill(authorized("v41"), {
      skill: "social-posting-account",
    });
    resolveSokoBotVersion.mockResolvedValue(getSokoBotVersion("v42"));
    const v42Skill = await readSkill(authorized("v42"), {
      skill: "social-posting-account",
    });

    expect(v40Skill.content).toBe(v41Skill.content);
    expect(v40Skill.content).not.toContain(
      "never fire multiple create_social_post calls in parallel",
    );
    expect(v42Skill.content).toContain(
      "never fire multiple create_social_post calls in parallel",
    );
    expect(v42Skill.content).toContain("offer to publish or schedule it");
  });

  it("deduplicates repeat read_skill calls within the same turn while allowing new skills, progressive council advisors, and replays", async () => {
    const cmoV30 = getSokoBotVersion("cmo-v30");
    resolveSokoBotVersion.mockResolvedValue(cmoV30);

    // First read in turn-1 returns full content.
    sokoBotToolCallFindMany.mockResolvedValueOnce([]);
    const first = await readSkill(authorized("cmo-v30", "turn-1"), {
      skill: "cmo-strategy-v22",
    });
    expect(first.content).toBeTruthy();
    expect(first.alreadyLoaded).toBeUndefined();

    // Repeat read of the exact same skill in turn-1 returns compact alreadyLoaded marker.
    sokoBotToolCallFindMany.mockResolvedValueOnce([
      { input: { skill: "cmo-strategy-v22" } },
    ]);
    const repeat = await readSkill(authorized("cmo-v30", "turn-1"), {
      skill: "cmo-strategy-v22",
    });
    expect(repeat).toEqual({
      skill: "cmo-strategy-v22",
      alreadyLoaded: true,
      note: "Already loaded earlier in this turn.",
    });
    expect(sokoBotToolCallFindMany).toHaveBeenLastCalledWith({
      where: {
        turnId: "turn-1",
        capability: { in: ["read_skill", "read_writing_skill"] },
        status: "COMPLETED",
      },
      select: { input: true },
    });

    // Different skill in the same turn still returns full content.
    sokoBotToolCallFindMany.mockResolvedValueOnce([
      { input: { skill: "cmo-strategy-v22" } },
    ]);
    const otherSkill = await readSkill(authorized("cmo-v30", "turn-1"), {
      skill: "linkedin",
    });
    expect(otherSkill.content).toContain("## Before you save");
    expect(otherSkill.alreadyLoaded).toBeUndefined();

    // Replays via readSkillAgain always return full content without consulting dedup state.
    sokoBotToolCallFindMany.mockClear();
    const replayed = await readSkillAgain(
      authorized("cmo-v30", "turn-1"),
      "read_skill",
      { skill: "cmo-strategy-v22" },
    );
    expect(replayed.content).toBe(first.content);
    expect(replayed.alreadyLoaded).toBeUndefined();
    expect(sokoBotToolCallFindMany).not.toHaveBeenCalled();

    // Marketing Council: protocol-only earlier read does NOT suppress loading new advisors,
    // while re-requesting already-loaded advisors in any order deduplicates cleanly.
    sokoBotToolCallFindMany.mockResolvedValueOnce([
      { input: { skill: "marketing-council" } },
    ]);
    const withNewAdvisors = await readSkill(authorized("cmo-v30", "turn-1"), {
      skill: "marketing-council",
      advisors: ["april-dunford", "alex-hormozi"],
    });
    expect(withNewAdvisors.content).toContain("# April Dunford");
    expect(withNewAdvisors.alreadyLoaded).toBeUndefined();

    sokoBotToolCallFindMany.mockResolvedValueOnce([
      {
        input: {
          skill: "marketing-council",
          advisors: ["april-dunford", "alex-hormozi"],
        },
      },
    ]);
    const dupAdvisors = await readSkill(authorized("cmo-v30", "turn-1"), {
      skill: "marketing-council",
      advisors: ["alex-hormozi", "april-dunford"],
    });
    expect(dupAdvisors).toEqual({
      skill: "marketing-council",
      advisors: ["alex-hormozi", "april-dunford"],
      alreadyLoaded: true,
      note: "Already loaded earlier in this turn.",
    });

    // Adding an unloaded advisor still returns the requested dossiers.
    sokoBotToolCallFindMany.mockResolvedValueOnce([
      {
        input: {
          skill: "marketing-council",
          advisors: ["april-dunford"],
        },
      },
    ]);
    const extendedAdvisors = await readSkill(authorized("cmo-v30", "turn-1"), {
      skill: "marketing-council",
      advisors: ["april-dunford", "byron-sharp"],
    });
    expect(extendedAdvisors.content).toContain("# Byron Sharp");
    expect(extendedAdvisors.alreadyLoaded).toBeUndefined();

    // Protocol-only read after an advisor-scoped read deduplicates cleanly.
    sokoBotToolCallFindMany.mockResolvedValueOnce([
      {
        input: {
          skill: "marketing-council",
          advisors: ["april-dunford"],
        },
      },
    ]);
    const protocolAfterAdvisor = await readSkill(
      authorized("cmo-v30", "turn-1"),
      { skill: "marketing-council" },
    );
    expect(protocolAfterAdvisor).toEqual({
      skill: "marketing-council",
      alreadyLoaded: true,
      note: "Already loaded earlier in this turn.",
    });

    // Separate turn (turn-2) queries turn-2 and reloads full skill content cleanly.
    sokoBotToolCallFindMany.mockClear();
    sokoBotToolCallFindMany.mockResolvedValueOnce([]);
    const crossTurn = await readSkill(authorized("cmo-v30", "turn-2"), {
      skill: "cmo-strategy-v22",
    });
    expect(crossTurn.content).toBe(first.content);
    expect(crossTurn.alreadyLoaded).toBeUndefined();
    expect(sokoBotToolCallFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ turnId: "turn-2" }),
      }),
    );

    // Fails open to full content when sokoBotToolCall.findMany rejects.
    sokoBotToolCallFindMany.mockRejectedValueOnce(new Error("db down"));
    const dbFailureFallback = await readSkill(authorized("cmo-v30", "turn-1"), {
      skill: "cmo-strategy-v22",
    });
    expect(dbFailureFallback.content).toBe(first.content);
    expect(dbFailureFallback.alreadyLoaded).toBeUndefined();
  });
});

describe("skillOccasions", () => {
  const packet = (kind: string) => ({
    workspace: { marketing: { organizer: { kind } } },
  });

  it("takes a Cuso turn's kind from the organizer", () => {
    expect(
      skillOccasions(
        { clientTurnId: "cmo:strategy:1", source: "EVENT", route: null },
        packet("strategy"),
      ),
    ).toEqual(["strategy"]);
    expect(
      skillOccasions(
        { clientTurnId: "cmo:onboarding:b:1", source: "EVENT", route: null },
        packet("quiet"),
      ),
    ).toEqual(["quiet", "onboarding"]);
  });

  it("adds email for a turn whose message came by email", () => {
    expect(
      skillOccasions(
        { clientTurnId: "chat:m1", source: "CHAT", route: "MANAGE_WORK" },
        { ...packet("chat"), trigger: { channel: "email" } },
      ),
    ).toEqual(["chat", "email"]);
    expect(
      skillOccasions(
        { clientTurnId: "chat:m1", source: "CHAT", route: "MANAGE_WORK" },
        { workspace: {}, trigger: { channel: "email" } },
      ),
    ).toEqual(["MANAGE_WORK", "email"]);
    expect(
      skillOccasions(
        { clientTurnId: "chat:m1", source: "CHAT", route: null },
        packet("chat"),
      ),
    ).toEqual(["chat"]);
  });

  it("adds recovery for Core's recovery email turn: an EVENT turn on the email channel", () => {
    expect(
      skillOccasions(
        { clientTurnId: "cmo:recovery:t-1", source: "EVENT", route: null },
        { ...packet("event"), trigger: { channel: "email" } },
      ),
    ).toEqual(["event", "email", "recovery"]);
    expect(
      skillOccasions(
        { clientTurnId: "cmo:recovery:t-1", source: "EVENT", route: null },
        packet("event"),
      ),
    ).toEqual(["event"]);
  });

  it("takes a Soko Bot turn's route and source", () => {
    expect(
      skillOccasions(
        { clientTurnId: null, source: "INGEST", route: "MANAGE_WORK" },
        { workspace: {} },
      ),
    ).toEqual(["MANAGE_WORK", "mail"]);
  });
});
