import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getTasksMock } = vi.hoisted(() => ({ getTasksMock: vi.fn() }));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  useFormatter: () => ({
    dateTime: (date: Date) => date.toISOString().slice(0, 10),
  }),
}));
vi.mock("@/lib/clients/core.browser.client", () => ({
  getBrowserCoreClient: () => ({}),
}));
vi.mock("@sokosumi/core-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/core-client")>()),
  getTasks: (args: unknown) => getTasksMock(args),
}));

import { HandOutNote } from "./hand-out-note";

/** Core answers "due on or before" totals: up to the day, then up to the day before. */
function totals(upTo: number, before: number) {
  getTasksMock.mockImplementation(
    async ({ query }: { query: { dueOnTo: string } }) => {
      return {
        data: {
          data: [],
          meta: {
            pagination: {
              total: query.dueOnTo === "2026-12-09" ? upTo : before,
            },
          },
        },
      };
    },
  );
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
  });

  it("counts the member's open Tasks due that very day", async () => {
    totals(5, 3);
    renderNote();
    expect(
      await screen.findByText('dueThatDay {"name":"Ben","count":2}'),
    ).toBeInTheDocument();
    expect(getTasksMock).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({
          scope: "workspace",
          assigneeUserId: "user-2",
          dueOnTo: "2026-12-08",
          limit: 1,
        }),
      }),
    );
  });

  it("says the member is away over the due date", async () => {
    totals(0, 0);
    renderNote({ from: "2026-12-08", to: "2026-12-12" });
    expect(await screen.findByText(/^overDue /)).toBeInTheDocument();
  });

  it("shows nothing on a free day with no leave", async () => {
    totals(1, 1);
    const { container } = renderNote();
    await vi.waitFor(() => expect(getTasksMock).toHaveBeenCalledTimes(2));
    expect(container).toBeEmptyDOMElement();
  });
});
