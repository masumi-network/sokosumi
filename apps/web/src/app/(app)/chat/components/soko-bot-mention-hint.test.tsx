import type { ChatRoomMessage } from "@sokosumi/core-client";
import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it, vi } from "vitest";

import messages from "@/messages/en.json";

import { unansweredSokoBotOfRoom } from "./room-helpers";
import { SokoBotMentionHint } from "./soko-bot-mention-hint";

const BOT = {
  id: "01a2262c-0000-7000-8000-000000000001",
  name: "Studio Helper",
  sharedRoomId: "room-1",
};
const room = { id: "room-1", sokoBotMembers: [BOT] };

function message(overrides: Partial<ChatRoomMessage> = {}) {
  return {
    sender: { type: "user", user: { id: "me" } },
    mentions: [],
    deletedAt: null,
    ...overrides,
  } as unknown as ChatRoomMessage;
}

it("names the room's own bot under my latest message that mentions no one", () => {
  expect(unansweredSokoBotOfRoom(room, message(), "me")).toBe(BOT);
});

it.each([
  ["a message that mentions someone", message({ mentions: [{}] as never })],
  [
    "someone else's message",
    message({ sender: { type: "user", user: { id: "ada" } } as never }),
  ],
  [
    "the bot's reply",
    message({ sender: { type: "sokoBot", sokoBot: BOT } as never }),
  ],
  ["a deleted message", message({ deletedAt: new Date() })],
  ["no message", undefined],
])("stays quiet under %s", (_, last) => {
  expect(unansweredSokoBotOfRoom(room, last, "me")).toBeNull();
});

it("stays quiet in a room that is not the bot's own", () => {
  expect(
    unansweredSokoBotOfRoom(
      { id: "room-2", sokoBotMembers: [BOT] },
      message(),
      "me",
    ),
  ).toBeNull();
});

it("says the bot answers when mentioned and puts the mention in the composer", () => {
  const onMention = vi.fn();
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <SokoBotMentionHint sokoBot={BOT} onMention={onMention} />
    </NextIntlClientProvider>,
  );

  // Announced politely; the button sits outside the announcement.
  expect(screen.getByRole("status")).toHaveTextContent(
    "Studio Helper answers when you mention it.",
  );
  expect(screen.getByRole("status")).not.toContainElement(
    screen.getByRole("button"),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Mention Studio Helper" }),
  );
  expect(onMention).toHaveBeenCalledWith(
    "@01a2262c-0000-7000-8000-000000000001:studio-helper",
  );
});

it("keeps an empty status region in place while there is nothing to say", () => {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <SokoBotMentionHint sokoBot={null} onMention={vi.fn()} />
    </NextIntlClientProvider>,
  );

  expect(screen.getByRole("status")).toBeEmptyDOMElement();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});
