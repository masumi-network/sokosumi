import { describe, expect, it } from "vitest";

import { cmoChatMessage } from "../test-fixtures/cmo";
import {
  cusoText,
  emailThreadRoots,
  toCusoMessages,
  withoutIdMentions,
} from "./chat-messages";

const PICTURE =
  "https://store1.public.blob.vercel-storage.com/users/u1/chats/01a0f500-0000-7000-8000-000000000001/01a0f500-0000-7000-8000-000000000002.png";

const fromOwner = {
  type: "user",
  user: {
    id: "u1",
    name: "Ada",
    email: "ada@acme.io",
    image: null,
    presence: "online",
  },
} as const;

describe("toCusoMessages", () => {
  it("takes the pictures out of the owner's words, and shows a message of pictures alone", () => {
    expect(
      toCusoMessages([
        cmoChatMessage({
          id: "m1",
          sender: fromOwner,
          content: `Use this one.\n\n![team.png](${PICTURE})`,
        }),
        cmoChatMessage({
          id: "m2",
          sender: fromOwner,
          content: `![team.png](${PICTURE})`,
        }),
      ]),
    ).toMatchObject([
      {
        content: "Use this one.",
        pictures: [{ name: "team.png", url: PICTURE }],
      },
      { content: "", pictures: [{ name: "team.png", url: PICTURE }] },
    ]);
  });

  it("never loads a picture from an address that is not ours", () => {
    const content = "![x](https://elsewhere.example/pixel.png)";
    const [message] = toCusoMessages([
      cmoChatMessage({ sender: fromOwner, content }),
    ]);
    expect(message?.content).toBe(content);
    expect(message?.pictures).toBeUndefined();
  });

  it("says a cancelled reply stopped", () => {
    expect(
      toCusoMessages([
        cmoChatMessage({
          content: "",
          metadata: {
            mention_failed: true,
            mention_failure: { kind: "turn_cancelled" },
          },
        }),
      ]),
    ).toMatchObject([
      { fromCuso: true, content: "The reply stopped before it finished." },
    ]);
  });

  it.each([
    undefined,
    { kind: "GatewayInternalServerError", message: "Raw provider diagnostic" },
  ])(
    "shows a safe fallback for an unclassified failed reply (%j)",
    (failure) => {
      expect(
        toCusoMessages([
          cmoChatMessage({
            content: "",
            metadata: { mention_failed: true, mention_failure: failure },
          }),
        ]),
      ).toMatchObject([
        {
          fromCuso: true,
          content:
            "Something went wrong on our side. Try again. If it keeps happening, contact support.",
        },
      ]);
    },
  );

  it("shows the usage-limit reason in place of Cuso's empty failed reply", () => {
    expect(
      toCusoMessages([
        cmoChatMessage({
          content: "",
          metadata: {
            mention_failed: true,
            mention_failure: {
              kind: "ai_budget_exceeded",
              message: "Raw provider diagnostic",
            },
          },
        }),
      ]),
    ).toMatchObject([
      {
        fromCuso: true,
        content:
          "Your assistant has reached its usage limit. It can respond again when the limit is raised or resets.",
      },
    ]);
  });

  it("names a Coworker who writes in Cuso's room, never Sokosumi", () => {
    const [fromCoworker, fromNobody] = toCusoMessages([
      cmoChatMessage({
        id: "c1",
        content: "The research is done.",
        sender: {
          type: "coworker",
          coworker: {
            id: "hannah",
            name: "Hannah",
            slug: "hannah",
            caption: null,
            image: null,
            presence: "online",
          },
        },
      }),
      cmoChatMessage({
        id: "c2",
        content: "A note.",
        createdAt: new Date("2026-10-01T09:04:00Z"),
        sender: { type: "unknown" },
      }),
    ]);
    expect(fromCoworker).toMatchObject({ author: "Hannah", fromCuso: false });
    expect(fromNobody?.author).toBe("Team");
  });

  it("reads the week's competitor moves from Cuso's message, and from nobody else's", () => {
    const metadata = {
      cmo_competitor_week: {
        checkDay: "2026-11-16",
        moves: [
          {
            competitor: "Zcal",
            text: "Zcal added team pages.",
            source: null,
            big: false,
          },
        ],
      },
    };
    const [fromCuso, fromOwner] = toCusoMessages([
      cmoChatMessage({ id: "w1", metadata }),
      cmoChatMessage({
        id: "w2",
        metadata,
        createdAt: new Date("2026-10-01T09:04:00Z"),
        sender: { type: "unknown" },
      }),
    ]);
    expect(fromCuso?.week?.moves).toHaveLength(1);
    expect(fromOwner?.week).toBeNull();
  });
});

