import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { DriveFileUploadError } from "@/lib/utils/drive-file-upload.client";
import { TestQueryProvider } from "@/test/query-provider";
import messages from "../../../../../messages/en.json";
import { TaskResultAction } from "./task-result-action";
import { TaskResultDocument } from "./task-result-document";
import {
  demoteHeadings,
  taskResultDocumentName,
} from "./task-result-document-text";

const m = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  upload: vi.fn(),
  list: vi.fn(),
  resource: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: m.success, error: m.error } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/utils/drive-file-upload.client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  uploadDriveFile: m.upload,
}));
vi.mock("@/lib/utils/drive-file-list.client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listDriveItems: m.list,
}));
vi.mock("@/lib/utils/file-search.client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchFileResource: m.resource,
}));

afterEach(() => vi.clearAllMocks());

const SOURCE: ComponentProps<typeof TaskResultDocument>["source"] = {
  taskId: "task-1",
  title: "Q3 [draft] \\",
  identifier: "SOK-12",
  projectId: "project-1",
  workspaceOrganizationId: "org-1",
};
const NAME = "Q3 [draft] - (SOK-12).md";
const taken = () => new DriveFileUploadError("duplicate", "taken");

/** As Files lists them: stored (sanitized) basenames, ids only from catalog metadata. */
const STORED = "Q3_draft_-_SOK-12.md";
/** The file the Task's name is taken by, and the Task Files recorded it was saved from. */
function takenBy(resourceId: string, sourceTaskId: string | null) {
  m.list.mockResolvedValue([
    { type: "file", name: "Q3_draft_SOK-12_2.md", resourceId: "other" },
    { type: "file", name: STORED, resourceId },
  ]);
  m.resource.mockResolvedValue({ id: resourceId, sourceTaskId });
}

function renderAction(source = SOURCE) {
  render(
    <TestQueryProvider>
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <TaskResultDocument markdown={"# Plan\n\n- ship"} source={source} />
      </NextIntlClientProvider>
    </TestQueryProvider>,
  );
}

it("names the file after the Task without path separators", () => {
  expect(taskResultDocumentName("Plan a/b\\c  launch ", null)).toBe(
    "Plan a-b-c launch.md",
  );
  expect(taskResultDocumentName("   ", null)).toBe("Result.md");
  expect(taskResultDocumentName("x".repeat(300), null)).toHaveLength(123);
  expect(taskResultDocumentName("Q3 plan", "SOK-12")).toBe(
    "Q3 plan (SOK-12).md",
  );
  expect(taskResultDocumentName("Q3 plan", "SOK-12", 2)).toBe(
    "Q3 plan (SOK-12) 2.md",
  );
});

it("puts the result's headings one level under the Document title, code blocks untouched", () => {
  expect(
    demoteHeadings(
      "# Plan\n\n## Goals\n\n###### Deep\n\n```sh\n# a comment\n```\n\nNot #a heading",
    ),
  ).toBe(
    "## Plan\n\n### Goals\n\n###### Deep\n\n```sh\n# a comment\n```\n\nNot #a heading",
  );
});

it("saves the result as a Markdown Document in the Task's workspace Files and then links to it", async () => {
  m.upload.mockResolvedValue({ resourceId: "doc-1" });
  renderAction();

  await userEvent.click(
    screen.getByRole("button", { name: "Save as document" }),
  );

  const [file, options] = m.upload.mock.calls[0];
  expect(file.name).toBe(NAME);
  expect(file.type).toBe("text/markdown");
  const text = await file.text();
  expect(text).toMatch(
    /^_Saved from the task \[Q3 \\\[draft\\\] \\\\\]\(http:\/\/[^)]+\/tasks\/task-1\) on .+\._\n\n## Plan\n\n- ship\n$/,
  );
  expect(options).toEqual({
    scope: "org",
    organizationId: "org-1",
    projectId: "project-1",
    sourceTaskId: "task-1",
  });
  expect(m.success).toHaveBeenCalledWith(
    "Saved “Q3 [draft] - (SOK-12)” to Files.",
    expect.anything(),
  );
  expect(screen.getByRole("link", { name: "Open document" })).toHaveAttribute(
    "href",
    "/documents/doc-1",
  );
});

