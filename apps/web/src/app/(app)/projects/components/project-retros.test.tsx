import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import messages from "@/../messages/en.json";
import { driveQueryKeys } from "@/queries/drive";

import { ProjectRetros } from "./project-retros";

const mocks = vi.hoisted(() => ({
  search: vi.fn(),
  getTasks: vi.fn(),
  upload: vi.fn(),
  finalize: vi.fn(),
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
  finalizeDriveUpload: mocks.finalize,
  isDriveFileUploadDuplicate: (error: unknown) =>
    error instanceof Error && error.message === "duplicate",
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
}));
vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }));

const STORE = { scope: "org", organizationId: "org-1" } as const;

function file(
  id: string,
  displayName: string,
  updatedAt = "2026-12-07T10:00:00Z",
) {
  return { id, displayName, updatedAt };
}

function page(
  items: { id: string; displayName: string }[],
  nextCursor = null as string | null,
  meta: { truncated?: boolean; catalogIncomplete?: boolean } = {},
) {
  return {
    data: {
      data: {
        items,
        search: {
          nextCursor,
          truncated: false,
          catalogIncomplete: false,
          ...meta,
        },
      },
    },
  };
}

function mount({
  projectId = "project-1",
  projectName = "Launch site",
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
} = {}) {
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <ProjectRetros
          projectId={projectId}
          projectName={projectName}
          organizationId="org-1"
        />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  return client;
}

async function writeRetro(answer: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Write a retro" }));
  await user.type(await screen.findByLabelText("Went well"), answer);
  await user.click(screen.getByRole("button", { name: "Save retro" }));
  return user;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.search.mockResolvedValue(page([]));
  mocks.getTasks.mockResolvedValue({
    data: [
      { id: "t1", name: "Write homepage", status: "COMPLETED" },
      { id: "t2", name: "Book ads", status: "FAILED" },
    ],
  });
  mocks.upload.mockResolvedValue({ pathname: "p", resourceId: "doc-1" });
});

