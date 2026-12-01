import { ChatRoomSokoBotScope } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";
import { SOKO_BOT_ROUTE } from "@/lib/soko-bot/constants";
import { makeRoom, makeUser } from "./__tests__/chat-room-fixtures";
import { sokoBotSettingsHrefOfDirect } from "./direct-room-participants";

const ownPersonalBot = {
  id: "bot-own",
  name: "Joseph",
  caption: null,
  image: null,
  avatarSeed: null,
  ownerUserId: "me",
  scope: ChatRoomSokoBotScope.PERSONAL,
  sharedRoomId: null,
  presence: "online" as const,
};

const teammatePersonalBot = {
  ...ownPersonalBot,
  id: "bot-teammate",
  name: "Ava",
  ownerUserId: "user-2",
};

const sharedWorkspaceBot = {
  ...ownPersonalBot,
  id: "bot-workspace",
  name: "Team Bot",
  ownerUserId: null,
  scope: ChatRoomSokoBotScope.WORKSPACE,
};

const sharedProjectBot = {
  ...sharedWorkspaceBot,
  id: "bot-project",
  name: "Project Bot",
  scope: ChatRoomSokoBotScope.PROJECT,
};

describe("sokoBotSettingsHrefOfDirect", () => {
  it("links own personal Soko Bot DM to the personal assistant route", () => {
    const room = makeRoom({
      kind: "direct",
      organizationId: "org-1",
      userMembers: [makeUser("me")],
      sokoBotMembers: [ownPersonalBot],
    });
    expect(sokoBotSettingsHrefOfDirect(room, "me")).toBe(SOKO_BOT_ROUTE);
  });

  it("links own personal Soko Bot DM in personal workspace too", () => {
    const room = makeRoom({
      kind: "direct",
      organizationId: null,
      userMembers: [makeUser("me")],
      sokoBotMembers: [ownPersonalBot],
    });
    expect(sokoBotSettingsHrefOfDirect(room, "me")).toBe(SOKO_BOT_ROUTE);
  });

  it.each([
    ["workspace", sharedWorkspaceBot, "/soko-bots/bot-workspace"],
    ["project", sharedProjectBot, "/soko-bots/bot-project"],
  ])(
    "links shared %s Soko Bot DM for an organization member to its console route",
    (_label, bot, expected) => {
      const room = makeRoom({
        kind: "direct",
        organizationId: "org-1",
        myAccess: "member",
        userMembers: [makeUser("me")],
        sokoBotMembers: [bot],
      });
      expect(sokoBotSettingsHrefOfDirect(room, "me")).toBe(expected);
    },
  );

  it("hides settings for another teammate's personal Soko Bot DM", () => {
    const room = makeRoom({
      kind: "direct",
      userMembers: [makeUser("me")],
      sokoBotMembers: [teammatePersonalBot],
    });
    expect(sokoBotSettingsHrefOfDirect(room, "me")).toBeNull();
  });

  it("hides settings for a guest or org-less shared Soko Bot room", () => {
    const guestRoom = makeRoom({
      kind: "direct",
      organizationId: "org-1",
      myAccess: "guest",
      userMembers: [makeUser("me", "guest")],
      sokoBotMembers: [sharedWorkspaceBot],
    });
    const personalWsRoom = makeRoom({
      kind: "direct",
      organizationId: null,
      myAccess: "member",
      userMembers: [makeUser("me")],
      sokoBotMembers: [sharedWorkspaceBot],
    });
    const ownedSharedBot = makeRoom({
      kind: "direct",
      organizationId: "org-1",
      myAccess: "member",
      userMembers: [makeUser("me")],
      sokoBotMembers: [{ ...sharedWorkspaceBot, ownerUserId: "me" }],
    });
    expect(sokoBotSettingsHrefOfDirect(guestRoom, "me")).toBeNull();
    expect(sokoBotSettingsHrefOfDirect(personalWsRoom, "me")).toBeNull();
    expect(sokoBotSettingsHrefOfDirect(ownedSharedBot, "me")).toBeNull();
  });

  it("hides settings for channels, group/self/read-only DMs, human DMs, and coworker DMs", () => {
    const channel = makeRoom({
      kind: "channel",
      userMembers: [makeUser("me")],
      sokoBotMembers: [ownPersonalBot],
    });
    const groupDirect = makeRoom({
      kind: "direct",
      isGroupDirect: true,
      userMembers: [makeUser("me"), makeUser("user-2")],
      sokoBotMembers: [ownPersonalBot],
    });
    const selfDirect = makeRoom({
      kind: "direct",
      isSelfDirect: true,
      userMembers: [makeUser("me")],
      sokoBotMembers: [ownPersonalBot],
    });
    const readOnlyDirect = makeRoom({
      kind: "direct",
      isReadOnly: true,
      userMembers: [makeUser("me")],
      sokoBotMembers: [ownPersonalBot],
    });
    const humanDirect = makeRoom({
      kind: "direct",
      userMembers: [makeUser("me"), makeUser("user-2")],
    });
    const coworkerDirect = makeRoom({
      kind: "direct",
      userMembers: [makeUser("me")],
      coworkerMembers: [
        {
          id: "coworker-1",
          slug: "marketer",
          name: "Marketer",
          caption: null,
          image: null,
          presence: "online",
        },
      ],
    });

    for (const room of [
      channel,
      groupDirect,
      selfDirect,
      readOnlyDirect,
      humanDirect,
      coworkerDirect,
    ]) {
      expect(sokoBotSettingsHrefOfDirect(room, "me")).toBeNull();
    }
    expect(
      sokoBotSettingsHrefOfDirect(
        makeRoom({
          kind: "direct",
          userMembers: [makeUser("me")],
          sokoBotMembers: [ownPersonalBot],
        }),
        null,
      ),
    ).toBeNull();
  });
});
