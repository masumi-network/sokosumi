import type { Session } from "@sokosumi/utils";
import { dehydrate, hydrate, QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UnAuthenticatedError } from "@/lib/auth/errors";
import { getJobQueryOptions } from "@/queries/jobs";
import { getJobQueryKey } from "./jobs";

const getJobMock = vi.fn();

vi.mock("@/lib/actions/job/get-job.action", () => ({
  getJob: (...args: unknown[]) => getJobMock(...args),
}));

describe("getJobQueryOptions", () => {
  beforeEach(() => {
    getJobMock.mockReset();
  });

  it("calls the getJob server action with the job id", async () => {
    const job = { id: "job-1", credits: 42 };
    getJobMock.mockResolvedValue(job);

    const options = getJobQueryOptions("job-1", {
      user: { id: "user-1" },
    } as Session);

    const queryFn = options.queryFn;
    if (!queryFn) {
      throw new Error("queryFn is required");
    }

    await expect(queryFn({} as never)).resolves.toBe(job);
    expect(getJobMock).toHaveBeenCalledWith({
      jobId: "job-1",
      expectedNetwork: "mainnet",
    });
    expect(options.refetchOnWindowFocus).toBe(false);
  });

  it("throws UnAuthenticatedError when there is no session", async () => {
    const options = getJobQueryOptions("job-1", null);

    const queryFn = options.queryFn;
    if (!queryFn) {
      throw new Error("queryFn is required");
    }

    await expect(queryFn({} as never)).rejects.toBeInstanceOf(
      UnAuthenticatedError,
    );
    expect(getJobMock).not.toHaveBeenCalled();
  });

  it("propagates errors thrown by the getJob action", async () => {
    getJobMock.mockRejectedValue(new UnAuthenticatedError());

    const options = getJobQueryOptions("job-1", {
      user: { id: "user-1" },
    } as Session);

    const queryFn = options.queryFn;
    if (!queryFn) {
      throw new Error("queryFn is required");
    }

    await expect(queryFn({} as never)).rejects.toBeInstanceOf(
      UnAuthenticatedError,
    );
  });
});

describe("Job Network cache identity", () => {
  it("reuses legacy Mainnet hydration and keeps equal-id Preprod entries separate", async () => {
    const server = new QueryClient();
    const mainnet = {
      id: "same-job",
      name: "Mainnet",
      createdAt: new Date("2026-01-01"),
      events: ["main-event"],
    };
    const preprod = { ...mainnet, name: "Preprod", events: ["preprod-event"] };
    server.setQueryData(getJobQueryKey(mainnet.id, "mainnet"), mainnet);
    server.setQueryData(getJobQueryKey(preprod.id, "preprod"), preprod);
    const browser = new QueryClient({
      defaultOptions: { queries: { staleTime: 60_000 } },
    });
    hydrate(browser, dehydrate(server));
    const session = { user: { id: "user-1" } } as Session;
    getJobMock.mockClear();
    expect(getJobQueryKey(mainnet.id)).toEqual(["jobs", mainnet.id]);
    expect(
      await browser.fetchQuery(
        getJobQueryOptions(mainnet.id, session, "mainnet"),
      ),
    ).toEqual(mainnet);
    expect(
      await browser.fetchQuery(
        getJobQueryOptions(preprod.id, session, "preprod"),
      ),
    ).toEqual(preprod);
    expect(
      await browser.fetchQuery(
        getJobQueryOptions(mainnet.id, session, "mainnet"),
      ),
    ).toEqual(mainnet);
    expect(getJobMock).not.toHaveBeenCalled();
    await browser.invalidateQueries({
      queryKey: getJobQueryKey(mainnet.id, "preprod"),
    });
    expect(
      browser.getQueryState(getJobQueryKey(mainnet.id))?.isInvalidated,
    ).toBe(false);
    expect(
      browser.getQueryState(getJobQueryKey(mainnet.id, "preprod"))
        ?.isInvalidated,
    ).toBe(true);
    expect(
      browser.getQueryData<typeof mainnet>(getJobQueryKey(mainnet.id))
        ?.createdAt,
    ).toBeInstanceOf(Date);
    server.clear();
    browser.clear();
  });

  it("settles a delayed Mainnet read only into its captured key", async () => {
    const held = Promise.withResolvers<{ id: string; name: string }>();
    getJobMock.mockImplementation(({ expectedNetwork }) =>
      expectedNetwork === "mainnet"
        ? held.promise
        : Promise.resolve({ id: "same-job", name: "Preprod" }),
    );
    const browser = new QueryClient();
    const session = { user: { id: "user-1" } } as Session;
    const old = browser.fetchQuery(
      getJobQueryOptions("same-job", session, "mainnet"),
    );
    await browser.fetchQuery(
      getJobQueryOptions("same-job", session, "preprod"),
    );
    held.resolve({ id: "same-job", name: "Mainnet" });
    await old;
    expect(browser.getQueryData(getJobQueryKey("same-job", "preprod"))).toEqual(
      { id: "same-job", name: "Preprod" },
    );
    expect(browser.getQueryData(getJobQueryKey("same-job"))).toEqual({
      id: "same-job",
      name: "Mainnet",
    });
    browser.clear();
  });
});

it("cancels a masked stale-Network action error without retrying its old key", async () => {
  getJobMock.mockReset();
  getJobMock.mockRejectedValue(
    Object.assign(new Error("Server error"), {
      digest: "QUERY_NETWORK_CHANGED",
    }),
  );
  const client = new QueryClient();
  const options = getJobQueryOptions(
    "same",
    { user: { id: "user" } } as Session,
    "mainnet",
  );
  client.setQueryData(getJobQueryKey("same", "preprod"), {
    id: "same",
    name: "Preprod",
  });
  await expect(
    client.fetchQuery({ ...options, retry: 3 }),
  ).rejects.toMatchObject({ name: "Error" });
  expect(getJobMock).toHaveBeenCalledTimes(1);
  expect(client.getQueryState(options.queryKey)?.fetchFailureCount).toBe(0);
  expect(client.getQueryData(getJobQueryKey("same", "preprod"))).toEqual({
    id: "same",
    name: "Preprod",
  });
  client.clear();
});