it("opens this Task's Document already saved under that name instead of adding a copy", async () => {
  m.upload.mockRejectedValue(taken());
  // Recorded on the file, so it holds even after its text was edited.
  takenBy("doc-0", "task-1");
  renderAction();

  await userEvent.click(
    screen.getByRole("button", { name: "Save as document" }),
  );

  expect(m.upload).toHaveBeenCalledTimes(1);
  expect(m.list).toHaveBeenCalledWith({
    scope: "org",
    organizationId: "org-1",
    q: STORED,
    includeCatalogMetadata: true,
  });
  expect(m.resource).toHaveBeenCalledWith({
    store: { scope: "org", organizationId: "org-1" },
    resourceId: "doc-0",
  });
  expect(m.success).toHaveBeenCalledWith(
    "“Q3 [draft] - (SOK-12)” is already in Files.",
    expect.anything(),
  );
  expect(screen.getByRole("link", { name: "Open document" })).toHaveAttribute(
    "href",
    "/documents/doc-0",
  );
});

it("saves under the next free name when a file not saved from this Task holds its name", async () => {
  m.upload
    .mockRejectedValueOnce(taken())
    .mockResolvedValueOnce({ resourceId: "doc-2" });
  // Meeting notes that only link to the Task are not its saved result.
  takenBy("notes-1", null);
  renderAction();

  await userEvent.click(
    screen.getByRole("button", { name: "Save as document" }),
  );

  expect(m.upload.mock.calls.map(([file]) => file.name)).toEqual([
    NAME,
    "Q3 [draft] - (SOK-12) 2.md",
  ]);
  expect(screen.getByRole("link", { name: "Open document" })).toHaveAttribute(
    "href",
    "/documents/doc-2",
  );
});

it("adds no copy when it cannot tell whose file holds the name", async () => {
  m.upload.mockRejectedValue(taken());
  takenBy("doc-0", "task-1");
  m.resource.mockRejectedValue(new Error("503"));
  renderAction();

  await userEvent.click(
    screen.getByRole("button", { name: "Save as document" }),
  );

  expect(m.upload).toHaveBeenCalledTimes(1);
  expect(m.error).toHaveBeenCalledWith(
    "Couldn't save the document. Try again.",
  );
});

it("adds no copy when Files lists the name without its catalog id", async () => {
  m.upload.mockRejectedValue(taken());
  m.list.mockResolvedValue([{ type: "file", name: STORED }]);
  renderAction();

  await userEvent.click(
    screen.getByRole("button", { name: "Save as document" }),
  );

  expect(m.upload).toHaveBeenCalledTimes(1);
  expect(m.resource).not.toHaveBeenCalled();
  expect(m.error).toHaveBeenCalled();
});

it("saves to the Task's personal workspace whatever workspace is active", async () => {
  m.upload.mockResolvedValue({ resourceId: "doc-1" });
  renderAction({ ...SOURCE, workspaceOrganizationId: null, projectId: null });

  await userEvent.click(
    screen.getByRole("button", { name: "Save as document" }),
  );

  expect(m.upload.mock.calls[0][1]).toEqual({
    scope: "me",
    sourceTaskId: "task-1",
  });
});

it("keeps Save as document and says so when the save fails", async () => {
  m.upload.mockRejectedValue(new Error("network"));
  renderAction();

  await userEvent.click(
    screen.getByRole("button", { name: "Save as document" }),
  );

  expect(m.error).toHaveBeenCalledWith(
    "Couldn't save the document. Try again.",
  );
  expect(
    screen.getByRole("button", { name: "Save as document" }),
  ).toBeEnabled();
});

it("offers Save as document only to a reader who may add to the workspace's Files", () => {
  const { rerender } = render(
    <TestQueryProvider>
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <TaskResultAction markdown="Done" fileName="Q3 plan" source={null} />
      </NextIntlClientProvider>
    </TestQueryProvider>,
  );
  expect(screen.queryByRole("button", { name: "Save as document" })).toBeNull();

  rerender(
    <TestQueryProvider>
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <TaskResultAction markdown="Done" fileName="Q3 plan" source={SOURCE} />
      </NextIntlClientProvider>
    </TestQueryProvider>,
  );
  expect(
    screen.getByRole("button", { name: "Save as document" }),
  ).toBeVisible();
});
