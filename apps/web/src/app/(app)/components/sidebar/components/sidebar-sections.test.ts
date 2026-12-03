// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { documentOpenFromFiles, sidebarSection } from "./sidebar-sections";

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