describe("ProjectRetros", () => {
  it("lists only the Project's retros, newest first, linking to each Document", async () => {
    mocks.search.mockResolvedValue(
      page([
        file("b", "Retro 2026-12-07 - Launch site.md"),
        file("x", "Retro notes.md"),
        file("a", "Retro 2026-11-02 - Launch site.md"),
      ]),
    );
    mount();

    const links = await screen.findAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/documents/b",
      "/documents/a",
    ]);
    // The row reads exactly as the Document's title does.
    expect(links[0]).toHaveTextContent(/^Retro 2026-12-07 - Launch site$/);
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

  it("tells apart two retros written the same day, newest first", async () => {
    mocks.search.mockResolvedValue(
      page([
        // Core's name sort puts the first retro of the day above the second.
        file("a", "Retro 2026-12-07 - Launch site.md", "2026-12-07T09:00:00Z"),
        file(
          "b",
          "Retro 2026-12-07 - Launch site (2f6e8b3c4d51).md",
          "2026-12-07T15:00:00Z",
        ),
      ]),
    );
    mount();

    const links = await screen.findAllByRole("link");
    // The one saved last leads.
    expect(links.map((link) => link.textContent)).toEqual([
      "Retro 2026-12-07 - Launch site (2f6e8b3c4d51)",
      "Retro 2026-12-07 - Launch site",
    ]);
  });

  it("says so when the retros cannot load, and still offers to write one", async () => {
    mocks.search.mockRejectedValue(new Error("network"));
    mount();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't load this Project's retros.",
    );
    expect(screen.queryByText(/No retro yet/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Write a retro" })).toBeEnabled();
  });

  it("reads past other files that mention a retro before saying there is none", async () => {
    mocks.search
      .mockResolvedValueOnce(
        page([file("x", "Sprint retro notes.pdf")], "next"),
      )
      .mockResolvedValueOnce(
        page([file("a", "Retro 2026-11-02 - Launch site.md")]),
      );
    mount();

    expect(await screen.findByRole("link")).toHaveAttribute(
      "href",
      "/documents/a",
    );
    expect(mocks.search).toHaveBeenLastCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({ cursor: "next", limit: 20 }),
      }),
    );
    expect(screen.queryByText(/No retro yet/)).not.toBeInTheDocument();
  });

  it("asks Core for pages no larger than its limit of 20", async () => {
    mount();
    await screen.findByText(/No retro yet/);
    expect(mocks.search).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({ limit: 20 }),
      }),
    );
  });

  it("reads every page until it finds a retro, not just the first few", async () => {
    for (let index = 0; index < 7; index += 1) {
      mocks.search.mockResolvedValueOnce(
        page([file(`x${index}`, "Sprint retro notes.pdf")], `c${index}`),
      );
    }
    mocks.search.mockResolvedValueOnce(
      page([file("a", "Retro 2026-11-02 - Launch site project-1.md")]),
    );
    mount();

    expect(await screen.findByRole("link")).toHaveAttribute(
      "href",
      "/documents/a",
    );
    expect(mocks.search).toHaveBeenCalledTimes(8);
  });

  it.each([
    ["Core cut the search window short", { truncated: true }],
    ["the catalog is still filling", { catalogIncomplete: true }],
  ])("does not claim there is no retro when %s", async (_why, meta) => {
    mocks.search.mockResolvedValue(page([], null, meta));
    mount();

    await waitFor(() => expect(mocks.search).toHaveBeenCalled());
    await screen.findByRole("button", { name: "Write a retro" });
    // Settle the query before checking that nothing claims "none".
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText(/No retro yet/)).not.toBeInTheDocument();
  });

  it("does not claim there is no retro when the pages never end", async () => {
    mocks.search.mockResolvedValue(
      page([file("x", "Sprint retro notes.pdf")], "again"),
    );
    mount();

    await waitFor(() => expect(mocks.search).toHaveBeenCalledTimes(50));
    expect(screen.queryByText(/No retro yet/)).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Write a retro" }),
    ).toBeInTheDocument();
  });

  it("shows only the heading and Write a retro while the list loads", async () => {
    mocks.search.mockReturnValue(new Promise(() => {}));
    mount();

    expect(screen.getByRole("heading", { name: "Retros" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Write a retro" })).toBeEnabled();
    await waitFor(() => expect(mocks.search).toHaveBeenCalled());
    expect(screen.queryByText(/No retro yet/)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("says when there is no retro yet", async () => {
    mount();
    expect(await screen.findByText(/No retro yet/)).toBeInTheDocument();
  });

  it("saves the answers as a Document under the Project, refreshes Files and opens it", async () => {
    const user = userEvent.setup();
    const client = mount();
    const invalidate = vi.spyOn(client, "invalidateQueries");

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
    expect(sent.name).toMatch(/^Retro \d{4}-\d{2}-\d{2} - Launch site\.md$/);
    expect(options).toEqual({ ...STORE, projectId: "project-1" });
    const markdown = await sent.text();
    expect(markdown).toMatch(/^## Went well/);
    expect(markdown).toContain("## Went well\n\n- Shipped on time");
    expect(markdown).toContain("## Try next\n\n- Start earlier");
    expect(markdown).toContain("- Book ads (failed)");
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: driveQueryKeys.prefix(STORE),
      }),
    );
  });

  it("names each Project's retro after it", async () => {
    mount({ projectId: "project-2", projectName: "Spring sale" });
    await writeRetro("x");

    await waitFor(() => expect(mocks.push).toHaveBeenCalled());
    const [sent, options] = mocks.upload.mock.calls[0] as [File, object];
    expect(sent.name).toMatch(/ - Spring sale\.md$/);
    expect(options).toEqual({ ...STORE, projectId: "project-2" });
  });

  it("numbers a second retro of the same Project on the same day", async () => {
    mocks.upload
      .mockRejectedValueOnce(new Error("duplicate"))
      .mockResolvedValueOnce({ pathname: "p", resourceId: "doc-2" });
    mount();
    await writeRetro("x");

    await waitFor(() =>
      expect(mocks.push).toHaveBeenCalledWith("/documents/doc-2"),
    );
    const second = mocks.upload.mock.calls[1]?.[0] as File;
    expect(second.name).toMatch(/ - Launch site \(project-1\)\.md$/);
  });

  it("finalizes the landed file on retry instead of uploading a copy", async () => {
    // The bytes reached storage but Core never gave the file an id.
    mocks.upload.mockResolvedValueOnce({ pathname: "org/landed.md" });
    mocks.finalize.mockResolvedValueOnce("doc-3");
    mount();
    const user = await writeRetro("x");

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Couldn't save the retro. Try again.",
      ),
    );
    // The uploaded text is what the retry files, so the answers lock.
    expect(await screen.findByRole("status")).toHaveTextContent(
      "not filed under this Project yet",
    );
    const answer = screen.getByLabelText("Went well");
    expect(answer).toHaveAttribute("readonly");
    await user.type(answer, " edited");
    expect(answer).toHaveValue("x");
    await user.click(screen.getByRole("button", { name: "Save retro" }));

    await waitFor(() =>
      expect(mocks.push).toHaveBeenCalledWith("/documents/doc-3"),
    );
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    expect(mocks.finalize).toHaveBeenCalledWith("org/landed.md", {
      ...STORE,
      projectId: "project-1",
    });
  });

  it("keeps the answers and says so when saving fails", async () => {
    mocks.upload.mockRejectedValue(new Error("network"));
    mount();
    await writeRetro("kept");

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Couldn't save the retro. Try again.",
      ),
    );
    expect(screen.getByLabelText("Went well")).toHaveValue("kept");
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it.each(["Cancel", "Escape"])(
    "returns focus to Write a retro after %s",
    async (how) => {
      const user = userEvent.setup();
      mount();
      const trigger = screen.getByRole("button", { name: "Write a retro" });
      await user.click(trigger);
      await screen.findByRole("dialog");

      if (how === "Escape") await user.keyboard("{Escape}");
      else await user.click(screen.getByRole("button", { name: "Cancel" }));

      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      );
      expect(trigger).toHaveFocus();
    },
  );
});
