import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticationContext } from "@/middleware/auth";
import {
  createTaskScheduleTestApp,
  jsonRequest,
} from "@/test-fixtures/task-schedule-app";

const m = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("@/middleware/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/middleware/auth")>()),
  authMiddleware: async (_c: unknown, next: () => Promise<void>) => next(),
}));
vi.mock("@/services/seo-key-connections.service", () => ({
  getSeoKeyConnection: vi.fn(),
  saveSeoConnectionKey: m.save,
}));

import { mountSeoConnectionRoutes } from "./connections";

const KEY = "a-secret-key";
const person = {
  actor: "user",
  userId: "user-1",
  organizationId: null,
  role: "user",
} as const;
const session: AuthenticationContext = {
  ...person,
  sessionId: "session-1",
  authenticationMethod: "session",
};
const put = (body: unknown, auth = session, provider = "plausible") =>
  createTaskScheduleTestApp(mountSeoConnectionRoutes, auth).request(
    `http://localhost/connections/${provider}/key`,
    jsonRequest("PUT", body),
  );

describe("PUT /seo/connections/{provider}/key", () => {
  beforeEach(() => {
    m.save.mockReset().mockResolvedValue({
      provider: "plausible",
      name: "Plausible",
      status: "connected",
      source: "native",
    });
  });

  it("saves the trimmed key of the person at the keyboard and does not return it", async () => {
    const response = await put({ key: ` ${KEY}\n` });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.text()).not.toContain(KEY);
    expect(m.save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ userId: "user-1" }),
      "plausible",
      { key: KEY },
    );
  });

  it("refuses an API key or OAuth sign-in, which has no browser session", async () => {
    expect((await put({ key: KEY }, person)).status).toBe(403);
    expect(m.save).not.toHaveBeenCalled();
  });

  it("refuses a malformed key without repeating it, and a Google source", async () => {
    for (const key of [
      `${KEY} two words`,
      `${KEY}\u00e9`,
      "",
      "k".repeat(5000),
    ]) {
      const response = await put({ key });
      expect(response.status).toBe(422);
      if (key) expect(await response.text()).not.toContain(key);
    }
    const named = await put({ key: KEY, [KEY]: 1 });
    expect(named.status).toBe(422);
    expect((await put({ key: KEY }, session, "ga4")).status).toBe(422);
    expect(m.save).not.toHaveBeenCalled();
  });
});
