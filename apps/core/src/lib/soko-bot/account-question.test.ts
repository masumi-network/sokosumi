import type { Prisma } from "@sokosumi/database";
import { describe, expect, it, vi } from "vitest";
import {
  ACCOUNT_QUESTION_HEADING,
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

  function mockTx(optionIds = ["c-1", "c-2"]) {
    const findFirst = vi.fn().mockResolvedValue({ id: "q-1", optionIds });
    const findMany = vi.fn().mockResolvedValue([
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
    ]);
    const update = vi.fn().mockResolvedValue({});
    return {
      tx: {
        sokoBotAccountQuestion: { findFirst, update },
        projectSocialConnection: { findMany },
      } as unknown as Prisma.TransactionClient,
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
