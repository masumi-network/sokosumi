import { describe, expect, it } from "vitest";
import { standaloneTaskLinkRefs } from "./room-message-task-links";

const ID = "3f6c2b1a-9d4e-4c3b-8a2f-1e5d7c9b0a11";

describe("standaloneTaskLinkRefs", () => {
  it("finds the Task link Send to chat posts under its note", () => {
    expect(
      standaloneTaskLinkRefs(
        `Can you check this?\n\n[SOK-12 Fix login](/tasks/${ID})`,
      ),
    ).toEqual([ID]);
  });

  it("reads identifier links and Sokosumi URLs pasted on their own line", () => {
    expect(
      standaloneTaskLinkRefs(
        "https://app.sokosumi.com/tasks/SOK-12-fix-login\n[x](https://sokosumi.com/tasks/SOK-13?tab=result)",
      ),
    ).toEqual(["SOK-12-fix-login", "SOK-13"]);
  });

  it("leaves a link inside a sentence as a link", () => {
    expect(
      standaloneTaskLinkRefs(`See [this task](/tasks/${ID}) before Friday.`),
    ).toEqual([]);
  });

  it("ignores other sites, other pages and the archive", () => {
    expect(
      standaloneTaskLinkRefs(
        [
          "https://evil.example/tasks/SOK-1",
          "[a](/tasks/archived)",
          "[b](/tasks/archived/SOK-2)",
          "[c](/projects/p1)",
          "[d](//evil.example/tasks/SOK-3)",
          "https://app.sokosumi.com/tasks/SOK-4/edit",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("ignores links inside code", () => {
    expect(
      standaloneTaskLinkRefs("```\nhttps://sokosumi.com/tasks/SOK-5\n```"),
    ).toEqual([]);
  });

  it("names each Task once and at most three", () => {
    expect(
      standaloneTaskLinkRefs(
        ["SOK-1", "SOK-1", "SOK-2", "SOK-3", "SOK-4"]
          .map((ref) => `https://sokosumi.com/tasks/${ref}`)
          .join("\n"),
      ),
    ).toEqual(["SOK-1", "SOK-2", "SOK-3"]);
  });

  it("skips a link whose path does not decode and reads on", () => {
    expect(
      standaloneTaskLinkRefs(
        "https://sokosumi.com/tasks/SOK-%E0%A4%A\nhttps://sokosumi.com/tasks/SOK-7",
      ),
    ).toEqual(["SOK-7"]);
  });
});
