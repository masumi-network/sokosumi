import { act, render, waitFor } from "@testing-library/react";
import { Activity, StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TestQueryProvider } from "@/test/query-provider";

const { loadCreateTaskModalDataMock, toastErrorMock } = vi.hoisted(() => ({
  loadCreateTaskModalDataMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

vi.mock("@/app/tasks/actions", () => ({
  loadCreateTaskModalData: loadCreateTaskModalDataMock,
}));

vi.mock("sonner", () => ({
  toast: { error: toastErrorMock },
}));

import { useCreateTaskModalData } from "./use-create-task-modal-data";

const SAMPLE_DATA = {
  agentNameById: { "agent-1": "Agent One" },
  designMdAttachment: null,
  projectOptions: [{ id: "project-1", name: "Sokosumi" }],
};

describe("useCreateTaskModalData", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loads once when opened without owned data and skips when owned, loading options, or closed", async () => {
    loadCreateTaskModalDataMock.mockResolvedValue(SAMPLE_DATA);
    const tErrors = vi.fn(() => "Failed to load");
    const captured: {
      latest: ReturnType<typeof useCreateTaskModalData>;
    } = { latest: null };

    function Probe({
      ownsCreateData,
      isLoadingOptions,
      open,
      initialCreateTaskOpen,
      tTasksErrors,
    }: {
      ownsCreateData: boolean;
      isLoadingOptions: boolean;
      open: boolean;
      initialCreateTaskOpen: boolean;
      tTasksErrors: (key: "loadCreateTask") => string;
    }) {
      captured.latest = useCreateTaskModalData({
        ownsCreateData,
        isLoadingOptions,
        open,
        initialCreateTaskOpen,
        tTasksErrors,
      });
      return null;
    }

    const { rerender, unmount } = render(
      <Probe
        ownsCreateData={true}
        isLoadingOptions={false}
        open={true}
        initialCreateTaskOpen={false}
        tTasksErrors={tErrors}
      />,
      { wrapper: TestQueryProvider },
    );
    expect(loadCreateTaskModalDataMock).not.toHaveBeenCalled();

    rerender(
      <Probe
        ownsCreateData={false}
        isLoadingOptions={true}
        open={true}
        initialCreateTaskOpen={false}
        tTasksErrors={tErrors}
      />,
    );
    expect(loadCreateTaskModalDataMock).not.toHaveBeenCalled();

    rerender(
      <Probe
        ownsCreateData={false}
        isLoadingOptions={false}
        open={false}
        initialCreateTaskOpen={false}
        tTasksErrors={tErrors}
      />,
    );
    expect(loadCreateTaskModalDataMock).not.toHaveBeenCalled();

    rerender(
      <Probe
        ownsCreateData={false}
        isLoadingOptions={false}
        open={true}
        initialCreateTaskOpen={false}
        tTasksErrors={tErrors}
      />,
    );
    await waitFor(() =>
      expect(captured.latest?.agentNameById.get("agent-1")).toBe("Agent One"),
    );
    expect(captured.latest?.projectOptions).toEqual(SAMPLE_DATA.projectOptions);
    expect(loadCreateTaskModalDataMock).toHaveBeenCalledTimes(1);

    // Once loaded, closing and reopening does not refetch.
    rerender(
      <Probe
        ownsCreateData={false}
        isLoadingOptions={false}
        open={false}
        initialCreateTaskOpen={false}
        tTasksErrors={tErrors}
      />,
    );
    rerender(
      <Probe
        ownsCreateData={false}
        isLoadingOptions={false}
        open={true}
        initialCreateTaskOpen={false}
        tTasksErrors={tErrors}
      />,
    );
    expect(loadCreateTaskModalDataMock).toHaveBeenCalledTimes(1);

    unmount();
  });

  it("toasts a failed load once, stays quiet while closed, and tries again on the next open", async () => {
    loadCreateTaskModalDataMock
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(SAMPLE_DATA);
    const tErrors = vi.fn(() => "Failed to load");
    const captured: {
      latest: ReturnType<typeof useCreateTaskModalData>;
    } = { latest: null };
    function Probe({ open }: { open: boolean }) {
      captured.latest = useCreateTaskModalData({
        ownsCreateData: false,
        isLoadingOptions: false,
        open,
        initialCreateTaskOpen: false,
        tTasksErrors: tErrors,
      });
      return null;
    }

    const { rerender } = render(<Probe open={true} />, {
      wrapper: TestQueryProvider,
    });
    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledExactlyOnceWith("Failed to load"),
    );
    expect(captured.latest).toBeNull();

    rerender(<Probe open={false} />);
    rerender(<Probe open={true} />);
    await waitFor(() =>
      expect(captured.latest?.agentNameById.get("agent-1")).toBe("Agent One"),
    );
    expect(loadCreateTaskModalDataMock).toHaveBeenCalledTimes(2);
    expect(toastErrorMock).toHaveBeenCalledTimes(1);
  });

  it("loads once under StrictMode, keeps the data across Activity hide and reveal, and never toasts after unmount", async () => {
    const pending = Promise.withResolvers<typeof SAMPLE_DATA>();
    loadCreateTaskModalDataMock.mockReturnValueOnce(pending.promise);
    const tErrors = vi.fn(() => "Load failed");
    const captured: {
      latest: ReturnType<typeof useCreateTaskModalData>;
    } = { latest: null };
    function Probe() {
      captured.latest = useCreateTaskModalData({
        ownsCreateData: false,
        isLoadingOptions: false,
        open: true,
        initialCreateTaskOpen: false,
        tTasksErrors: tErrors,
      });
      return null;
    }
    const tree = (mode: "visible" | "hidden") => (
      // The provider sits outside StrictMode: its unmount cleanup clears the
      // cache, which StrictMode's simulated unmount would otherwise trigger.
      <TestQueryProvider>
        <StrictMode>
          <Activity mode={mode}>
            <Probe />
          </Activity>
        </StrictMode>
      </TestQueryProvider>
    );

    const { rerender, unmount } = render(tree("visible"));
    expect(loadCreateTaskModalDataMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve(SAMPLE_DATA);
      await pending.promise;
    });
    await waitFor(() =>
      expect(captured.latest?.projectOptions).toEqual(
        SAMPLE_DATA.projectOptions,
      ),
    );

    rerender(tree("hidden"));
    rerender(tree("visible"));
    expect(loadCreateTaskModalDataMock).toHaveBeenCalledTimes(1);
    expect(captured.latest?.projectOptions).toEqual(SAMPLE_DATA.projectOptions);
    unmount();

    // A fresh modal whose load fails after it unmounted stays silent.
    const late = Promise.withResolvers<typeof SAMPLE_DATA>();
    loadCreateTaskModalDataMock.mockReturnValueOnce(late.promise);
    const second = render(tree("visible"));
    second.unmount();
    await act(async () => {
      late.reject(new Error("unmounted"));
      await late.promise.catch(() => {});
    });
    expect(toastErrorMock).not.toHaveBeenCalled();
  });
});
