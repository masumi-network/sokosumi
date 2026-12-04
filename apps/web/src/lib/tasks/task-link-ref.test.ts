import { describe, expect, it } from "vitest";
import { taskLinkRef } from "./task-link-ref";

describe("taskLinkRef", () => {
  it("reads relative and Sokosumi Task links", () => {
    expect(taskLinkRef("/tasks/SOK-12")).toBe("SOK-12");
    expect(taskLinkRef("https://app.sokosumi.com/tasks/SOK-12-fix?x=1")).toBe(
      "SOK-12-fix",
    );
  });

  it("reads a link to the page's own host only when asked", () => {
    const href = "https://preview-1.vercel.app/tasks/SOK-3";
    expect(taskLinkRef(href)).toBeNull();
    expect(taskLinkRef(href, "preview-1.vercel.app")).toBe("SOK-3");
    expect(taskLinkRef(href, "other.vercel.app")).toBeNull();
  });

  it("ignores other sites, other pages and the archive", () => {
    for (const href of [
      "https://evil.example/tasks/SOK-1",
      "//evil.example/tasks/SOK-1",
      "/tasks/archived",
      "/tasks/SOK-1/edit",
      "/projects/p1",
      "/tasks/%E0%A4%A",
    ])
      expect(taskLinkRef(href, "app.sokosumi.com")).toBeNull();
  });
});
