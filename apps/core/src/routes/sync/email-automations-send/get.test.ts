import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

import mount from "./get";

const m = vi.hoisted(() => ({
  handleSyncRequest: vi.fn(),
  sendDueEmailAutomations: vi.fn(),
}));

vi.mock("../handler.js", () => ({
  handleSyncRequest: m.handleSyncRequest,
}));
vi.mock("@/services/email-automations-send.service", () => ({
  sendDueEmailAutomations: m.sendDueEmailAutomations,
}));

beforeEach(() => {
  vi.resetAllMocks();
  m.sendDueEmailAutomations.mockResolvedValue(undefined);
  m.handleSyncRequest.mockImplementation(
    async (
      c: { json: (body: unknown, status?: number) => Response },
      _key: string,
      work: (context: { shouldContinue: () => boolean }) => Promise<void>,
    ) => {
      await work({ shouldContinue: () => true });
      return c.json({ ok: true }, 200);
    },
  );
});

describe("GET /sync/email-automations-send", () => {
  it("runs sendDueEmailAutomations through handleSyncRequest", async () => {
    const app = new Hono();
    mount(app);

    const response = await app.request(
      "http://localhost/email-automations-send",
    );
    expect(response.status).toBe(200);
    expect(m.handleSyncRequest).toHaveBeenCalledWith(
      expect.anything(),
      "email-automations-send-sync",
      expect.any(Function),
      { errorDetail: "safe-fields" },
    );
    expect(m.sendDueEmailAutomations).toHaveBeenCalledOnce();
  });
});
