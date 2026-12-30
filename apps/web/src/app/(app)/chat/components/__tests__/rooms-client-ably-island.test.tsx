import "./rooms-client-harness";
import { use } from "react";
import { expect, it, vi } from "vitest";
import {
  InsideAbly,
  renderRoomsClient,
  useChatRoomRealtimeMock,
} from "./rooms-client-harness";

vi.mock("../room-search-panel", () => ({ RoomSearchPanel: () => null }));
vi.mock("../room-session-composer", () => ({
  RoomSessionComposer: () => null,
}));

// The app has no Ably provider at its root, so the open room brings its own.
it("listens to the open room inside its own Ably provider", () => {
  const seen = new Set<boolean>();
  useChatRoomRealtimeMock.mockImplementation(() => {
    seen.add(use(InsideAbly));
  });

  renderRoomsClient();

  expect([...seen]).toEqual([true]);
});
