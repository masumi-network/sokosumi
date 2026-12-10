import { describe, expect, it } from "vitest";

import { inputRefusal } from "./x402-calls";

describe("inputRefusal", () => {
  it("does not run a seller's backtracking regex", () => {
    const listed = {
      resource: "https://agent.example.com/a",
      method: "POST" as const,
      inputSchema: {
        type: "object",
        properties: {
          // A field named "pattern" stays a field.
          pattern: { type: "string", pattern: "^(a+)+$" },
        },
        required: ["pattern"],
      },
    };
    const started = Date.now();
    expect(
      inputRefusal(listed as never, {
        body: { pattern: `${"a".repeat(40)}!` },
      }),
    ).toBeNull();
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(inputRefusal(listed as never, { body: {} })).toMatch(
      "does not fit this resource's input schema",
    );
  });
});
