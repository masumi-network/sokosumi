import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHAT_HEALTHY_REFRESH_MS } from "@/components/chat/chat-refresh-scheduler";
import { resetChatReadThrottleForTests } from "@/lib/chat/chat-read-throttle";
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

const CARD = { name: "Fix login", status: "RUNNING" };

type Answer = { status: number; body?: unknown };

function respond(byRef: Record<string, Answer | Answer[]>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const ref = decodeURIComponent(String(input).split("/")[3] ?? "");
    const answers = byRef[ref] ?? { status: 404 };
    // A list answers one read after another, then repeats its last answer.
    const answer = Array.isArray(answers)
      ? ((answers.length > 1 ? answers.shift() : answers[0]) as Answer)
      : answers;
    return new Response(JSON.stringify(answer.body ?? null), {
      status: answer.status,
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderCards(content: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RoomMessageTaskLinkCards content={content} />
    </QueryClientProvider>,
  );
  return { ...view, client };
}

/** Every card read has answered and React has rendered the answers. */
async function settled(client: QueryClient) {
  await waitFor(() => expect(client.isFetching()).toBe(0));
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetChatReadThrottleForTests();
});

/** Fake clock that still lets promises and React settle; window in front. */
function fakeClock(focused: boolean) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  resetChatReadThrottleForTests();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.spyOn(document, "hasFocus").mockReturnValue(focused);
}

describe("RoomMessageTaskLinkCards", () => {
  it("shows the card of a Task the reader can open", async () => {
    const fetchMock = respond({ "SOK-12": { status: 200, body: CARD } });
    renderCards("Have a look\n\n[SOK-12 Fix login](/tasks/SOK-12)");
    expect(await screen.findByText("Fix login · RUNNING")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/tasks/SOK-12/card?workspace=org",
      expect.objectContaining({ credentials: "same-origin" }),
    );
  });

  it("shows nothing for a Task the reader cannot open", async () => {
    const fetchMock = respond({ "SOK-99": { status: 200, body: null } });
    const { container, client } = renderCards("[SOK-99 Hidden](/tasks/SOK-99)");
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await settled(client);
    expect(
      container.querySelector('[data-testid="room-message-task-links"]')
        ?.childElementCount,
    ).toBe(0);
  });

  it.each([
    ["the reader lost access", { status: 200, body: null }],
    ["the check failed", { status: 503 }],
  ])("drops a shown card when %s", async (_case, later) => {
    respond({ "SOK-12": [{ status: 200, body: CARD }, later] });
    const { client } = renderCards("[SOK-12 Fix login](/tasks/SOK-12)");
    expect(await screen.findByText("Fix login · RUNNING")).toBeTruthy();
    await act(() => client.invalidateQueries());
    await settled(client);
    expect(screen.queryByText("Fix login · RUNNING")).toBeNull();
  });

  it("reads nothing for a message without a standalone Task link", () => {
    const fetchMock = respond({});
    const { container } = renderCards("See [this](/tasks/SOK-1) today");
    expect(container.innerHTML).toBe("");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("hides a card at the next minute's re-check once access is gone", async () => {
    fakeClock(true);
    const fetchMock = respond({
      "SOK-12": [
        { status: 200, body: CARD },
        { status: 200, body: null },
      ],
    });
    const { client } = renderCards("[SOK-12 Fix login](/tasks/SOK-12)");
    expect(await screen.findByText("Fix login · RUNNING")).toBeTruthy();

    await act(() => vi.advanceTimersByTimeAsync(CHAT_HEALTHY_REFRESH_MS));
    await settled(client);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Fix login · RUNNING")).toBeNull();
  });

  it("withdraws a card whose access went unconfirmed past its time", async () => {
    // A background window: the re-check waits, so the card must not stay up.
    fakeClock(false);
    const fetchMock = respond({ "SOK-12": { status: 200, body: CARD } });
    renderCards("[SOK-12 Fix login](/tasks/SOK-12)");
    expect(await screen.findByText("Fix login · RUNNING")).toBeTruthy();

    await act(() => vi.advanceTimersByTimeAsync(90_000));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Fix login · RUNNING")).toBeNull();
  });
});
