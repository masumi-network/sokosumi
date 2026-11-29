import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestQueryProvider } from "@/test/query-provider";
import { RoomMessageTaskLinkCards } from "./room-message-task-link-cards";

vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: { user: { id: "reader" }, session: { activeOrganizationId: "org" } },
  }),
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("@/app/tasks/components/task-card", () => ({
  TaskCard: ({ task }: { task: { name: string; status: string } }) => (
    <p>{`${task.name} · ${task.status}`}</p>
  ),
}));

function respond(byRef: Record<string, { status: number; body?: unknown }>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const ref = decodeURIComponent(String(input).split("/")[3] ?? "");
    const answer = byRef[ref] ?? { status: 404 };
    return new Response(JSON.stringify(answer.body ?? null), {
      status: answer.status,
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderCards(content: string) {
  return render(
    <TestQueryProvider>
      <RoomMessageTaskLinkCards content={content} />
    </TestQueryProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("RoomMessageTaskLinkCards", () => {
  it("shows the card of a Task the reader can open", async () => {
    const fetchMock = respond({
      "SOK-12": { status: 200, body: { name: "Fix login", status: "RUNNING" } },
    });
    renderCards("Have a look\n\n[SOK-12 Fix login](/tasks/SOK-12)");
    expect(await screen.findByText("Fix login · RUNNING")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/tasks/SOK-12/card",
      expect.objectContaining({ credentials: "same-origin" }),
    );
  });

  it("shows nothing for a Task the reader cannot open", async () => {
    const fetchMock = respond({ "SOK-99": { status: 200, body: null } });
    const { container } = renderCards("[SOK-99 Hidden](/tasks/SOK-99)");
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(
      container.querySelector('[data-testid="room-message-task-links"]')
        ?.childElementCount,
    ).toBe(0);
  });

  it("reads nothing for a message without a standalone Task link", () => {
    const fetchMock = respond({});
    const { container } = renderCards("See [this](/tasks/SOK-1) today");
    expect(container.innerHTML).toBe("");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
