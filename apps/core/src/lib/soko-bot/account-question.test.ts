import { describe, expect, it, vi } from "vitest";
import {
  ACCOUNT_QUESTION_HEADING,
  type AccountQuestionDedupeClient,
  accountQuestionHint,
  deduplicateAccountQuestionInAnswer,
  replyAlreadyAsksWhichAccount,
} from "./account-question";

describe("accountQuestionHint", () => {
  it("hands the next owner turn the question with the numbers Core showed, for the tool only", () => {
    const hint = accountQuestionHint({
      id: "q-1",
      options: [
        // Option 2 was disconnected since: 3 keeps the number the owner read.
        {
          id: "c-1",
          externalHandle: "acme_hq",
          projectId: "p1",
          project: { name: "Company marketing" },
          number: 1,
        },
        {
          id: "c-3",
          externalHandle: "@pat",
          projectId: "p2",
          project: { name: "Founder notes" },
          number: 3,
        },
      ],
    });
    expect(hint).toContain("accountQuestionId q-1");
    expect(hint).toMatch(/1\. @acme_hq .*socialConnectionId c-1.*3\. @pat /);
    expect(hint).toMatch(/Core listed the options exactly in this order/);
    expect(hint).toMatch(/never show them to the owner/);
  });
});

describe("deduplicateAccountQuestionInAnswer", () => {
  const OPTIONS_BLOCK =
    "1. @acme_hq (Company marketing)\n2. @pat (Founder notes)";
  const CORE_BLOCK = `${ACCOUNT_QUESTION_HEADING}\n${OPTIONS_BLOCK}`;

  function mockTx(
    optionIds = ["c-1", "c-2"],
    overrides: {
      answeredTurnId?: string | null;
      shownAt?: Date | null;
      live?: Array<{
        id: string;
        externalHandle: string | null;
        projectId: string;
        project: { name: string };
      }>;
    } = {},
  ) {
    const findFirst = vi.fn().mockResolvedValue({
      id: "q-1",
      optionIds,
      answeredTurnId: overrides.answeredTurnId ?? null,
      shownAt:
        overrides.shownAt !== undefined
          ? overrides.shownAt
          : new Date("2026-11-26T10:00:00Z"),
    });
    const findMany = vi.fn().mockResolvedValue(
      overrides.live ?? [
        {
          id: "c-1",
          externalHandle: "acme_hq",
          projectId: "p1",
          project: { name: "Company marketing" },
        },
        {
          id: "c-2",
          externalHandle: "pat",
          projectId: "p2",
          project: { name: "Founder notes" },
        },
      ],
    );
    const update = vi.fn().mockResolvedValue({});
    const tx: AccountQuestionDedupeClient = {
      sokoBotAccountQuestion: { findFirst, update },
      projectSocialConnection: { findMany },
    };
    return {
      tx,
      findFirst,
      findMany,
      update,
    };
  }

  it("leaves replies without Core's appended block untouched with zero DB queries", async () => {
    const { tx, findFirst } = mockTx();
    const reply = "Which X account should I use: @acme_hq or @pat?";
    expect(await deduplicateAccountQuestionInAnswer(tx, "t-1", reply)).toBe(
      reply,
    );
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("keeps Core's full question when the bot's reply did not ask which account", async () => {
    const { tx, findFirst } = mockTx();
    const answer = `When should the posts go out?\n\n${CORE_BLOCK}`;
    expect(await deduplicateAccountQuestionInAnswer(tx, "t-1", answer)).toBe(
      answer,
    );
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("drops Core's duplicate block when the reply already asks and names all accounts, syncing optionIds order", async () => {
    const { tx, update } = mockTx(["c-1", "c-2"]);
    // Bot listed @pat first, @acme_hq second (reverse of stored optionIds).
    const base =
      "I haven't drafted it yet. Should this X post go on @pat (Founder notes) or @acme_hq (Company marketing)?";
    const result = await deduplicateAccountQuestionInAnswer(
      tx,
      "t-1",
      `${base}\n\n${CORE_BLOCK}`,
    );
    expect(result).toBe(base);
    expect(update).toHaveBeenCalledWith({
      where: { id: "q-1" },
      data: { optionIds: ["c-2", "c-1"] },
    });
  });

  it("drops only the duplicate heading when the reply asks which account without listing all options, and is idempotent on rebuild", async () => {
    const { tx, update } = mockTx(["c-1", "c-2"]);
    const base = "I haven't created a draft yet. Which X account should I use?";
    const firstPass = await deduplicateAccountQuestionInAnswer(
      tx,
      "t-1",
      `${base}\n\n${CORE_BLOCK}`,
    );
    expect(firstPass).toBe(`${base}\n\n${OPTIONS_BLOCK}`);
    expect(firstPass.match(/which .*account/gi)).toHaveLength(1);
    expect(update).not.toHaveBeenCalled();

    // Settlement rebuild without narrative appends CORE_BLOCK again -> stays idempotent.
    const rebuilt = await deduplicateAccountQuestionInAnswer(
      tx,
      "t-1",
      `${firstPass}\n\n${CORE_BLOCK}`,
    );
    expect(rebuilt).toBe(firstPass);
  });

  it("maps numbered replies to their displayed list order even when an earlier sentence mentions another handle or project", async () => {
    const { tx, update } = mockTx(["c-1", "c-2"]);
    const reply = `I checked @pat. Which account?\n${OPTIONS_BLOCK}`;
    const result = await deduplicateAccountQuestionInAnswer(
      tx,
      "t-1",
      `${reply}\n\n${CORE_BLOCK}`,
    );
    expect(result).toBe(reply);
    expect(update).not.toHaveBeenCalled();

    const reversed =
      "I checked @acme_hq earlier. Which account?\n1. @pat (Founder notes)\n2. @acme_hq (Company marketing)";
    const reversedResult = await deduplicateAccountQuestionInAnswer(
      tx,
      "t-1",
      `${reversed}\n\n${CORE_BLOCK}`,
    );
    expect(reversedResult).toBe(reversed);
    expect(update).toHaveBeenCalledWith({
      where: { id: "q-1" },
      data: { optionIds: ["c-2", "c-1"] },
    });
  });

  it("keeps Core's full picker for an unrelated question mentioning both project names", async () => {
    const { tx, findFirst } = mockTx();
    const reply =
      "I checked Company marketing and Founder notes. When should the posts go out?";
    const answer = `${reply}\n\n${CORE_BLOCK}`;
    expect(await deduplicateAccountQuestionInAnswer(tx, "t-1", answer)).toBe(
      answer,
    );
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("keeps Core's numbered choices when prose mentions project names without listing handles", async () => {
    const { tx, update } = mockTx(["c-1", "c-2"]);
    const base =
      "I checked Company marketing and Founder notes. Which X account should this go on?";
    const result = await deduplicateAccountQuestionInAnswer(
      tx,
      "t-1",
      `${base}\n\n${CORE_BLOCK}`,
    );
    expect(result).toBe(`${base}\n\n${OPTIONS_BLOCK}`);
    expect(update).not.toHaveBeenCalled();
  });

  it("replaces stale heading-stripped Core options cleanly when live options change or drop below 2 at settlement", async () => {
    const base = "I haven't created a draft yet. Which X account should I use?";
    const staleFirstPass = `${base}\n\n${OPTIONS_BLOCK}`;

    // Handle renamed between finishTurn and settleTurn -> replaces stale list cleanly.
    const updatedOptions =
      "1. @acme_hq (Company marketing)\n2. @pat_new (Founder notes)";
    const { tx: renamedTx } = mockTx(["c-1", "c-2"], {
      live: [
        {
          id: "c-1",
          externalHandle: "acme_hq",
          projectId: "p1",
          project: { name: "Company marketing" },
        },
        {
          id: "c-2",
          externalHandle: "pat_new",
          projectId: "p2",
          project: { name: "Founder notes" },
        },
      ],
    });
    const rebuiltRenamed = await deduplicateAccountQuestionInAnswer(
      renamedTx,
      "t-1",
      `${staleFirstPass}\n\n${ACCOUNT_QUESTION_HEADING}\n${updatedOptions}`,
    );
    expect(rebuiltRenamed).toBe(`${base}\n\n${updatedOptions}`);

    // Live options dropped below 2 so showAccountQuestion cleared shownAt and returned null.
    const { tx: unshownTx } = mockTx(["c-1", "c-2"], { shownAt: null });
    const rebuiltUnshown = await deduplicateAccountQuestionInAnswer(
      unshownTx,
      "t-1",
      staleFirstPass,
    );
    expect(rebuiltUnshown).toBe(base);
  });

  it("classifies account-choice prompts without false positives on unrelated questions", () => {
    expect(
      replyAlreadyAsksWhichAccount("Which X account should this post go on?"),
    ).toBe(true);
    expect(
      replyAlreadyAsksWhichAccount(
        "Please confirm which account you want me to use.",
      ),
    ).toBe(true);
    expect(replyAlreadyAsksWhichAccount("When should the posts go out?")).toBe(
      false,
    );
    expect(
      replyAlreadyAsksWhichAccount(
        "Nothing drafted yet. Pick one below and I will create it.",
      ),
    ).toBe(false);
  });
});
