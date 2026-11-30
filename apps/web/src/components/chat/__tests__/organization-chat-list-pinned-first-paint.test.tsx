import { act, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import {
  listElsewhereMock,
  makeRoom,
  renderOrganizationChatList,
  resetOrganizationChatListMocks,
} from "./organization-chat-list-harness";

// Own file: remembered pins live in module memory, and a test before this one
// would put them in front of the server's.
beforeEach(() => {
  resetOrganizationChatListMocks();
});

describe("Pinned rooms of other workspaces on first paint", () => {
  it("draws the pins the server read before the client read lands", async () => {
    listElsewhereMock.mockImplementation(() => new Promise(() => {}));
    const theirs = makeRoom({
      id: "theirs",
      kind: "channel",
      myAccess: "member",
      organizationId: "org-2",
      organizationName: "Other Org",
      starredAt: new Date("2026-08-01T00:00:00.000Z"),
    });

    renderOrganizationChatList({ elsewherePins: [theirs] });

    let section = screen.getByText("App.Channels.pinned").parentElement;
    while (section && !section.querySelector("ul")) {
      section = section.parentElement;
    }
    expect(
      within(section as HTMLElement)
        .getAllByTestId("room-row")
        .map((row) => row.firstElementChild?.textContent),
    ).toEqual(["theirs"]);
    // Let the list's own room read settle.
    await act(async () => {});
  });
});
