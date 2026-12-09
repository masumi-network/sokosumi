// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import en from "@/messages/en.json";
import {
  documentOpenFromFiles,
  NAV_GROUPS,
  sidebarSection,
  visibleSidebarDestinations,
} from "./sidebar-sections";

describe("sidebarSection for a Document", () => {
  it("stays in Records, on Files, when opened from Files", () => {
    expect(sidebarSection("/drive")).toBe("records");
    expect(sidebarSection("/documents/abc")).toBe("records");
    expect(documentOpenFromFiles("/documents/abc")).toBe(true);
  });

  it("stays where the reader was when opened from a project or a chat", () => {
    expect(sidebarSection("/projects/p1")).toBe("work");
    expect(sidebarSection("/documents/abc")).toBe("work");
    expect(documentOpenFromFiles("/documents/abc")).toBe(false);
    expect(sidebarSection("/chat/c1")).toBe("chats");
    expect(sidebarSection("/documents/abc")).toBe("chats");
  });
});

// No column row leads there, so the rail is what shows where the reader is.
describe("sidebarSection for Connected calendars", () => {
  it("keeps the Calendar rail icon current", () => {
    expect(sidebarSection("/calendar/connections")).toBe("calendar");
  });
});

// A desktop column row named like its rail icon only repeats the rail.
describe("desktop sidebar rows", () => {
  const labels = en.App.Sidebar.Content.MenuItems;
  // shortcut: Agents still has an "Agents" row; drop this once the owner decides.
  const known = new Set(["agentsNav"]);

  it.each(NAV_GROUPS.map(({ id }) => id))(
    "repeat no rail label in the %s column",
    (group) => {
      const repeats = visibleSidebarDestinations({
        newsletterEnabled: true,
        companyManage: true,
      })
        .filter(
          (row) =>
            row.group === group &&
            !known.has(row.labelKey) &&
            labels[row.labelKey] === labels.groups[group],
        )
        .map((row) => row.key);
      expect(repeats).toEqual([]);
    },
  );
});
