import { beforeEach, describe, expect, it, vi } from "vitest";

import { labelThread, unlabelThread } from "./labels";

const m = vi.hoisted(() => ({
  cache: new Map<string, string>(),
  labels: new Map<string, string>(),
  created: 0,
  createFails: false,
}));

vi.mock("@/lib/cuso-email/redis", () => ({
  readCache: vi.fn(async (key: string) => m.cache.get(key) ?? null),
  writeCache: vi.fn(async (key: string, value: string) => {
    m.cache.set(key, value);
  }),
}));

vi.mock("@/clients/email.client", () => ({
  listInboxLabels: vi.fn(async () => Object.fromEntries(m.labels)),
  createInboxLabel: vi.fn(async (_inbox: string, name: string) => {
    if (m.createFails) {
      m.labels.set(name, "raced-id");
      throw Object.assign(new Error("exists"), { statusCode: 422 });
    }
    m.created += 1;
    const id = `label-${m.created}`;
    m.labels.set(name, id);
    return id;
  }),
  addInboxThreadLabels: vi.fn(async () => undefined),
  removeInboxThreadLabel: vi.fn(async () => undefined),
}));

const client = await import("@/clients/email.client");

beforeEach(() => {
  m.cache.clear();
  m.labels.clear();
  m.created = 0;
  m.createFails = false;
  vi.mocked(client.listInboxLabels).mockClear();
  vi.mocked(client.addInboxThreadLabels).mockClear();
  vi.mocked(client.removeInboxThreadLabel).mockClear();
});

describe("thread labels", () => {
  it("creates a missing label once and caches the map", async () => {
    await labelThread("inbox", "thread-1", ["unknown-sender"]);
    await labelThread("inbox", "thread-2", ["unknown-sender"]);

    expect(m.created).toBe(1);
    expect(client.addInboxThreadLabels).toHaveBeenLastCalledWith({
      inboxId: "inbox",
      threadId: "thread-2",
      labelIds: ["label-1"],
    });
    // The first use lists, creates and lists again; the second reads Redis.
    expect(client.listInboxLabels).toHaveBeenCalledTimes(2);
  });

  it("adds several outcomes in one call", async () => {
    m.labels.set("unknown-sender", "a");
    m.labels.set("reply-capped", "b");
    await labelThread("inbox", "thread-1", ["unknown-sender", "reply-capped"]);
    expect(client.addInboxThreadLabels).toHaveBeenCalledOnce();
    expect(client.addInboxThreadLabels).toHaveBeenCalledWith({
      inboxId: "inbox",
      threadId: "thread-1",
      labelIds: ["a", "b"],
    });
  });

  it("reads the list again when another instance created the label first", async () => {
    m.createFails = true;
    await labelThread("inbox", "thread-1", ["gave-up"]);
    expect(client.addInboxThreadLabels).toHaveBeenCalledWith(
      expect.objectContaining({ labelIds: ["raced-id"] }),
    );
  });

  it("removes a label only when the inbox has it", async () => {
    await unlabelThread("inbox", "thread-1", "needs-choice");
    expect(client.removeInboxThreadLabel).not.toHaveBeenCalled();

    m.labels.set("needs-choice", "n");
    m.cache.clear();
    vi.mocked(client.removeInboxThreadLabel).mockRejectedValueOnce(
      Object.assign(new Error("gone"), { statusCode: 404 }),
    );
    await expect(
      unlabelThread("inbox", "thread-1", "needs-choice"),
    ).resolves.toBeUndefined();
  });
});
