import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join("/")}` : key,
}));

const { core, toast } = vi.hoisted(() => ({
  core: {
    open: [] as { id: string; turnId: string; server: string; tool: string }[],
    resolve: vi.fn(),
  },
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/actions/soko-bot/action", () => ({
  listMySokoBotUncertainActionsAction: async () => ({
    ok: true,
    value: core.open,
  }),
  resolveMySokoBotUncertainActionAction: core.resolve,
}));

import { SokoBotUncertainActions } from "./soko-bot-uncertain-actions";

const action = (id: string, turnId: string) => ({
  id,
  turnId,
  server: "Linear",
  tool: "create_issue",
  createdAt: "2026-12-19T10:00:00.000Z",
});

function renderChips(turnId: string) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SokoBotUncertainActions metadata={{ soko_bot: { turn_id: turnId } }} />
    </QueryClientProvider>,
  );
}

describe("SokoBotUncertainActions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    core.open = [action("a-1", "turn-1"), action("a-2", "turn-2")];
    core.resolve.mockImplementation(async ({ actionId, outcome }) => {
      core.open = core.open.filter((entry) => entry.id !== actionId);
      return { ok: true, value: { ...action(actionId, "turn-1"), outcome } };
    });
  });

  it("shows the uncertain write of this turn only", async () => {
    renderChips("turn-1");

    expect(await screen.findByText("title:Linear/create_issue")).toBeTruthy();
    expect(screen.getAllByText("title:Linear/create_issue")).toHaveLength(1);
  });

  it("shows nothing for a turn without one", async () => {
    core.open = [action("a-2", "turn-2")];
    renderChips("turn-1");

    await waitFor(() =>
      expect(screen.queryByText("title:Linear/create_issue")).toBeNull(),
    );
  });

  it.each([
    ["ran", "RAN", "settledRan"],
    ["didNotRun", "DID_NOT_RUN", "settledDidNotRun"],
  ])("settles it with %s and then hides it", async (button, outcome, note) => {
    renderChips("turn-1");

    fireEvent.click(await screen.findByRole("button", { name: button }));

    await waitFor(() =>
      expect(core.resolve).toHaveBeenCalledWith({ actionId: "a-1", outcome }),
    );
    await waitFor(() =>
      expect(screen.queryByText("title:Linear/create_issue")).toBeNull(),
    );
    expect(toast.success).toHaveBeenCalledWith(note);
  });

  it("keeps it and says so when the answer is not saved", async () => {
    core.resolve.mockResolvedValue({
      ok: false,
      error: { code: "X", message: "" },
    });
    renderChips("turn-1");

    fireEvent.click(await screen.findByRole("button", { name: "ran" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("error"));
    expect(screen.getByText("title:Linear/create_issue")).toBeTruthy();
  });
});
