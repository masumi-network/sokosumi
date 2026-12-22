import { describe, expect, it } from "vitest";

import {
  isTaskFollowReturn,
  isWorkspaceReady,
  organizationToActivate,
  SETUP_ASSISTANT_PATH,
  setupAssistantConnectPath,
  setupAssistantPath,
  WORKSPACE_GATE_PATH,
  withoutTaskFollowMarker,
  workspaceAccessFrom,
  workspaceGatePath,
} from "./workspace-gate";

const PERSONAL = { kind: "personal" as const };
const ORGANIZATION = { kind: "organization" as const };
const ORG_A = { kind: "organization" as const, organizationId: "org-a" };
const ORG_B = { kind: "organization" as const, organizationId: "org-b" };

describe("workspace-gate", () => {
  it("exposes the dedicated gate path", () => {
    expect(WORKSPACE_GATE_PATH).toBe("/setup");
  });

  it("treats only ready as product-ready", () => {
    expect(isWorkspaceReady("ready")).toBe(true);
    expect(isWorkspaceReady("pending-invites")).toBe(false);
    expect(isWorkspaceReady("identity-onboarding")).toBe(false);
    expect(isWorkspaceReady(null)).toBe(false);
    expect(isWorkspaceReady(undefined)).toBe(false);
  });

  it("ends setup on a Task only when it was started to follow that Task", () => {
    expect(isTaskFollowReturn("/tasks/task-1?follow=1")).toBe(true);
    expect(isTaskFollowReturn("/tasks/task-1")).toBe(false);
    expect(isTaskFollowReturn("/chat/join/abc?follow=1")).toBe(false);
    expect(isTaskFollowReturn("/")).toBe(false);
    expect(isTaskFollowReturn("/tasks/task-1/edit?follow=1")).toBe(false);
  });

  it("drops only the follow marker when setup ends without a bot", () => {
    expect(withoutTaskFollowMarker("/tasks/task-1?follow=1&tab=files")).toBe(
      "/tasks/task-1?tab=files",
    );
    expect(withoutTaskFollowMarker("/chat/join/abc?follow=1")).toBe(
      "/chat/join/abc?follow=1",
    );
  });

  it("carries a requested page and its query to the gate", () => {
    expect(workspaceGatePath("/chat/join/abc?ref=mail")).toBe(
      "/setup?next=%2Fchat%2Fjoin%2Fabc%3Fref%3Dmail",
    );
  });

  it("ends setup at the assistant step, carrying where the user was going", () => {
    expect(setupAssistantPath("/")).toBe(SETUP_ASSISTANT_PATH);
    expect(setupAssistantPath("/chat/join/abc?ref=mail")).toBe(
      "/setup/assistant?next=%2Fchat%2Fjoin%2Fabc%3Fref%3Dmail",
    );
    expect(setupAssistantConnectPath("/")).toBe("/setup/assistant/connect");
    expect(setupAssistantConnectPath("/tasks")).toBe(
      "/setup/assistant/connect?next=%2Ftasks",
    );
  });

  it.each([
    [
      "a personal workspace",
      [PERSONAL],
      0,
      {
        gate: "ready",
        hasPersonalWorkspace: true,
        hasOrganizationMembership: false,
      },
    ],
    [
      "only an organization, despite invitations",
      [ORGANIZATION],
      2,
      {
        gate: "ready",
        hasPersonalWorkspace: false,
        hasOrganizationMembership: true,
      },
    ],
    [
      "no workspace and invitations",
      [],
      1,
      {
        gate: "pending-invites",
        hasPersonalWorkspace: false,
        hasOrganizationMembership: false,
      },
    ],
    [
      "no workspace and no invitations",
      [],
      0,
      {
        gate: "identity-onboarding",
        hasPersonalWorkspace: false,
        hasOrganizationMembership: false,
      },
    ],
  ] as const)(
    "derives the gate from the workspaces list: %s",
    (_label, workspaces, pendingInvitationCount, access) => {
      expect(
        workspaceAccessFrom({ workspaces, pendingInvitationCount }),
      ).toEqual(access);
    },
  );

  it.each(["", "/"])(
    "sends a request for the app root to the bare gate: %j",
    (requestedPath) => {
      expect(workspaceGatePath(requestedPath)).toBe("/setup");
    },
  );

  it.each([
    [
      "no workspace in scope: the first organization",
      null,
      [ORG_A, ORG_B],
      "org-a",
    ],
    [
      "Core's preferred organization listed second",
      null,
      [ORG_A, { ...ORG_B, preferred: true }],
      "org-b",
    ],
    ["an active organization", "org-b", [ORG_A, ORG_B], null],
    ["a Personal workspace in scope", null, [PERSONAL, ORG_A], null],
    ["no organization to open", null, [], null],
  ] as const)(
    "picks the organization to activate with %s",
    (_label, activeOrganizationId, workspaces, expected) => {
      expect(organizationToActivate(workspaces, activeOrganizationId)).toBe(
        expected,
      );
    },
  );
});
