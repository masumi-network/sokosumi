import type { UserWorkspace } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";
import { serializedNetworkCookie } from "@/test-fixtures/network-cookie";
import {
  findPreprodWorkspace,
  formatNetworkChoice,
  networkFromWorkspaces,
  parseNetworkChoice,
  readNetworkChoice,
} from "./network-choice";

const WORKSPACE_A = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c01";
const WORKSPACE_B = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c02";
const PERSONAL = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c03";

function workspace(overrides: Partial<UserWorkspace>): UserWorkspace {
  return {
    id: WORKSPACE_A,
    kind: "organization",
    name: "Workspace",
    organizationId: "org-a",
    slug: "org-a",
    logo: null,
    websiteUrl: null,
    role: null,
    memberCount: 2,
    enabledSocialProviders: [],
    preferred: false,
    canUsePreprod: true,
    ...overrides,
  };
}

describe("parseNetworkChoice", () => {
  it("reads preprod:<uuid>", () => {
    expect(parseNetworkChoice(`preprod:${WORKSPACE_A}`)).toEqual({
      workspaceId: WORKSPACE_A,
    });
    expect(parseNetworkChoice(`preprod:${WORKSPACE_A.toUpperCase()}`)).toEqual({
      workspaceId: WORKSPACE_A.toUpperCase(),
    });
  });

  it.each([
    ["an absent cookie", undefined],
    ["a null value", null],
    ["an empty value", ""],
    ["mainnet", "mainnet"],
    ["preprod alone", "preprod"],
    ["preprod with an empty id", "preprod:"],
    ["a second colon", `preprod:${WORKSPACE_A}:x`],
    ["an id that is not a UUID", "preprod:workspace-a"],
    ["a UUID with a trailing character", `preprod:${WORKSPACE_A}0`],
    ["another prefix", `mainnet:${WORKSPACE_A}`],
    ["a capitalised prefix", `Preprod:${WORKSPACE_A}`],
    ["a bare UUID", WORKSPACE_A],
    ["a value over 64 characters", `preprod:${WORKSPACE_A}${"0".repeat(30)}`],
  ])("reads %s as Mainnet", (_name, value) => {
    expect(parseNetworkChoice(value)).toBeNull();
  });

  it("round-trips formatNetworkChoice", () => {
    expect(parseNetworkChoice(formatNetworkChoice(WORKSPACE_B))).toEqual({
      workspaceId: WORKSPACE_B,
    });
  });
});

describe("findPreprodWorkspace", () => {
  it("is the active Workspace's row only when it may use Preprod", () => {
    const withAccess = workspace({});
    expect(findPreprodWorkspace("org-a", [withAccess])).toBe(withAccess);
    expect(
      findPreprodWorkspace("org-a", [workspace({ canUsePreprod: false })]),
    ).toBeNull();
    expect(findPreprodWorkspace("org-b", [withAccess])).toBeNull();
  });
});

describe("networkFromWorkspaces", () => {
  const choiceA = { workspaceId: WORKSPACE_A };

  it("is preprod for a listed active Workspace with access and a matching id", () => {
    expect(networkFromWorkspaces(choiceA, "org-a", [workspace({})])).toBe(
      "preprod",
    );
  });

  it("is mainnet when the active Workspace is listed without access", () => {
    expect(
      networkFromWorkspaces(choiceA, "org-a", [
        workspace({ canUsePreprod: false }),
      ]),
    ).toBe("mainnet");
  });

  it("is mainnet when the active Workspace is not listed", () => {
    expect(
      networkFromWorkspaces(choiceA, "org-z", [
        workspace({}),
        workspace({ id: WORKSPACE_B, organizationId: "org-b" }),
      ]),
    ).toBe("mainnet");
  });

  it("is mainnet when the cookie names another Workspace than the active one", () => {
    expect(
      networkFromWorkspaces(choiceA, "org-b", [
        workspace({}),
        workspace({ id: WORKSPACE_B, organizationId: "org-b" }),
      ]),
    ).toBe("mainnet");
  });

  it("is mainnet without a choice", () => {
    expect(networkFromWorkspaces(null, "org-a", [workspace({})])).toBe(
      "mainnet",
    );
  });

  it("reads the personal Workspace through a null active organization", () => {
    const personal = workspace({
      id: PERSONAL,
      kind: "personal",
      organizationId: null,
      slug: null,
    });
    expect(
      networkFromWorkspaces({ workspaceId: PERSONAL }, null, [
        workspace({}),
        personal,
      ]),
    ).toBe("preprod");
    expect(
      networkFromWorkspaces({ workspaceId: PERSONAL }, null, [
        workspace({}),
        { ...personal, canUsePreprod: false },
      ]),
    ).toBe("mainnet");
  });
});

describe("readNetworkChoice", () => {
  it("reads what the framework's serializer wrote", () => {
    expect(
      readNetworkChoice(`theme=dark; ${serializedNetworkCookie(WORKSPACE_A)}`),
    ).toEqual({ workspaceId: WORKSPACE_A });
  });

  it.each([
    null,
    undefined,
    "",
    "theme=dark",
    "sokosumi_network=",
    "sokosumi_network=preprod%3",
    `sokosumi_network=preprod%253A${WORKSPACE_A}`,
    `sokosumi_network=preprod%3A${WORKSPACE_A}%3Ax`,
    `sokosumi_network=%FF%3A${WORKSPACE_A}`,
    `sokosumi_network=preprod%3A${WORKSPACE_A}${"%30".repeat(400)}`,
  ])("is no choice for a bad cookie (case %#) and never throws", (cookie) => {
    expect(readNetworkChoice(cookie)).toBeNull();
  });
});
