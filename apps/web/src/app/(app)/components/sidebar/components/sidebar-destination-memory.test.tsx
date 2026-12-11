import { beforeEach, describe, expect, it } from "vitest";
import {
  readSidebarDestination,
  rememberSidebarDestination,
} from "./sidebar-destination-memory";
import {
  type NavGroup,
  resolveSidebarDestination,
  type SidebarDestinationAccess,
  visibleSidebarDestinations,
} from "./sidebar-sections";

const alice = { userId: "alice", organizationId: "org-a" };

function resolve(
  group: NavGroup,
  scope = alice,
  access: SidebarDestinationAccess = {},
) {
  return resolveSidebarDestination(
    visibleSidebarDestinations(access),
    group,
    readSidebarDestination(scope, group),
  )?.href;
}

describe("remembered sidebar destinations", () => {
  beforeEach(() => localStorage.clear());

  it("uses the first visible destination for an unvisited section", () => {
    expect(resolve("work")).toBe("/tasks");
    expect(resolve("records")).toBe("/drive");
    expect(resolve("company")).toBe("/company");
    expect(resolve("marketing")).toBe("/studio");
  });

  it.each([
    [
      "company",
      "company-fundraising",
      "/company",
      "/company/fundraising",
      { companyManage: true },
    ],
    [
      "company",
      "company-profile",
      "/company",
      "/company/profile",
      { companyManage: true },
    ],
    [
      "marketing",
      "newsletter",
      "/studio",
      "/newsletter",
      { newsletterEnabled: true },
    ],
  ] as const)(
    "rechecks visibility for %s / %s",
    (group, saved, fallback, href, access) => {
      rememberSidebarDestination(alice, group, saved);
      expect(resolve(group, alice, access)).toBe(href);
      expect(resolve(group)).toBe(fallback);
    },
  );

  it("remembers each workspace and section independently", () => {
    const otherWorkspace = { ...alice, organizationId: "org-b" };
    rememberSidebarDestination(alice, "company", "company-holidays");
    rememberSidebarDestination(alice, "marketing", "social");
    expect(resolve("company", otherWorkspace)).toBe("/company");
    rememberSidebarDestination(otherWorkspace, "company", "company-team");

    expect(resolve("company")).toBe("/company/holidays");
    expect(resolve("marketing")).toBe("/social");
    expect(resolve("company", otherWorkspace)).toBe("/company/team");
    expect(resolve("marketing", otherWorkspace)).toBe("/studio");
    expect(resolve("company", { ...alice, userId: "bob" })).toBe("/company");
  });
});
