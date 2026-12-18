import { afterEach, describe, expect, it, vi } from "vitest";

const create = vi.fn(async () => ({ triggerId: "ti_1" }));
const listActive = vi.fn(async () => ({ items: [] }));
vi.mock("@/clients/composio.client", () => ({
  getComposio: async () => ({ triggers: { create, listActive } }),
}));

import {
  listChangeTriggerPage,
  subscribeChanges,
} from "./connected-calendar-changes";

const connection = {
  integrationId: "integration",
  sokoBotId: "bot",
  provider: "googlecalendar" as const,
  composioAccountId: "ca_1",
};

describe("change trigger call timeouts", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    [Number.POSITIVE_INFINITY, 60_000],
    [55_000, 55_000],
  ])("waits for a create within %d ms left: %d ms", async (left, expected) => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await subscribeChanges(connection, () => left);
    expect(timeout).toHaveBeenCalledWith(expected);
  });

  it("keeps a listing, which request paths make too, at 15 s", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await listChangeTriggerPage(undefined, () => Number.POSITIVE_INFINITY);
    expect(timeout).toHaveBeenCalledWith(15_000);
  });
});
