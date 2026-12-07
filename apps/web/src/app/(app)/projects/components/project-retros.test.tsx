import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import messages from "@/../messages/en.json";

import { ProjectRetros } from "./project-retros";

const mocks = vi.hoisted(() => ({
  search: vi.fn(),
  getTasks: vi.fn(),
  upload: vi.fn(),
  push: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@sokosumi/core-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/core-client")>()),
  getDriveSearch: mocks.search,
}));
vi.mock("@/lib/clients/core.browser.client", () => ({
  getBrowserCoreClient: () => ({}),
  getNetworkCoreClient: () => ({ getTasks: mocks.getTasks }),
}));
vi.mock("@/lib/utils/drive-file-upload.client", () => ({
  uploadDriveFile: mocks.upload,
  isDriveFileUploadDuplicate: (error: unknown) =>
    error instanceof Error && error.message === "duplicate",
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
}));
vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }));

function file(id: string, displayName: string) {
  return { id, displayName };
}

function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <ProjectRetros
          projectId="project-1"
          projectName="Launch site"
          organizationId="org-1"
        />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.search.mockResolvedValue({ data: { data: { items: [] } } });
  mocks.getTasks.mockResolvedValue({
    data: [
      { id: "t1", name: "Write homepage", status: "COMPLETED" },
      { id: "t2", name: "Book ads", status: "FAILED" },
    ],
  });
  mocks.upload.mockResolvedValue({ resourceId: "doc-1" });
});

describe("ProjectRetros", () => {
  it("lists only the Project's retros, newest first, linking to each Document", async () => {
    mocks.search.mockResolvedValue({
      data: {
        data: {
          items: [
            file("b", "Retro 2026-12-07.md"),
            file("x", "Retro notes.md"),
            file("a", "Retro 2026-11-02.md"),
          ],
        },
      },
    });
    mount();

    const links = await screen.findAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/documents/b",
      "/documents/a",
    ]);
    expect(links[0]).toHaveTextContent("Retro, Dec 7, 2026");
    expect(mocks.search).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({
          scope: "org",
          organizationId: "org-1",
          projectIds: "project-1",
          sortBy: "name",
        }),
      }),
    );
  });

  it("says when there is no retro yet", async () => {
    mount();
    expect(await screen.findByText(/No retro yet/)).toBeInTheDocument();
  });

  it("saves the answers as a Document under the Project and opens it", async () => {
    const user = userEvent.setup();
    mount();

    await user.click(screen.getByRole("button", { name: "Write a retro" }));
    expect(await screen.findByText("Write homepage")).toBeInTheDocument();
    const save = screen.getByRole("button", { name: "Save retro" });
    expect(save).toBeDisabled();

    await user.type(screen.getByLabelText("Went well"), "Shipped on time");
    await user.type(screen.getByLabelText("Try next"), "Start earlier");
    await user.click(save);

    await waitFor(() =>
      expect(mocks.push).toHaveBeenCalledWith("/documents/doc-1"),
    );
    const [sent, options] = mocks.upload.mock.calls[0] as [File, object];
    expect(sent.name).toMatch(/^Retro \d{4}-\d{2}-\d{2}\.md$/);
    expect(options).toEqual({
      scope: "org",
      organizationId: "org-1",
      projectId: "project-1",
    });
    const markdown = await sent.text();
    expect(markdown).toContain("# Retro: Launch site");
    expect(markdown).toContain("## Went well\n\n- Shipped on time");
    expect(markdown).toContain("## Try next\n\n- Start earlier");
    expect(markdown).toContain("- Book ads (failed)");
  });

  it("numbers a second retro written the same day", async () => {
    const user = userEvent.setup();
    mocks.upload
      .mockRejectedValueOnce(new Error("duplicate"))
      .mockResolvedValueOnce({ resourceId: "doc-2" });
    mount();

    await user.click(screen.getByRole("button", { name: "Write a retro" }));
    await user.type(screen.getByLabelText("Went well"), "x");
    await user.click(screen.getByRole("button", { name: "Save retro" }));

    await waitFor(() =>
      expect(mocks.push).toHaveBeenCalledWith("/documents/doc-2"),
    );
    const second = mocks.upload.mock.calls[1]?.[0] as File;
    expect(second.name).toMatch(/^Retro \d{4}-\d{2}-\d{2} 2\.md$/);
  });

  it("keeps the answers and says so when saving fails", async () => {
    const user = userEvent.setup();
    mocks.upload.mockRejectedValue(new Error("network"));
    mount();

    await user.click(screen.getByRole("button", { name: "Write a retro" }));
    await user.type(screen.getByLabelText("Went well"), "kept");
    await user.click(screen.getByRole("button", { name: "Save retro" }));

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Couldn't save the retro. Try again.",
      ),
    );
    expect(screen.getByLabelText("Went well")).toHaveValue("kept");
    expect(mocks.push).not.toHaveBeenCalled();
  });
});
