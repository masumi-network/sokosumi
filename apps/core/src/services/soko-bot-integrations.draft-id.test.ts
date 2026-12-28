import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ default: {} }));

import { draftMessageIdIn } from "./soko-bot-integrations.service";

describe("draftMessageIdIn", () => {
  it("reads a draft's message id however the toolkit wraps it", () => {
    const message = { id: "1a2612cfe7f1b1bc", threadId: "1a224cbb06973d71" };
    expect(draftMessageIdIn({ id: "r-1", message })).toBe("1a2612cfe7f1b1bc");
    expect(draftMessageIdIn({ draft: { id: "r-1", message } })).toBe(
      "1a2612cfe7f1b1bc",
    );
    expect(draftMessageIdIn({ response_data: { draft: { message } } })).toBe(
      "1a2612cfe7f1b1bc",
    );
    expect(
      draftMessageIdIn({ draft_id: "r-1", message_id: "1a2612cfe7f1b1bc" }),
    ).toBe("1a2612cfe7f1b1bc");
    expect(draftMessageIdIn({ id: "r-1" })).toBeNull();
    expect(draftMessageIdIn(null)).toBeNull();
  });
});
