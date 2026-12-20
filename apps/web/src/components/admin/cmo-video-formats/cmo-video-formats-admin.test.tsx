import {
  type AdminCmoVideoFormat,
  CmoVideoFormatKind,
  CmoVideoFormatStatus,
} from "@sokosumi/core-client";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../messages/en.json";
import { CmoVideoFormatsAdmin } from "./cmo-video-formats-admin";

const { actions, refreshMock } = vi.hoisted(() => ({
  refreshMock: vi.fn(),
  actions: {
    create: vi.fn(),
    update: vi.fn(),
    retry: vi.fn(),
    remove: vi.fn(),
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: refreshMock }),
}));
vi.mock("@/lib/actions/admin-cmo-video-formats/action", () => ({
  createAdminCmoVideoFormatAction: actions.create,
  updateAdminCmoVideoFormatAction: actions.update,
  retryAdminCmoVideoFormatAction: actions.retry,
  deleteAdminCmoVideoFormatAction: actions.remove,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function format(
  overrides: Partial<AdminCmoVideoFormat> = {},
): AdminCmoVideoFormat {
  return {
    id: "01a111e2-9c09-7180-9552-44161a45e89d",
    createdAt: new Date("2026-12-20T10:00:00Z"),
    updatedAt: new Date("2026-12-20T10:00:00Z"),
    createdById: "admin-1",
    sourceUrl: "https://x.com/aiwithaj_/status/2134638735837065489",
    title: "Mascot montage",
    kinds: [CmoVideoFormatKind.BRAND_IDENT],
    needsPresenter: false,
    aspectRatio: "16:9",
    durationSec: 7.03,
    cutTimes: [0.07, 0.13, 5.5],
    card: {
      name: "Mascot montage",
      summary: "Rapid montage around a centred mascot.",
      durationSec: 7.03,
      constants: ["Mascot fixed in the centre"],
      palette: "Cobalt",
      typography: "Sans",
      sound: "Hits",
      beats: [
        {
          startSec: 0,
          durationSec: 0.07,
          kind: "Banner",
          picture: "Blue",
          motion: "Flash",
          text: "",
        },
      ],
    },
    soundCard: {
      summary: "Playful micro-jingle",
      bpm: 125,
      genre: [],
      sections: [],
    },
    status: CmoVideoFormatStatus.READY,
    error: null,
    enabled: true,
    ...overrides,
  };
}

function renderAdmin(formats: AdminCmoVideoFormat[]) {
  return render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={en}>
      <CmoVideoFormatsAdmin formats={formats} />
    </NextIntlClientProvider>,
  );
}

describe("CmoVideoFormatsAdmin", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("lists a ready format and shows its cards when expanded", () => {
    renderAdmin([format()]);
    expect(screen.getByText("16:9")).toBeTruthy();
    expect(screen.getByText("7 s")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getByText("Ready")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Mascot montage/ }));
    expect(
      screen.getByText("Rapid montage around a centred mascot."),
    ).toBeTruthy();
    expect(screen.getByText("Mascot fixed in the centre")).toBeTruthy();
    expect(screen.getByText("1 beat")).toBeTruthy();
    expect(screen.getByText("Sound, 125 BPM")).toBeTruthy();
  });

  it("adds an X link with the chosen kinds and presenter need", async () => {
    actions.create.mockResolvedValue({
      ok: true,
      value: format({ id: "new-id", status: CmoVideoFormatStatus.ANALYZING }),
    });
    renderAdmin([]);
    fireEvent.change(screen.getByLabelText("X post link"), {
      target: { value: "https://x.com/a/status/1" },
    });
    fireEvent.click(screen.getByLabelText("Hook"));
    fireEvent.click(screen.getByLabelText("Needs a presenter"));
    fireEvent.click(screen.getByRole("button", { name: /Add/ }));
    await waitFor(() =>
      expect(actions.create).toHaveBeenCalledWith({
        input: {
          url: "https://x.com/a/status/1",
          kinds: [CmoVideoFormatKind.HOOK],
          needsPresenter: true,
        },
      }),
    );
  });

  it("shows a failure with its reason, retries it, and toggles enabled", async () => {
    actions.retry.mockResolvedValue({ ok: true, value: format() });
    actions.update.mockResolvedValue({ ok: true, value: format() });
    renderAdmin([
      format({
        status: CmoVideoFormatStatus.FAILED,
        error: "That X post has no video.",
        card: null,
        soundCard: null,
      }),
    ]);
    expect(screen.getByText("Failed")).toBeTruthy();
    expect(screen.getByText("That X post has no video.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Retry/ }));
    await waitFor(() =>
      expect(actions.retry).toHaveBeenCalledWith({
        input: { id: "01a111e2-9c09-7180-9552-44161a45e89d" },
      }),
    );

    await waitFor(() =>
      expect(
        screen.getByRole("switch", { name: "Use Mascot montage" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("switch", { name: "Use Mascot montage" }));
    await waitFor(() =>
      expect(actions.update).toHaveBeenCalledWith({
        input: { id: "01a111e2-9c09-7180-9552-44161a45e89d", enabled: false },
      }),
    );
  });

  it("deletes only after confirmation", async () => {
    actions.remove.mockResolvedValue({ ok: true, value: { id: "x" } });
    renderAdmin([format()]);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(actions.remove).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(actions.remove).toHaveBeenCalledTimes(1));
  });

  it("refreshes while a format is analyzing and the tab is visible", () => {
    vi.useFakeTimers();
    renderAdmin([format({ status: CmoVideoFormatStatus.ANALYZING })]);
    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("does not refresh in a hidden tab or when nothing is analyzing", () => {
    vi.useFakeTimers();
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    const { unmount } = renderAdmin([
      format({ status: CmoVideoFormatStatus.ANALYZING }),
    ]);
    act(() => {
      vi.advanceTimersByTime(8_000);
    });
    unmount();
    visibility.mockRestore();
    renderAdmin([format()]);
    act(() => {
      vi.advanceTimersByTime(8_000);
    });
    expect(refreshMock).not.toHaveBeenCalled();
  });
});
