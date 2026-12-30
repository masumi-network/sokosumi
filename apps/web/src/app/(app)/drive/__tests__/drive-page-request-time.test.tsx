import { expect, it, vi } from "vitest";

const { connectionMock, viewModeMock } = vi.hoisted(() => ({
  connectionMock: vi.fn(),
  viewModeMock: vi.fn(),
}));

vi.mock("next/server", () => ({ connection: connectionMock }));
vi.mock("@/lib/ui-preferences/files-view-mode.server", () => ({
  getDefaultFilesViewMode: viewModeMock,
}));
vi.mock("@/app/drive/drive-page-client", () => ({
  DrivePageClient: () => null,
}));

import DrivePage from "../page";

// Building the static shell must not reach the cookie read.
it("reads the saved view from the cookie only once the request is live", async () => {
  const request = Promise.withResolvers<void>();
  connectionMock.mockReturnValue(request.promise);
  viewModeMock.mockResolvedValue("grid");

  const page = DrivePage();
  await new Promise((resolve) => setTimeout(resolve));
  expect(viewModeMock).not.toHaveBeenCalled();

  request.resolve();
  expect((await page).props).toMatchObject({ defaultFilesViewMode: "grid" });
});
