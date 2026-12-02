import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const studioChatModuleLoadSpy = vi.fn();

describe("usePrefetchStudioChat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    vi.doMock("@/app/projects/components/image-studio/studio-chat", () => {
      studioChatModuleLoadSpy();
      return { StudioChat: () => null };
    });
  });

  afterEach(() => {
    vi.doUnmock("@/app/projects/components/image-studio/studio-chat");
  });

  it("does not prefetch when disabled", async () => {
    const { usePrefetchStudioChat } = await import(
      "./use-prefetch-studio-chat"
    );

    renderHook(() => usePrefetchStudioChat(false));

    expect(studioChatModuleLoadSpy).not.toHaveBeenCalled();
  });

  it("starts prefetching as soon as Studio mounts and becomes interactive", async () => {
    const { usePrefetchStudioChat } = await import(
      "./use-prefetch-studio-chat"
    );

    const { unmount } = renderHook(() => usePrefetchStudioChat(true));

    await waitFor(() =>
      expect(studioChatModuleLoadSpy).toHaveBeenCalledTimes(1),
    );
    unmount();
  });
});
