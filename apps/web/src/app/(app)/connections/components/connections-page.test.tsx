import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getSessionMock } = vi.hoisted(() => ({ getSessionMock: vi.fn() }));

vi.mock("@/lib/auth/auth.server", () => ({ getSession: getSessionMock }));
vi.mock("@/lib/services/soko-bot.service", () => ({
  sokoBotService: {
    listConnections: async () => ({
      configured: true,
      connections: [],
      hiddenToolkits: [],
    }),
  },
}));
vi.mock("./connections-list.client", () => ({
  ConnectionsList: () => <div data-testid="connections-list" />,
}));

import { ConnectionsPage } from "./connections-page";

describe("ConnectionsPage", () => {
  beforeEach(() => {
    getSessionMock.mockReset();
  });

  it("renders the list for a signed-in user", async () => {
    getSessionMock.mockResolvedValue({ user: { id: "user-1" } });
    render(await ConnectionsPage());
    expect(screen.getByTestId("connections-list")).toBeVisible();
  });

  it("renders nothing without a session", async () => {
    getSessionMock.mockResolvedValue(null);
    expect(await ConnectionsPage()).toBeNull();
  });
});
