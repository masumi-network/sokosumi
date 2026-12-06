import { describe, expect, it } from "vitest";
import { linkTodo, openTodos } from "./document-todos";

describe("openTodos", () => {
  it("lists open checkbox lines with their line numbers", () => {
    const text = [
      "# Kickoff",
      "- [ ] Send the deck to Anna",
      "- [x] Book the room",
      "  * [ ]  Draft the budget ",
      "Plain line",
    ].join("\n");
    expect(openTodos(text)).toEqual([
      { line: 2, text: "Send the deck to Anna" },
      { line: 4, text: "Draft the budget" },
    ]);
  });

  it("skips lines that already link a Task, so a retry makes no duplicates", () => {
    expect(
      openTodos("- [ ] Call the bank [Task](/tasks/abc)\n- [ ] Pay rent"),
    ).toEqual([{ line: 2, text: "Pay rent" }]);
  });

  it("keeps a code block open until its own fence closes it", () => {
    const text = [
      "~~~markdown",
      "```",
      "- [ ] example inside a tilde fence",
      "```",
      "~~~",
      "````",
      "```",
      "```` not a closing fence",
      "- [ ] still inside the four-backtick fence",
      "````",
      "- [ ] Real to-do",
    ].join("\n");
    expect(openTodos(text)).toEqual([{ line: 11, text: "Real to-do" }]);
  });

  it("skips an indented code block but keeps a task nested in a list", () => {
    const text = [
      "Run this:",
      "",
      "    - [ ] command example",
      "",
      "- Launch",
      "    - [ ] Nested to-do",
    ].join("\n");
    expect(openTodos(text)).toEqual([{ line: 6, text: "Nested to-do" }]);
  });

  it("skips empty checkboxes and checkboxes inside code blocks", () => {
    expect(openTodos("- [ ] \n```\n- [ ] not a todo\n```")).toEqual([]);
  });
});

describe("linkTodo", () => {
  it("appends the Task link to the line, keeping its text", () => {
    expect(linkTodo("- [ ] Pay rent  ", "SPR-4", "/tasks/abc")).toBe(
      "- [ ] Pay rent [SPR-4](/tasks/abc)",
    );
  });
});
