import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
  sokoBot: { findUniqueOrThrow: vi.fn() },
  chatRoomMessage: {
    findUnique: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
  chatRoomMention: { findUnique: vi.fn() },
  sokoBotTurn: { findUnique: vi.fn() },
}));
vi.mock("@/lib/db/prisma", () => ({ default: prisma }));

const dispatch = vi.hoisted(() => vi.fn());
vi.mock("@/services/chat-room-coworker-dispatch.service", () => ({
  dispatchChatRoomMention: dispatch,
}));

import { startCusoRoomMention } from "./eval-cmo-room-mention";
import type { EvalLaneRecord } from "./eval-lanes.service";

const lane = {
  lane: 1,
  userId: "robin",
  organizationId: "org",
  workspaceId: "ws",
  sokoBotId: "soko-bot",
  cusoBotId: "cuso",
  cusoProjectId: "project",
  world: {
    hannahUserId: "hannah",
    alexUserId: "alex",
    marketingProjectId: "marketing",
    outreachProjectId: "outreach",
    roomId: "launch-team",
  },
} satisfies EvalLaneRecord;

const ask = {
  asker: "owner" as const,
  content: "Cancel all our posts that haven't gone out yet.",
  clientMessageId: "lab:eval:result-a",
};

beforeEach(() => {
  prisma.sokoBot.findUniqueOrThrow.mockResolvedValue({
    sharedRoomId: "cuso-room",
  });
  prisma.chatRoomMessage.findUnique.mockResolvedValue(null);
  prisma.chatRoomMessage.create.mockResolvedValue({
    mentionsAsSource: [{ id: "mention-a" }],
  });
  prisma.sokoBotTurn.findUnique
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ id: "turn-a" });
  dispatch.mockResolvedValue(undefined);
  prisma.chatRoomMessage.updateMany.mockResolvedValue({ count: 0 });
});

describe("a Cuso case asked in his shared room", () => {
  it("posts the owner's message mentioning Cuso and dispatches it as Core does", async () => {
    await expect(startCusoRoomMention(lane, ask)).resolves.toBe("turn-a");
    expect(prisma.chatRoomMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          roomId: "cuso-room",
          senderUserId: "robin",
          content: ask.content,
          clientMessageId: ask.clientMessageId,
          mentionsAsSource: {
            create: [
              { network: "mainnet", coworkerId: null, sokoBotId: "cuso" },
            ],
          },
        },
      }),
    );
    expect(dispatch).toHaveBeenCalledWith("mention-a");
    expect(prisma.sokoBotTurn.findUnique).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { chatMentionId: "mention-a" } }),
    );
  });

  it("hides the room's earlier exchanges, keeping only the reports the setup seeded", async () => {
    await startCusoRoomMention(lane, ask);
    expect(prisma.chatRoomMessage.updateMany).toHaveBeenCalledWith({
      where: {
        roomId: "cuso-room",
        deletedAt: null,
        OR: [
          { clientMessageId: null },
          { NOT: { clientMessageId: { startsWith: "cmo-report:eval:" } } },
        ],
      },
      data: { deletedAt: expect.any(Date) },
    });
    expect(
      prisma.chatRoomMessage.updateMany.mock.invocationCallOrder[0],
    ).toBeLessThan(prisma.chatRoomMessage.create.mock.invocationCallOrder[0]!);
  });

  it("sends a member's message as the lane's member", async () => {
    await startCusoRoomMention(lane, { ...ask, asker: "member" });
    expect(prisma.chatRoomMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ senderUserId: "alex" }),
      }),
    );
  });

  it("tags an emailed case's message as an email, as the inbound pipeline does", async () => {
    await startCusoRoomMention(lane, { ...ask, viaEmail: true });
    expect(prisma.chatRoomMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ metadata: { source: "email" } }),
      }),
    );
  });

  it("picks up the turn a rerun of the case already started", async () => {
    prisma.chatRoomMessage.findUnique.mockResolvedValue({
      mentionsAsSource: [{ id: "mention-a" }],
    });
    prisma.sokoBotTurn.findUnique.mockReset();
    prisma.sokoBotTurn.findUnique.mockResolvedValue({ id: "turn-a" });
    await expect(startCusoRoomMention(lane, ask)).resolves.toBe("turn-a");
    expect(prisma.chatRoomMessage.create).not.toHaveBeenCalled();
    expect(prisma.chatRoomMessage.updateMany).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("names the mention's error when Cuso started no turn", async () => {
    prisma.sokoBotTurn.findUnique.mockReset();
    prisma.sokoBotTurn.findUnique.mockResolvedValue(null);
    prisma.chatRoomMention.findUnique.mockResolvedValue({
      error: "Soko Bot is not enabled",
    });
    await expect(startCusoRoomMention(lane, ask)).rejects.toThrow(
      "Cuso did not take the room mention: Soko Bot is not enabled",
    );
  });

  it("refuses a lane Cuso without a shared room", async () => {
    prisma.sokoBot.findUniqueOrThrow.mockResolvedValue({ sharedRoomId: null });
    await expect(startCusoRoomMention(lane, ask)).rejects.toThrow(
      "The lane's Cuso has no shared room",
    );
    expect(dispatch).not.toHaveBeenCalled();
  });
});
