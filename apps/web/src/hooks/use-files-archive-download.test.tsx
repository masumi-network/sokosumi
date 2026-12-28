import { act, render } from "@testing-library/react";
import { Activity } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ArchiveFile } from "@/lib/files-archive";

const mocks = vi.hoisted(() => ({
  createFilesArchive: vi.fn(),
  saveZip: vi.fn(),
  toastInfo: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
}));

vi.mock("sonner", () => ({
  toast: {
    info: mocks.toastInfo,
    error: mocks.toastError,
    warning: mocks.toastWarning,
  },
}));

vi.mock("@/lib/files-archive", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/files-archive")>();
  return {
    ...actual,
    createFilesArchive: mocks.createFilesArchive,
    saveZip: mocks.saveZip,
  };
});

import { useFilesArchiveDownload } from "./use-files-archive-download";

describe("useFilesArchiveDownload", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("aborts an in-flight download and frees downloading immediately when hidden by Activity, even if loadFiles stays pending", async () => {
    const pending = Promise.withResolvers<ArchiveFile[]>();
    const captured = {
      downloading: false,
      signal: null as AbortSignal | null,
      download: null as
        | ReturnType<typeof useFilesArchiveDownload>["download"]
        | null,
    };

    function Probe() {
      const state = useFilesArchiveDownload();
      captured.downloading = state.downloading;
      captured.download = state.download;
      return null;
    }

    const { rerender, unmount } = render(
      <Activity mode="visible">
        <Probe />
      </Activity>,
    );

    let runPromise!: Promise<boolean>;
    act(() => {
      runPromise = captured.download!("docs", (signal) => {
        captured.signal = signal;
        return pending.promise;
      });
    });
    expect(captured.downloading).toBe(true);
    expect(captured.signal?.aborted).toBe(false);

    rerender(
      <Activity mode="hidden">
        <Probe />
      </Activity>,
    );
    expect(captured.signal?.aborted).toBe(true);

    // Returning to the Activity while the abandoned loadFiles has not settled
    // must show the button freed, not stuck downloading.
    rerender(
      <Activity mode="visible">
        <Probe />
      </Activity>,
    );
    expect(captured.downloading).toBe(false);

    // Late resolution of the aborted download must not save a zip or toast.
    await act(async () => {
      pending.resolve([]);
      expect(await runPromise).toBe(false);
    });
    expect(mocks.saveZip).not.toHaveBeenCalled();
    expect(mocks.toastInfo).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();

    unmount();
  });

  it("aborts the previous download when a newer one starts without clearing downloading early", async () => {
    const first = Promise.withResolvers<ArchiveFile[]>();
    const second = Promise.withResolvers<ArchiveFile[]>();
    const signals: AbortSignal[] = [];
    const captured = {
      downloading: false,
      download: null as
        | ReturnType<typeof useFilesArchiveDownload>["download"]
        | null,
    };

    function Probe() {
      const state = useFilesArchiveDownload();
      captured.downloading = state.downloading;
      captured.download = state.download;
      return null;
    }

    mocks.createFilesArchive.mockResolvedValue({
      data: new Uint8Array([1, 2, 3]),
      included: [{ name: "a.txt", url: "https://example.com/a.txt" }],
      missing: [],
    });

    const { unmount } = render(<Probe />);

    let firstPromise!: Promise<boolean>;
    let secondPromise!: Promise<boolean>;
    act(() => {
      firstPromise = captured.download!("first", (signal) => {
        signals.push(signal);
        return first.promise;
      });
    });
    act(() => {
      secondPromise = captured.download!("second", (signal) => {
        signals.push(signal);
        return second.promise;
      });
    });

    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    expect(captured.downloading).toBe(true);

    await act(async () => {
      first.reject(new Error("aborted"));
      expect(await firstPromise).toBe(false);
    });
    expect(captured.downloading).toBe(true);
    expect(mocks.toastError).not.toHaveBeenCalled();

    await act(async () => {
      second.resolve([{ name: "a.txt", fileUrl: "https://example.com/a.txt" }]);
      expect(await secondPromise).toBe(true);
    });
    expect(captured.downloading).toBe(false);
    expect(mocks.saveZip).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      "second",
    );

    unmount();
  });
});
