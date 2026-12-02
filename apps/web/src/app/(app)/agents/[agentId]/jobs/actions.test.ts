import { beforeEach, describe, expect, it, vi } from "vitest";

const read = vi.hoisted(() => vi.fn());
vi.mock("@/app/agents/[agentId]/jobs/_lib/get-cached-my-jobs", () => ({
  getOwnedAgentJobsPage: read,
}));

import { loadMoreOwnedAgentJobs } from "./actions";

beforeEach(() => read.mockReset());
it.each(["mainnet", "preprod"] as const)(
  "carries the captured %s identity to pagination",
  async (network) => {
    read.mockResolvedValue({ jobs: [], nextCursor: null, total: 0 });
    await loadMoreOwnedAgentJobs(" agent ", " cursor ", network);
    expect(read).toHaveBeenCalledWith("agent", "cursor", network);
  },
);

describe("legacy pagination", () => {
  it("retains the invalid-input result without reading", async () => {
    expect(await loadMoreOwnedAgentJobs(" ", "cursor")).toEqual({
      jobs: [],
      nextCursor: null,
    });
    expect(read).not.toHaveBeenCalled();
  });
});
