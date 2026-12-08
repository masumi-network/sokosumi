import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestQueryProvider } from "@/test/query-provider";

const { getUsersByIdOrganizationsMock } = vi.hoisted(() => ({
  getUsersByIdOrganizationsMock: vi.fn(),
}));

vi.mock("@sokosumi/core-client", () => ({
  getUsersByIdOrganizations: (...args: unknown[]) =>
    getUsersByIdOrganizationsMock(...args),
}));

vi.mock("@/lib/clients/core.browser.client", () => ({
  getBrowserCoreClient: () => ({}),
}));

import { useDriveOrganizationName } from "./use-drive-organization-name";

describe("useDriveOrganizationName", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("returns null without org or user, resolves matching organization name, and resets on error", async () => {
    getUsersByIdOrganizationsMock
      .mockResolvedValueOnce({
        data: {
          data: [
            { id: "org-1", name: "Acme" },
            { id: "org-2", name: "Beta" },
          ],
        },
      })
      .mockRejectedValueOnce(new Error("network"));

    const { result, rerender } = renderHook(
      ({ orgId, userId }) => useDriveOrganizationName(orgId, userId),
      {
        initialProps: {
          orgId: null as string | null,
          userId: "user-1" as string | undefined,
        },
        wrapper: TestQueryProvider,
      },
    );

    expect(result.current).toBeNull();
    expect(getUsersByIdOrganizationsMock).not.toHaveBeenCalled();

    rerender({ orgId: "org-2", userId: "user-1" });
    await waitFor(() => expect(result.current).toBe("Beta"));

    // Switching organization reads again and never shows the previous
    // organization's name while it loads.
    rerender({ orgId: "org-1", userId: "user-1" });
    expect(result.current).toBeNull();
    await waitFor(() =>
      expect(getUsersByIdOrganizationsMock).toHaveBeenCalledTimes(2),
    );
    expect(result.current).toBeNull();
  });

  it("reads organization A again when switching A -> B -> A", async () => {
    getUsersByIdOrganizationsMock.mockResolvedValue({
      data: {
        data: [
          { id: "org-a", name: "Acme" },
          { id: "org-b", name: "Beta" },
        ],
      },
    });
    const { result, rerender } = renderHook(
      ({ orgId }) => useDriveOrganizationName(orgId, "user-1"),
      { initialProps: { orgId: "org-a" }, wrapper: TestQueryProvider },
    );
    await waitFor(() => expect(result.current).toBe("Acme"));

    rerender({ orgId: "org-b" });
    await waitFor(() => expect(result.current).toBe("Beta"));
    rerender({ orgId: "org-a" });
    await waitFor(() =>
      expect(getUsersByIdOrganizationsMock).toHaveBeenCalledTimes(3),
    );
    expect(result.current).toBe("Acme");
  });
});
