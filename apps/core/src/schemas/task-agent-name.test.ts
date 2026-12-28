import { expect, it } from "vitest";
import { taskAgentHeaders } from "./task-agent-name";

const key = "x-sokosumi-agent-name";

it("allows omission and normalizes a per-call label before measuring it", () => {
  expect(taskAgentHeaders.parse({})).toEqual({});
  const raw = "  " + "e\u0301".repeat(80) + " ";
  expect(
    taskAgentHeaders.parse({ [key]: "UTF-8''" + encodeURIComponent(raw) })[key],
  ).toBe("é".repeat(80));
});

it.each([
  "",
  "  ",
  "x".repeat(81),
  "\nAgent",
  "a\tb",
  "a\u2028b",
  "a\u202eb",
  "UTF-8''%00",
  "UTF-8''%GG",
])("rejects invalid agent name %j", (value) => {
  expect(taskAgentHeaders.safeParse({ [key]: value }).success).toBe(false);
});
