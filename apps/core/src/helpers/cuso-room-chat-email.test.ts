import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildCusoRoomChatEmail,
  type CusoRoom,
  cusoRoomOf,
} from "./cuso-room-chat-email";

const m = vi.hoisted(() => ({
  env: {} as Record<string, string | undefined>,
  botFind: vi.fn(),
  messageFind: vi.fn(),
}));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return { ...actual, getEnv: () => ({ ...actual.getEnv(), ...m.env }) };
});
vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBot: { findFirst: m.botFind },
    chatRoomMessage: { findFirst: m.messageFind },
  },
}));

const EMAIL_ON = {
  CMO_APP_BASE_URL: "https://app.cmo.example",
  CUSO_EMAIL_FROM: "cuso@cmo.example",
  CUSO_EMAIL_INBOX_ID: "1d6d290f-2aca-4de9-86ea-e9e83c8e4964",
  RESEND_INBOUND_WEBHOOK_SECRET: "whsec_test",
};
const NAMES_SOKOSUMI = /sokosumi/i;

function room(overrides: Partial<CusoRoom> = {}): CusoRoom {
  return {
    appUrl: "https://app.cmo.example/chat?project=project-1",
    business: "acme.com",
    byCuso: true,
    from: "Cuso <cuso@cmo.example>",
    replies: true,
    ...overrides,
  };
}

beforeEach(() => {
  m.env = { ...EMAIL_ON };
  m.botFind.mockReset();
  m.messageFind.mockReset();
});

describe("cusoRoomOf", () => {
  it("is null for a room no Cuso shares, so Sokosumi's email stays", async () => {
    m.botFind.mockResolvedValue(null);

    expect(await cusoRoomOf("room-1", "message-1")).toBeNull();
    expect(m.messageFind).not.toHaveBeenCalled();
    expect(m.botFind).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          sharedRoomId: "room-1",
          versionId: expect.anything(),
        }),
      }),
    );
  });

  it("links the Cuso's chat in CMO and knows when he wrote the message", async () => {
    m.botFind.mockResolvedValue({
      id: "bot-1",
      project: { id: "project-1", websiteUrl: "https://www.acme.com/about" },
    });
    m.messageFind.mockResolvedValue({ senderSokoBotId: "bot-1" });

    expect(await cusoRoomOf("room-1", "message-1")).toEqual({
      appUrl: "https://app.cmo.example/chat?project=project-1",
      business: "acme.com",
      byCuso: true,
      from: "Cuso <cuso@cmo.example>",
      replies: true,
    });
  });

  it("says a teammate wrote, and that no reply reaches Cuso with email off", async () => {
    // Cuso's address is set but his inbox is not: CMO's own sender, on his domain.
    m.env = {
      ...EMAIL_ON,
      CUSO_EMAIL_INBOX_ID: undefined,
      RESEND_FROM_EMAIL: "no-reply@sokosumi.example",
    };
    m.botFind.mockResolvedValue({
      id: "bot-1",
      project: { id: "project-1", websiteUrl: "https://acme.com" },
    });
    m.messageFind.mockResolvedValue({ senderSokoBotId: null });

    const found = await cusoRoomOf("room-1", "message-1");

    expect(found?.byCuso).toBe(false);
    expect(found?.replies).toBe(false);
    expect(found?.from).toBe("CMO.XYZ <noreply@cmo.example>");
  });

  it("reads no message for a row that lost it", async () => {
    m.botFind.mockResolvedValue({
      id: "bot-1",
      project: { id: "project-1", websiteUrl: "https://acme.com" },
    });

    expect((await cusoRoomOf("room-1", null))?.byCuso).toBe(false);
    expect(m.messageFind).not.toHaveBeenCalled();
  });
});

describe("buildCusoRoomChatEmail", () => {
  const input = {
    messageParams: {
      authorName: "Cuso",
      messagePreview: "Done. The launch video goes out Thursday.",
    },
    recipientEmail: "maya@acme.com",
    recipientName: "Maya",
    tag: "notification",
    unreadCount: null,
  };

  it("sends from Cuso, so a reply reaches him, and never names Sokosumi", async () => {
    const email = await buildCusoRoomChatEmail(room(), input);

    expect(email.from).toBe("Cuso <cuso@cmo.example>");
    expect(email.to).toBe("maya@acme.com");
    expect(email.tag).toBe("notification");
    expect(email.subject).toBe("Cuso answered you about acme.com");
    expect(email.headers).toEqual({
      "Auto-Submitted": "auto-generated",
      "X-Auto-Response-Suppress": "OOF, AutoReply",
    });
    expect(email.html).toContain(
      'href="https://app.cmo.example/chat?project=project-1"',
    );
    expect(email.text).toContain("Reply to this email");
    for (const part of [email.subject, email.html, email.text ?? ""])
      expect(part).not.toMatch(NAMES_SOKOSUMI);
  });

  it("counts a digest of unread messages", async () => {
    const email = await buildCusoRoomChatEmail(room(), {
      ...input,
      unreadCount: 4,
    });

    expect(email.subject).toBe("4 new messages in your chat for acme.com");
    expect(email.text).toContain("The latest:");
  });

  // A preview is held back for an unresolved mention; who wrote is still known.
  it("names the author of a message it may not quote", async () => {
    const fromLena = await buildCusoRoomChatEmail(room({ byCuso: false }), {
      ...input,
      messageParams: { authorName: "Lena" },
    });
    const fromCuso = await buildCusoRoomChatEmail(room(), {
      ...input,
      messageParams: { authorName: "Cuso" },
    });

    expect(fromLena.subject).toBe("Lena wrote in your chat for acme.com");
    expect(fromLena.text).toContain("Cuso and Lena see it there.");
    expect(fromCuso.subject).toBe("Cuso answered you about acme.com");
  });

  it("says someone wrote when the row has neither author nor quote", async () => {
    const email = await buildCusoRoomChatEmail(room({ byCuso: false }), {
      ...input,
      messageParams: {},
    });

    expect(email.subject).toBe("Someone wrote in your chat for acme.com");
  });

  it("sends as CMO.XYZ without the reply panel when email is off", async () => {
    const email = await buildCusoRoomChatEmail(
      room({ from: "CMO.XYZ <noreply@cmo.example>", replies: false }),
      input,
    );

    expect(email.from).toBe("CMO.XYZ <noreply@cmo.example>");
    expect(email.headers).toBeUndefined();
    expect(email.text).not.toContain("Reply to this email");
  });
});
