import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getTasksMock, getNetworkCoreClientMock, viewer, network } = vi.hoisted(
  () => ({
    getTasksMock: vi.fn(),
    getNetworkCoreClientMock: vi.fn(),
    viewer: { id: "viewer-1" },
    network: { current: "mainnet" },
  }),
);

vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({ data: { user: { id: viewer.id } } }),
}));
vi.mock("@/contexts/core-network-context", () => ({
  useCoreNetwork: () => network.current,
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  useFormatter: () => ({
    dateTime: (date: Date) => date.toISOString().slice(0, 10),
  }),
}));
vi.mock("@/lib/clients/core.browser.client", () => ({
  getNetworkCoreClient: getNetworkCoreClientMock,
}));

import { HandOutNote } from "./hand-out-note";

/** Core answers "due on or before" totals: up to the day, then up to the day before. */
function totals(upTo: number, before: number) {
  getTasksMock.mockImplementation(async ({ dueOnTo }: { dueOnTo: string }) => ({
    data: [],
    meta: { pagination: { total: dueOnTo === "2026-12-09" ? upTo : before } },
  }));
}

function renderNote(away?: { from: string; to: string }) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <HandOutNote
        away={away}
        day="2026-12-09"
        name="Ben"
        userId="user-2"
        workspaceId="ws-1"
      />
    </QueryClientProvider>,
  );
}

describe("HandOutNote", () => {
  beforeEach(() => {
    getTasksMock.mockReset();
    getNetworkCoreClientMock.mockReset();
    getNetworkCoreClientMock.mockReturnValue({
      getTasks: getTasksMock,
    });
    viewer.id = "viewer-1";
    network.current = "mainnet";
  });

  it("counts the member's open Tasks due that very day", async () => {
    totals(5, 3);
    renderNote();
    expect(
      await screen.findByText(
        'dueThatDay {"name":"Ben","count":2,"date":"2026-12-09"}',
      ),
    ).toBeInTheDocument();
    expect(getTasksMock).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: "workspace",
        assigneeUserId: "user-2",
        dueOnTo: "2026-12-08",
        limit: 1,
        includeSubtasks: "true",
      }),
    );
  });

  it("loads a fresh count for each viewer and Network", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: 60_000 } },
    });
    const note = () => (
      <QueryClientProvider client={client}>
        <HandOutNote
          day="2026-12-09"
          name="Ben"
          userId="user-2"
          workspaceId="ws-1"
        />
      </QueryClientProvider>
    );
    totals(5, 3);
    const { rerender } = render(note());
    expect(await screen.findByText(/"count":2/)).toBeInTheDocument();

    viewer.id = "viewer-2";
    totals(4, 3);
    rerender(note());
    expect(await screen.findByText(/"count":1/)).toBeInTheDocument();

    network.current = "preprod";
    totals(6, 3);
    rerender(note());
    expect(await screen.findByText(/"count":3/)).toBeInTheDocument();
    expect(getNetworkCoreClientMock).toHaveBeenLastCalledWith(
      "preprod",
      expect.objectContaining({ client }),
    );
  });

  it("names the original Team cell member and date in the leave note", async () => {
    totals(0, 0);
    renderNote({ from: "2026-12-08", to: "2026-12-12" });
    expect(
      await screen.findByText(
        'awayOnCellDay {"name":"Ben","date":"2026-12-09"}',
      ),
    ).toBeInTheDocument();
  });

  it("shows nothing on a free day with no leave", async () => {
    totals(1, 1);
    const { container } = renderNote();
    await vi.waitFor(() => expect(getTasksMock).toHaveBeenCalledTimes(2));
    expect(container).toBeEmptyDOMElement();
  });
});
