import { act, render, screen, waitFor } from "@testing-library/react";
import { useQueryState } from "nuqs";
import { startTransition } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarUrlAdapter, useOpenCalendarDay } from "./calendar-url-adapter";

const { pushMock, replaceMock, pendingPathnameMock, searchParams } = vi.hoisted(
  () => ({
    pushMock: vi.fn(),
    replaceMock: vi.fn(),
    pendingPathnameMock: vi.fn<() => string | null>(),
    searchParams: new URLSearchParams("view=week&date=2026-12-01"),
  }),
);
const router = { push: pushMock, replace: replaceMock };
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => searchParams,
}));
vi.mock("@/components/navigation-progress.client", () => ({
  usePendingPathname: pendingPathnameMock,
}));

let setDate: (date: string, options?: { shallow: boolean }) => void;
let openDay: (date: string) => void;
let setEntry: (entry: string) => void;
function DateProbe() {
  const [date, set] = useQueryState("date");
  openDay = useOpenCalendarDay();
  setDate = (next, options) => void set(next, options);
  return <output>{date}</output>;
}
function EntryProbe() {
  const [, set] = useQueryState("entry");
  setEntry = (next) => void set(next);
  return null;
}

/** Answers the navigations still loading. */
let answer: () => void;

function renderProbes() {
  render(
    <CalendarUrlAdapter>
      <DateProbe />
      <EntryProbe />
    </CalendarUrlAdapter>,
  );
}

describe("CalendarUrlAdapter", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/calendar?view=week");
    pendingPathnameMock.mockReturnValue(null);
    const answered = Promise.withResolvers<void>();
    answer = answered.resolve;
    for (const navigate of [pushMock, replaceMock]) {
      navigate.mockReset().mockImplementation(() => {
        startTransition(() => answered.promise);
      });
    }
  });
  afterEach(() => act(async () => answer()));

  it("navigates, shows the state at once and leaves the address to the router", async () => {
    renderProbes();
    const writeHistory = vi.spyOn(window.history, "replaceState");
    act(() => setDate("2026-12-02"));

    await waitFor(() =>
      expect(replaceMock).toHaveBeenCalledExactlyOnceWith(
        "/calendar?view=week&date=2026-12-02",
        { scroll: false },
      ),
    );
    expect(screen.getByRole("status")).toHaveTextContent("2026-12-02");
    expect(writeHistory).not.toHaveBeenCalled();
    writeHistory.mockRestore();
  });

  it("keeps a write still loading when another hook writes next", async () => {
    renderProbes();
    act(() => setDate("2026-12-03"));
    await waitFor(() => expect(replaceMock).toHaveBeenCalledTimes(1));
    act(() => setEntry("run-1"));

    await waitFor(() =>
      expect(replaceMock).toHaveBeenLastCalledWith(
        "/calendar?view=week&date=2026-12-03&entry=run-1",
        { scroll: false },
      ),
    );
  });

  it("opens a day at once, and a write already queued keeps it", async () => {
    renderProbes();
    act(() => {
      setEntry("run-1");
      openDay("2026-12-09");
      // Not after a timer: a navigation the reader starts next must win.
      expect(pushMock).toHaveBeenCalledExactlyOnceWith(
        "/calendar?view=week&date=2026-12-09",
        { scroll: false },
      );
    });
    expect(screen.getByRole("status")).toHaveTextContent("2026-12-09");

    await waitFor(() =>
      expect(replaceMock).toHaveBeenCalledExactlyOnceWith(
        "/calendar?view=week&date=2026-12-09&entry=run-1",
        { scroll: false },
      ),
    );
  });

  it("drops a background write while the reader leaves, but not a load they asked for", async () => {
    pendingPathnameMock.mockReturnValue("/tasks");
    renderProbes();
    act(() => setEntry("run-1"));
    act(() => setDate("2026-12-04"));
    // One flush holds both, so the load carries the other write along.
    act(() => setDate("2026-12-05", { shallow: false }));
    await waitFor(() => expect(replaceMock).toHaveBeenCalledTimes(1));

    replaceMock.mockClear();
    vi.useFakeTimers();
    act(() => setEntry("run-2"));
    await act(() => vi.runAllTimersAsync());
    vi.useRealTimers();
    expect(replaceMock).not.toHaveBeenCalled();
  });
});
