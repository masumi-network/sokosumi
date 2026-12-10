import { act, render, screen } from "@testing-library/react";
import { Activity } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: () => {
    const t = (key: string) => key;
    t.raw = () => ({ one: "Thinking" });
    t.has = () => false;
    return t;
  },
}));

vi.mock("./thinking-orb", () => ({
  ThinkingOrb: () => <span data-testid="thinking-orb" />,
}));

import { AssistantImageContext } from "./assistant-avatar";
import { TurnProgress } from "./turn-progress";

function renderProgress(image: string | null) {
  return render(
    <AssistantImageContext.Provider value={image}>
      <TurnProgress
        chips={[]}
        startedAt={null}
        orbState="solving"
        cancelRequested={false}
      />
    </AssistantImageContext.Provider>,
  );
}

describe("TurnProgress face", () => {
  it("shows the thinking orb while a turn runs, whatever the bot's picture", () => {
    const { unmount } = renderProgress("https://blob/avatar.webp");
    expect(screen.getByTestId("thinking-orb")).toBeInTheDocument();
    expect(document.querySelector("video")).toBeNull();
    unmount();

    renderProgress(null);
    expect(screen.getByTestId("thinking-orb")).toBeInTheDocument();
  });
});

it("updates the elapsed label and escalation clock only while visible", () => {
  vi.useFakeTimers();
  try {
    const startedAt = Date.now();
    const tree = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <TurnProgress
          chips={[]}
          startedAt={startedAt}
          orbState="solving"
          cancelRequested={false}
        />
      </Activity>
    );
    const { rerender, unmount } = render(tree("visible"));
    expect(screen.getByText("0s")).toBeVisible();
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByText("1s")).toBeVisible();
    rerender(tree("hidden"));
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(screen.getByText("1s")).not.toBeVisible();
    expect(screen.queryByText("stillWorking")).toBeNull();

    rerender(tree("visible"));
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByText("17s")).toBeVisible();
    expect(screen.getByText("stillWorking")).toBeVisible();
    unmount();
  } finally {
    vi.useRealTimers();
  }
});
