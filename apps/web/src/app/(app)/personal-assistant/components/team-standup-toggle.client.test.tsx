import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SokoBotTargetContext } from "./soko-bot-target";
import { TeamStandupToggle } from "./team-standup-toggle.client";

const { actionMock, toastErrorMock } = vi.hoisted(() => ({
  actionMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("sonner", () => ({
  toast: {
    error: (...args: unknown[]) => toastErrorMock(...args),
  },
}));

vi.mock("@/lib/actions/soko-bot/action", () => ({
  setSokoBotTeamStandupAction: (...args: unknown[]) => actionMock(...args),
}));

afterEach(() => {
  cleanup();
});

describe("TeamStandupToggle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    actionMock.mockResolvedValue({ ok: true, data: {} });
  });

  it("shows the work-context switch when team stand-up is on for a personal bot and updates only shareWorkContext", async () => {
    render(
      <SokoBotTargetContext.Provider value="bot_1">
        <TeamStandupToggle initial initialShareWorkContext isPersonal />
      </SokoBotTargetContext.Provider>,
    );

    const standupSwitch = screen.getByRole("switch", {
      name: "teamStandupTitle",
    });
    const workContextSwitch = screen.getByRole("switch", {
      name: "teamStandupWorkContextTitle",
    });

    expect(standupSwitch).toHaveAttribute("aria-checked", "true");
    expect(workContextSwitch).toHaveAttribute("aria-checked", "true");

    fireEvent.click(workContextSwitch);

    await waitFor(() => {
      expect(actionMock).toHaveBeenCalledWith({
        shareWorkContext: false,
        botId: "bot_1",
      });
    });
    expect(standupSwitch).toHaveAttribute("aria-checked", "true");
    expect(workContextSwitch).toHaveAttribute("aria-checked", "false");
  });

  it("reverts the work-context switch and shows an error toast when saving fails", async () => {
    actionMock.mockResolvedValueOnce({
      ok: false,
      error: { message: "Network failure" },
    });

    render(<TeamStandupToggle initial initialShareWorkContext isPersonal />);

    const workContextSwitch = screen.getByRole("switch", {
      name: "teamStandupWorkContextTitle",
    });

    fireEvent.click(workContextSwitch);

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledWith("Network failure");
    });
    expect(workContextSwitch).toHaveAttribute("aria-checked", "true");
  });

  it("hides the work-context switch when team stand-up is turned off or for a shared bot", async () => {
    const { rerender } = render(
      <TeamStandupToggle initial initialShareWorkContext isPersonal />,
    );

    expect(
      screen.getByRole("switch", { name: "teamStandupWorkContextTitle" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("switch", { name: "teamStandupTitle" }));

    await waitFor(() => {
      expect(actionMock).toHaveBeenCalledWith({
        enabled: false,
        botId: undefined,
      });
    });
    expect(
      screen.queryByRole("switch", { name: "teamStandupWorkContextTitle" }),
    ).toBeNull();

    rerender(
      <TeamStandupToggle initial initialShareWorkContext isPersonal={false} />,
    );
    expect(
      screen.queryByRole("switch", { name: "teamStandupWorkContextTitle" }),
    ).toBeNull();
  });
});
