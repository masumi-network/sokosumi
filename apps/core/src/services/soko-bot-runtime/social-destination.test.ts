import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  connectionFindFirst: vi.fn(),
  connectionFindMany: vi.fn(),
  projectFindFirst: vi.fn(),
  turnFindUnique: vi.fn(),
  questionCreate: vi.fn(),
  questionFindFirst: vi.fn(),
  questionFindUnique: vi.fn(),
  questionFindUniqueOrThrow: vi.fn(),
  questionUpdateMany: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    projectSocialConnection: {
      findFirst: db.connectionFindFirst,
      findMany: db.connectionFindMany,
    },
    project: { findFirst: db.projectFindFirst },
    sokoBotTurn: { findUnique: db.turnFindUnique },
    sokoBotAccountQuestion: {
      create: db.questionCreate,
      findFirst: db.questionFindFirst,
      findUnique: db.questionFindUnique,
      findUniqueOrThrow: db.questionFindUniqueOrThrow,
      updateMany: db.questionUpdateMany,
    },
  },
}));

import type { Prisma } from "@sokosumi/database";
import type { AuthorizedSokoBotRuntime } from "../soko-bot-runtime.service";
import {
  ASK_WHICH_ACCOUNT,
  claimAccountQuestion,
  ownerAskedForUnconnectedPreview,
  requireChosenSocialDestination,
} from "./social-destination";

const COMPANY = "01960001-0001-7001-8001-0000000000a1";
const PERSONAL = "01960001-0001-7001-8001-0000000000a2";
const QUESTION = "01960001-0001-7001-8001-0000000000f1";
const NOW = new Date("2026-11-26T10:00:00Z");
const ROOM = "01960001-0001-7001-8001-0000000000c1";
const candidates = [
  {
    id: COMPANY,
    externalHandle: "acme_hq",
    projectId: "p1",
    project: { id: "p1", name: "Company marketing" },
  },
  {
    id: PERSONAL,
    externalHandle: "pat",
    projectId: "p2",
    project: { id: "p2", name: "Founder notes" },
  },
];
const onCompany = { projectId: "p1", socialConnectionId: COMPANY };
const onPersonal = { projectId: "p2", socialConnectionId: PERSONAL };

function turn(overrides: Record<string, unknown> = {}) {
  return {
    turn: {
      id: "turn-now",
      sokoBotId: "bot",
      workspaceId: "ws",
      requestedByUserId: "owner",
      versionId: "v37",
      source: "CHAT",
      chainDepth: 0,
      ...overrides,
    },
    askedByKind: "OWNER",
  } as unknown as AuthorizedSokoBotRuntime;
}

function ownerSays(message: string, destinationRoomId: string | null = null) {
  db.turnFindUnique.mockResolvedValue({
    id: "turn-now",
    userMessage: message,
    createdAt: NOW,
    destinationRoomId,
    parentTurnId: null,
    source: "CHAT",
  });
}

const OWNER_TURN_AT = new Date("2026-11-26T09:59:00Z");

/** A background run "turn-now" with its brief, started by the owner's turn. */
function runFrom(ownerMessage: string, brief: string) {
  db.turnFindUnique.mockImplementation(async ({ where }) =>
    where.id === "turn-now"
      ? {
          id: "turn-now",
          userMessage: brief,
          createdAt: NOW,
          destinationRoomId: ROOM,
          parentTurnId: "turn-owner",
          source: "CHAT",
        }
      : {
          id: "turn-owner",
          userMessage: ownerMessage,
          createdAt: OWNER_TURN_AT,
          destinationRoomId: ROOM,
          parentTurnId: null,
          source: "CHAT",
        },
  );
}

const check = (params: Parameters<typeof requireChosenSocialDestination>[1]) =>
  requireChosenSocialDestination(turn(), params);
const answer = (socialConnectionId: string, projectId: string) =>
  check({ projectId, socialConnectionId, accountQuestionId: QUESTION });

