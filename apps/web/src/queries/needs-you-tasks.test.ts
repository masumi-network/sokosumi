import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import {
  isCurrentWait,
  needsYouTasksQueryOptions,
  waitingQuestion,
} from "./needs-you-tasks";

function event(
  id: string,
  comment: string | null,
  extra: Record<string, unknown> = {},
) {
  return { id, comment, status: null, userId: null, ...extra };
}

describe("waitingQuestion", () => {
  it("is the comment that asked for input, not later chatter", () => {
    expect(
      waitingQuestion([
        event("e1", "Write a launch post"),
        event("e2", "Which audience?", { status: "INPUT_REQUIRED" }),
        event("e3", "Following along", { userId: "u2" }),
      ] as never),
    ).toBe("Which audience?");
  });

  it("falls back to the agent's newest comment", () => {
    expect(
      waitingQuestion([
        event("e1", "Brief", { userId: "u1" }),
        event("e2", "Old question"),
        event("e3", "Newest question"),
        event("e4", "My note", { userId: "u1" }),
      ] as never),
    ).toBe("Newest question");
  });

  it("is null when the agent said nothing", () => {
    expect(
      waitingQuestion([event("e1", "Brief", { userId: "u1" })] as never),
    ).toBeNull();
  });

  it("reads only the current wait, never an earlier ask", () => {
    expect(
      waitingQuestion([
        event("e1", "Which audience?", { status: "INPUT_REQUIRED" }),
        event("e2", "Bakeries", { userId: "u1" }),
        event("e3", null, { status: "RUNNING" }),
        event("e4", null, { status: "INPUT_REQUIRED" }),
      ] as never),
    ).toBeNull();
  });

  it("finds the question asked just before the current wait began", () => {
    expect(
      waitingQuestion([
        event("e1", "Old question", { status: "INPUT_REQUIRED" }),
        event("e2", null, { status: "RUNNING" }),
        event("e3", "Which city?"),
        event("e4", null, { status: "INPUT_REQUIRED" }),
      ] as never),
    ).toBe("Which city?");
  });
});

describe("isCurrentWait", () => {
  const since = "2026-11-19T10:00:00.000Z";

  it("is true while the newest status event is the listed ask", () => {
    expect(
      isCurrentWait(
        [
          event("e1", null, {
            status: "RUNNING",
            createdAt: "2026-11-19T09:00:00.000Z",
          }),
          event("e2", "Which city?", {
            status: "INPUT_REQUIRED",
            createdAt: since,
          }),
          event("e3", "Note", {
            userId: "u1",
            createdAt: "2026-11-19T10:05:00.000Z",
          }),
        ] as never,
        since,
      ),
    ).toBe(true);
  });

  it("is false once the Task has resumed", () => {
    expect(
      isCurrentWait(
        [
          event("e1", "Which city?", {
            status: "INPUT_REQUIRED",
            createdAt: since,
          }),
          event("e2", null, {
            status: "RUNNING",
            createdAt: "2026-11-19T10:05:00.000Z",
          }),
        ] as never,
        since,
      ),
    ).toBe(false);
  });

  it("is false when a newer ask replaced the listed one", () => {
    expect(
      isCurrentWait(
        [
          event("e1", "Which city?", {
            status: "INPUT_REQUIRED",
            createdAt: since,
          }),
          event("e2", null, {
            status: "RUNNING",
            createdAt: "2026-11-19T10:05:00.000Z",
          }),
          event("e3", "Which date?", {
            status: "INPUT_REQUIRED",
            createdAt: "2026-11-19T10:10:00.000Z",
          }),
        ] as never,
        since,
      ),
    ).toBe(false);
  });
});

const networkReads = vi.hoisted(() => ({ tasks: vi.fn(), summary: vi.fn() }));
vi.mock("@/lib/clients/core.browser.client", () => ({
  getNetworkCoreClient: (network: string) => ({
    getTasks: (query: unknown) => networkReads.tasks(network, query),
    getTasksSummary: (query: unknown) => networkReads.summary(network, query),
  }),
}));

it("retains twin Task counts and every page under the captured Network", async () => {
  networkReads.tasks.mockImplementation((network, query) =>
    Promise.resolve({
      data: [
        {
          id: query.cursor ? "second" : "same-task",
          jobsCount: network === "mainnet" ? 1 : 9,
        },
      ],
      meta: { pagination: { nextCursor: query.cursor ? null : "next" } },
    }),
  );
  networkReads.summary.mockResolvedValue({ data: { awaitingInput: 2 } });
  const client = new QueryClient();
  const main = needsYouTasksQueryOptions(
    "user",
    "organization",
    true,
    "mainnet",
  );
  const preprod = needsYouTasksQueryOptions(
    "user",
    "organization",
    true,
    "preprod",
  );
  expect(main.queryKey).toEqual([
    "needs-you-tasks",
    "user",
    "organization",
    true,
  ]);
  expect(main.staleTime).toBe(0);
  expect(main.refetchInterval).toBe(30_000);
  await client.fetchQuery(main);
  await client.fetchQuery(preprod);
  expect(
    client.getQueryData(main.queryKey)?.tasks.map((row) => row.jobsCount),
  ).toEqual([1, 1]);
  expect(
    client.getQueryData(preprod.queryKey)?.tasks.map((row) => row.jobsCount),
  ).toEqual([9, 9]);
  expect(
    networkReads.tasks.mock.calls.map(([network, query]) => [
      network,
      query.cursor ?? null,
    ]),
  ).toEqual([
    ["mainnet", null],
    ["mainnet", "next"],
    ["preprod", null],
    ["preprod", "next"],
  ]);
  await client.invalidateQueries({ queryKey: preprod.queryKey });
  expect(client.getQueryState(main.queryKey)?.isInvalidated).toBe(false);
  client.clear();
});