describe("email threads", () => {
  const ada = {
    type: "user" as const,
    user: {
      id: "ada",
      name: "Ada",
      email: "ada@acme.com",
      image: null,
      presence: "online" as const,
    },
  };
  const root = cmoChatMessage({
    id: "e1",
    content: "Subject: Next week\n\nCan you plan next week's posts?",
    sender: ada,
    metadata: { source: "email", email_thread_id: "t1" },
    threadReplyCount: 3,
  });
  const answer = cmoChatMessage({
    id: "e2",
    parentMessageId: "e1",
    content: "Here are three posts.",
    createdAt: new Date("2026-10-01T09:05:00Z"),
  });
  const followUp = cmoChatMessage({
    id: "e3",
    parentMessageId: "e1",
    content: "Make the second one shorter.",
    createdAt: new Date("2026-10-01T09:10:00Z"),
    sender: ada,
    metadata: { source: "email", email_thread_id: "t1" },
  });
  const deleted = cmoChatMessage({
    id: "e4",
    parentMessageId: "e1",
    content: "Gone.",
    createdAt: new Date("2026-10-01T09:11:00Z"),
    deletedAt: new Date("2026-10-01T09:12:00Z"),
  });

  it("marks a message that came in by email, and no other", () => {
    const [emailed, typed] = toCusoMessages([
      root,
      cmoChatMessage({
        id: "c1",
        content: "Typed in the chat.",
        createdAt: new Date("2026-10-01T09:04:00Z"),
        sender: ada,
        metadata: { source: "mcp" },
      }),
    ]);
    expect(emailed).toMatchObject({ byEmail: true, fromCuso: false });
    expect(typed?.byEmail).toBe(false);
  });

  it("folds an email thread's replies under its first email, oldest first", () => {
    const [shown] = toCusoMessages([root], {
      e1: [followUp, deleted, answer],
    });
    expect(shown?.replies).toMatchObject([
      { id: "e2", fromCuso: true, content: "Here are three posts." },
      { id: "e3", byEmail: true, content: "Make the second one shorter." },
    ]);
  });

  it("reads replies only for email threads that have them", () => {
    expect(
      emailThreadRoots([
        root,
        answer,
        cmoChatMessage({ id: "quiet", metadata: { source: "email" } }),
        cmoChatMessage({ id: "chat", threadReplyCount: 2 }),
      ]),
    ).toEqual(["e1"]);
  });
});

describe("cusoText", () => {
  it("shows a leaked answer's message and drops the DONE marker", () => {
    expect(
      cusoText(
        '{"kind":"REPORT","message":"Subject changed.","question":null,"observationToolCallIds":[]}',
      ),
    ).toBe("Subject changed.");
    expect(cusoText("DONE: The November batch is ready.")).toBe(
      "The November batch is ready.",
    );
    expect(cusoText("{not json} still words")).toBe("{not json} still words");
  });
});

describe("withoutIdMentions", () => {
  it("drops a mention by id and keeps the words", () => {
    expect(
      withoutIdMentions(
        "@01a1963e-beda-7593-a92e-e7261c344da4 What stood out is the model.",
      ),
    ).toBe("What stood out is the model.");
    expect(
      withoutIdMentions(
        "Thanks @01a1963e-beda-7593-a92e-e7261c344da4:paula for the answer.",
      ),
    ).toBe("Thanks for the answer.");
    expect(
      withoutIdMentions(
        "@5ZJ9yKQy2mhb01UHNIcGDMfiSCltiHYk The plan starts with your tariff.",
      ),
    ).toBe("The plan starts with your tariff.");
  });

  it("leaves handles and emails alone", () => {
    expect(
      withoutIdMentions("Follow @plausiblehq or write hi@plausible.io"),
    ).toBe("Follow @plausiblehq or write hi@plausible.io");
  });
});
