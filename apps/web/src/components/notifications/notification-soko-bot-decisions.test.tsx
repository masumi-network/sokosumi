import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { listDecisions, resolveDecision } = vi.hoisted(() => ({
  listDecisions: vi.fn(),
  resolveDecision: vi.fn(),
}));
vi.mock("@sokosumi/core-client", async (load) => ({
  ...(await load<typeof import("@sokosumi/core-client")>()),
  listMySokoBotDecisions: listDecisions,
}));
vi.mock("@/lib/clients/core.browser.client", () => ({
  getBrowserCoreClient: () => ({}),
}));
vi.mock("@/lib/actions/soko-bot/action", () => ({
  resolveSokoBotDecisionAction: resolveDecision,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: {
      user: { id: "u1" },
      session: { activeOrganizationId: "org_1" },
    },
  }),
}));
vi.mock("next-intl", () => {
  const t = Object.assign(
    (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    { has: () => false },
  );
  return {
    useTranslations: () => t,
    useFormatter: () => ({ dateTime: () => "soon" }),
  };
});
vi.mock("@/lib/utils/notification-time", () => ({
  useNotificationTimeFormatter: () => () => "now",
}));

import { NotificationSokoBotDecisions } from "./notification-soko-bot-decisions";

function renderRows() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <NotificationSokoBotDecisions />
    </QueryClientProvider>,
  );
}

function decision(id: string, sokoBotName: string | null = "Jarvis") {
  return {
    id,
    turnId: `turn-${id}`,
    toolName: "create_task",
    proposal: { name: "Write the launch post" },
    reason: "Shall I create the launch post Task?",
    status: "PENDING" as const,
    expiresAt: new Date("2026-12-10T10:00:00Z"),
    resolvedAt: null,
    resultingEntityId: null,
    createdAt: new Date("2026-12-09T10:00:00Z"),
    updatedAt: new Date("2026-12-09T10:00:00Z"),
    sokoBotId: "bot-1",
    sokoBotName,
  };
}

function waiting(decisions: ReturnType<typeof decision>[]) {
  return { data: { data: { decisions, total: decisions.length } } };
}

beforeEach(() => {
  listDecisions.mockReset();
  resolveDecision.mockReset();
});

describe("NotificationSokoBotDecisions", () => {
  it("lists what the bot asks with a link to its chat", async () => {
    listDecisions.mockResolvedValue(waiting([decision("d1")]));
    renderRows();

    expect(
      await screen.findByText("Shall I create the launch post Task?"),
    ).toBeVisible();
    expect(screen.getByRole("heading")).toHaveTextContent(
      'heading {"count":1}',
    );
    expect(screen.getByText(/byline \{"bot":"Jarvis"\}/)).toBeVisible();
    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      "/soko-bots/bot-1",
    );
  });

  it("approves on the bot that asked and reads the list again", async () => {
    listDecisions
      .mockResolvedValueOnce(waiting([decision("d1")]))
      .mockResolvedValue(waiting([]));
    resolveDecision.mockResolvedValue({ ok: true, data: {} });
    renderRows();

    await userEvent.click(
      await screen.findByRole("button", { name: "accept" }),
    );

    expect(resolveDecision).toHaveBeenCalledWith({
      botId: "bot-1",
      decisionId: "d1",
      resolution: "ACCEPT",
    });
    await vi.waitFor(() =>
      expect(
        screen.queryByText("Shall I create the launch post Task?"),
      ).toBeNull(),
    );
  });

  it("names an unnamed bot plainly", async () => {
    listDecisions.mockResolvedValue(waiting([decision("d1", null)]));
    renderRows();

    expect(
      await screen.findByText(/byline \{"bot":"unnamedBot"\}/),
    ).toBeVisible();
  });

  it("shows nothing when no decision waits", async () => {
    listDecisions.mockResolvedValue(waiting([]));
    const { container } = renderRows();

    await vi.waitFor(() => expect(listDecisions).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