beforeEach(() => {
  vi.clearAllMocks();
  db.connectionFindFirst.mockResolvedValue({ provider: "x", status: "active" });
  db.connectionFindMany.mockResolvedValue(candidates);
  db.projectFindFirst.mockResolvedValue(null);
  db.questionCreate.mockResolvedValue({
    id: QUESTION,
    optionIds: [COMPANY, PERSONAL],
  });
  db.questionFindFirst.mockResolvedValue(null);
  db.questionFindUnique.mockResolvedValue(null);
  db.questionUpdateMany.mockResolvedValue({ count: 1 });
});

describe("requireChosenSocialDestination", () => {
  it("records a question with its ordered options and refuses the first draft", async () => {
    ownerSays("Write an X post about our launch.", ROOM);
    const refusal = check(onCompany);
    await expect(refusal).rejects.toThrow(ASK_WHICH_ACCOUNT);
    await expect(refusal).rejects.toThrow(
      new RegExp(`Account question ${QUESTION}.*@acme_hq .*@pat `),
    );
    expect(db.questionCreate.mock.calls[0]?.[0].data).toMatchObject({
      sokoBotId: "bot",
      turnId: "turn-now",
      requestedByUserId: "owner",
      destinationRoomId: ROOM,
      provider: "x",
      optionIds: [COMPANY, PERSONAL],
    });
  });

  it("asks once per turn: a second refusal repeats the stored question and its options", async () => {
    ownerSays("Write an X post about our launch.");
    db.questionFindUnique.mockResolvedValueOnce({
      id: QUESTION,
      optionIds: [PERSONAL, COMPANY],
    });
    const refusal = check(onPersonal);
    await expect(refusal).rejects.toThrow(
      new RegExp(`Account question ${QUESTION}.*@pat .*@acme_hq `),
    );
    expect(db.questionCreate).not.toHaveBeenCalled();
    expect(db.questionFindUnique.mock.calls[0]?.[0].where).toEqual({
      turnId_provider: { turnId: "turn-now", provider: "x" },
    });
  });

  it("two refusals at once share one question: the one that loses the unique key reuses the winner", async () => {
    ownerSays("Write an X post about our launch.");
    db.questionCreate.mockRejectedValueOnce(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
    );
    const WINNER = "01960001-0001-7001-8001-0000000000f2";
    db.questionFindUniqueOrThrow.mockResolvedValueOnce({
      id: WINNER,
      optionIds: [COMPANY, PERSONAL],
    });
    await expect(check(onCompany)).rejects.toThrow(
      `Account question ${WINNER}`,
    );
  });

  it("skips the question when the request names the account or its only-account Project", async () => {
    for (const message of [
      "Post this on @pat: shipping today.",
      `Use ${PERSONAL}.`,
      "Draft it for Founder notes.",
    ]) {
      ownerSays(message);
      await expect(check(onPersonal)).resolves.toEqual({});
      await expect(check(onCompany)).rejects.toThrow(/owner named @pat /);
    }
    expect(db.questionCreate).not.toHaveBeenCalled();
  });

  it("reads no destination from ordinary words or quoted copy", async () => {
    for (const message of [
      "Draft an X post about our latest patch.",
      "Please hold off until we have all the dates",
      "Write about pat.",
      "Draft a post for pat's birthday.",
      "Email bob@pat.com with the launch notes.",
      "Don't use @pat.",
      "Do not use pat.",
      "Post this: 'Big thanks to @pat for the help!'",
      'Post this: "Big thanks to @pat for the help!"',
      "Post this:\n> Shipped with @pat today",
    ]) {
      ownerSays(message);
      await expect(check(onPersonal)).rejects.toThrow(ASK_WHICH_ACCOUNT);
    }
  });

  it("accepts explicit handle, bare handle, display name, or markdown-escaped handle in follow-up owner chat without an accountQuestionId", async () => {
    const withDisplayNames = [
      { ...candidates[0], displayName: "Acme Official" },
      { ...candidates[1], displayName: "Pat" },
    ];
    db.connectionFindMany.mockResolvedValue(withDisplayNames);

    for (const message of [
      "CONTEXT (last 2 messages in this chat):\n- Owner: Draft an X post about our release.\n- Assistant (personal assistant): Which X account should I use — @acme_hq or @pat?\n\nNew message:\nUse @acme_hq",
      "CONTEXT (last 1 message in this chat):\n- Assistant (personal assistant): Which account: @acme_hq or @pat?\n\nNew message:\nUse acme_hq",
      "CONTEXT (last 2 messages in #launch):\n- Owner: Draft an X post.\n- Assistant (personal assistant): Which account?\n\n1. @acme_hq\n2. @pat\n\nOwner mentioned you in #launch:\n\nUse @acme_hq",
      "Use @acme\\_hq",
      "acme_hq",
      "yes, use acme_hq",
      "ok: acme_hq please!",
      "Post it on acme_hq, please.",
      "Use Acme Official.",
      "Use @acme_hq, not @pat.",
      "Not @pat, use @acme_hq.",
      "Don't post on @pat, post on @acme_hq.",
    ]) {
      ownerSays(message, ROOM);
      await expect(check(onCompany)).resolves.toEqual({});
      await expect(check(onPersonal)).rejects.toThrow(/owner named @acme_hq /);
    }
    expect(db.questionCreate).not.toHaveBeenCalled();

    // Exact hyphen/dot handle boundaries never let @acme match @acme-hq or @acme.dev.
    const similarHandles = [
      {
        id: COMPANY,
        externalHandle: "acme",
        projectId: "p1",
        project: { id: "p1", name: "Core" },
      },
      {
        id: PERSONAL,
        externalHandle: "acme-hq",
        projectId: "p2",
        project: { id: "p2", name: "HQ" },
      },
    ];
    db.connectionFindMany.mockResolvedValue(similarHandles);
    ownerSays("Use @acme-hq");
    await expect(check(onPersonal)).resolves.toEqual({});
    await expect(check(onCompany)).rejects.toThrow(/owner named @acme-hq /);
  });

  it("fails closed on pronoun-bridged negations, avoid/put negations, and negated disjunctions", async () => {
    const withDisplayNames = [
      { ...candidates[0], displayName: "Acme Official" },
      { ...candidates[1], displayName: "Pat" },
    ];
    db.connectionFindMany.mockResolvedValue(withDisplayNames);

    for (const message of [
      "Don't use @acme_hq or @pat.",
      "Do not post on @acme_hq or @pat.",
      "Skip @acme_hq and @pat.",
      "Not @acme_hq or @pat.",
      "Neither @acme_hq nor @pat.",
      "Don't post it on @pat.",
      "Do not draft this on @pat.",
      "Never publish that to @pat.",
      "Avoid @pat.",
      "Don't put it on @pat.",
      "Don't post it on Acme Official.",
    ]) {
      ownerSays(message, ROOM);
      await expect(check(onPersonal)).rejects.toThrow(ASK_WHICH_ACCOUNT);
      await expect(check(onCompany)).rejects.toThrow(ASK_WHICH_ACCOUNT);
    }

    // Dotted handles in a negated disjunction must not split the clause at the dot.
    db.connectionFindMany.mockResolvedValue([
      { ...candidates[0], externalHandle: "acme.dev" },
      candidates[1],
    ]);
    ownerSays("Don't use @acme.dev or @pat.", ROOM);
    await expect(check(onPersonal)).rejects.toThrow(ASK_WHICH_ACCOUNT);
  });

  it("evaluates repeated standalone filler keywords in linear time without ReDoS", async () => {
    for (const message of [
      `${"yes  ".repeat(25)}!`,
      `${"yes  ".repeat(60)}!`,
    ]) {
      ownerSays(message, ROOM);
      const startedAt = performance.now();
      await expect(check(onCompany)).rejects.toThrow(ASK_WHICH_ACCOUNT);
      expect(performance.now() - startedAt).toBeLessThan(50);
    }
  });

  it("fails closed and opens an account question when the owner names two candidate accounts ambiguously", async () => {
    for (const message of [
      "Should we post on @acme_hq or @pat?",
      "Compare @acme_hq and @pat before deciding.",
      "Use acme_hq or pat.",
      "Use @acme_hq or pat.",
    ]) {
      ownerSays(message, ROOM);
      await expect(check(onCompany)).rejects.toThrow(ASK_WHICH_ACCOUNT);
    }
    expect(db.questionCreate).toHaveBeenCalled();
  });

  it("refuses a socialConnectionId that does not belong to the Project in this workspace", async () => {
    ownerSays("Use @acme_hq");
    db.connectionFindFirst.mockResolvedValueOnce(null);
    await expect(check(onCompany)).rejects.toThrow(
      /not found on this Project in this workspace, so no draft was saved/,
    );
    expect(db.questionCreate).not.toHaveBeenCalled();
  });

  it("still asks when the named Project holds two of the accounts", async () => {
    db.connectionFindMany.mockResolvedValue([
      candidates[0],
      { ...candidates[1], project: candidates[0]?.project },
    ]);
    ownerSays("Write an X post for Company marketing.");
    await expect(check(onCompany)).rejects.toThrow(ASK_WHICH_ACCOUNT);
  });

  it("checks an answer against the question open in this chat, and claims nothing yet", async () => {
    ownerSays("Personal", ROOM);
    db.questionFindFirst.mockResolvedValue({
      id: QUESTION,
      optionIds: [COMPANY, PERSONAL],
    });
    await expect(answer(PERSONAL, "p2")).resolves.toEqual({
      answersQuestionId: QUESTION,
      answeringTurnId: "turn-now",
    });
    const [{ where }] = db.questionFindFirst.mock.calls[0];
    expect(where).toMatchObject({
      id: QUESTION,
      sokoBotId: "bot",
      requestedByUserId: "owner",
      destinationRoomId: ROOM,
      turnId: { not: "turn-now" },
      createdAt: { lt: NOW },
    });
    expect(where.turn.status).toBe("COMPLETED");
    // The draft's save claims it, so a failed draft leaves it open.
    expect(db.questionUpdateMany).not.toHaveBeenCalled();
    db.connectionFindMany.mockResolvedValue([candidates[0]]);
    await expect(answer(PERSONAL, "p2")).rejects.toThrow(
      /option the owner picked/,
    );
  });

  it("refuses an answer to a question not open in this chat", async () => {
    ownerSays("Personal");
    db.questionFindFirst.mockResolvedValue(null);
    await expect(answer(PERSONAL, "p2")).rejects.toThrow(/not open/);
  });

  it("a background run never reads its own brief as the owner's choice, and asks nothing itself", async () => {
    runFrom("Write an X post about our launch.", "Draft the post on @pat.");
    await expect(check(onPersonal)).rejects.toThrow(
      /owner has not chosen one.*Draft nothing in this run/,
    );
    expect(db.questionCreate).not.toHaveBeenCalled();
  });

  it("a background run drafts on the account the owner named in the request that started it", async () => {
    runFrom("Write an X post on @pat about our launch.", "Draft the post.");
    await expect(check(onPersonal)).resolves.toEqual({});
    await expect(check(onCompany)).rejects.toThrow(/owner named @pat /);
  });

  it("a background run uses the owner's answer, checked and taken for the owner's turn", async () => {
    runFrom("The second one.", "Draft the launch post.");
    db.questionFindFirst.mockResolvedValue({
      id: QUESTION,
      optionIds: [COMPANY, PERSONAL],
    });
    await expect(answer(PERSONAL, "p2")).resolves.toEqual({
      answersQuestionId: QUESTION,
      answeringTurnId: "turn-owner",
    });
    expect(db.questionFindFirst.mock.calls[0]?.[0].where).toMatchObject({
      turnId: { not: "turn-owner" },
      createdAt: { lt: OWNER_TURN_AT },
      destinationRoomId: ROOM,
    });
  });

  it("asks nothing with one fitting account, on a turn the owner did not type, or for Cuso", async () => {
    ownerSays("Write an X post.");
    db.connectionFindMany.mockResolvedValueOnce([candidates[0]]);
    await expect(check(onCompany)).resolves.toEqual({});
    for (const other of [
      turn({ source: "SCHEDULE" }),
      turn({ versionId: "cmo-v23" }),
    ])
      await expect(
        requireChosenSocialDestination(other, onCompany),
      ).resolves.toEqual({});
    expect(db.questionCreate).not.toHaveBeenCalled();
  });

  it("refuses silent accountless drafts when no account is connected on the Project, guiding to connect or ask for a preview", async () => {
    ownerSays("Draft an X post for our launch.");
    db.connectionFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    await expect(check({ projectId: "p3" })).rejects.toThrow(
      /has no connected X account, so no draft was saved.*connect an account in Project Social.*preview/i,
    );
    expect(db.questionCreate).not.toHaveBeenCalled();
  });

  it("refuses accountless draft on a named 0-account Project even when other Projects have X accounts", async () => {
    ownerSays("Draft an X post for Side project.");
    db.projectFindFirst.mockResolvedValueOnce({ name: "Side project" });
    db.connectionFindMany
      .mockResolvedValueOnce(candidates)
      .mockResolvedValueOnce([]);
    await expect(check({ projectId: "p3" })).rejects.toThrow(
      /Project "Side project" has no connected X account, so no draft was saved.*Other open Projects with connected X accounts: @acme_hq/,
    );
    expect(db.questionCreate).not.toHaveBeenCalled();
  });

  it("refuses omitting socialConnectionId when the Project has a connected X account instead of saving null", async () => {
    ownerSays("Draft an X post about our release.");
    db.connectionFindMany.mockResolvedValueOnce([candidates[0]]);
    await expect(check({ projectId: "p1" })).rejects.toThrow(
      /Pass socialConnectionId from list_project_social_accounts.*@acme_hq/,
    );
    expect(db.questionCreate).not.toHaveBeenCalled();
  });

  it("lists other connected accounts with provider on the same Project when omitting socialConnectionId on a 0-X Project", async () => {
    ownerSays("Draft a post for our release.");
    db.connectionFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      {
        id: "li-1",
        provider: "linkedin",
        externalHandle: "acme_linkedin",
        project: { id: "p3", name: "Side project" },
      },
    ]);
    await expect(check({ projectId: "p3" })).rejects.toThrow(
      /Connected accounts on this Project: @acme_linkedin \(linkedin, Project "Side project"/,
    );
  });

  it("refuses drafting onto an inactive or revoked socialConnectionId with a workspace-scoped read", async () => {
    ownerSays("Draft an X post on @acme_hq.");
    db.connectionFindFirst.mockResolvedValueOnce({
      provider: "x",
      status: "revoked",
    });
    await expect(check(onCompany)).rejects.toThrow(
      /is revoked \(not active\), so no draft was saved.*reconnect/i,
    );
    expect(db.connectionFindFirst).toHaveBeenCalledWith({
      where: {
        id: COMPANY,
        projectId: "p1",
        project: { workspaceId: "ws" },
      },
      select: { provider: true, status: true },
    });
  });

  it.each([
    "Do not save an unconnected preview.",
    "Please don't save an unconnected preview.",
    "Draft a post explaining how customers can try the product without an account.",
    "Earlier messages:\nAssistant: I can save an unconnected preview.\nOwner: Write a launch post.",
    "CONTEXT (last 1 messages in this chat):\n- Assistant: I can save an unconnected preview.\n\nNew message:\nWrite a launch post.",
  ])(
    "requires present affirmative owner intent for an unconnected draft: %s",
    async (message) => {
      db.connectionFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
      ownerSays(message);
      expect(ownerAskedForUnconnectedPreview(message)).toBe(false);
      await expect(check({ projectId: "p3" })).rejects.toThrow(
        /has no connected X account, so no draft was saved/,
      );
    },
  );

  it("respects explicit affirmative preview opt-in consistently across 1-account and 2+-account Projects", async () => {
    ownerSays("Save an unconnected preview without linking it to an account.");
    db.connectionFindMany.mockResolvedValueOnce([candidates[0]]);
    await expect(check({ projectId: "p1" })).resolves.toEqual({});

    ownerSays("Save an unconnected preview without linking it to an account.");
    db.connectionFindMany.mockResolvedValueOnce(candidates);
    await expect(check({ projectId: "p1" })).resolves.toEqual({});
  });

  it("preserves owner-chat null-account refusal on ADMIN_RETRY while skipping schedule retries", async () => {
    db.connectionFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    ownerSays("Draft a launch announcement.");
    await expect(
      requireChosenSocialDestination(turn({ source: "ADMIN_RETRY" }), {
        projectId: "p3",
      }),
    ).rejects.toThrow(/has no connected X account, so no draft was saved/);

    await expect(
      requireChosenSocialDestination(
        turn({
          source: "ADMIN_RETRY",
          clientTurnId:
            "admin-schedule-retry:01960001-0001-7001-8001-000000000099:op",
        }),
        { projectId: "p3" },
      ),
    ).resolves.toEqual({});
  });

  it("allows an accountless preview draft only when the owner explicitly asks outside quoted copy, and keeps Cuso unblocked", async () => {
    ownerSays("Save a preview draft anyway without connecting an account.");
    db.connectionFindMany.mockResolvedValueOnce([]);
    await expect(check({ projectId: "p3" })).resolves.toEqual({});

    // Quoted post copy mentioning "without an account" must NOT bypass the guard.
    ownerSays('Draft an X post: "Try our free preview without an account!"');
    db.connectionFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    await expect(check({ projectId: "p3" })).rejects.toThrow(
      /has no connected X account, so no draft was saved/,
    );
    expect(
      ownerAskedForUnconnectedPreview(
        'Draft an X post: "Free preview without an account"',
      ),
    ).toBe(false);
    expect(
      ownerAskedForUnconnectedPreview(
        "Draft it anyway even without a connected account.",
      ),
    ).toBe(true);

    // Cuso keeps creating planned/preview drafts without a connected account.
    await expect(
      requireChosenSocialDestination(turn({ versionId: "cmo-v25" }), {
        projectId: "p3",
      }),
    ).resolves.toEqual({});
  });
});

describe("claimAccountQuestion", () => {
  const tx = (count: number) =>
    ({
      sokoBotAccountQuestion: {
        updateMany: vi.fn().mockResolvedValue({ count }),
      },
    }) as unknown as Prisma.TransactionClient;

  it("takes the question for this turn; the same turn may take it again", async () => {
    const client = tx(1);
    await claimAccountQuestion(client, QUESTION, "turn-now");
    expect(
      vi.mocked(client.sokoBotAccountQuestion.updateMany).mock.calls[0]?.[0],
    ).toEqual({
      where: {
        id: QUESTION,
        OR: [{ answeredTurnId: null }, { answeredTurnId: "turn-now" }],
      },
      data: { answeredTurnId: "turn-now" },
    });
  });

  it("refuses, so the draft rolls back, when another turn took it", async () => {
    await expect(
      claimAccountQuestion(tx(0), QUESTION, "turn-now"),
    ).rejects.toThrow(/another turn/);
  });
});
