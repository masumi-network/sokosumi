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
import { taskResultDocumentName } from "./task-result-document-name";

const m = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  upload: vi.fn(),
  list: vi.fn(),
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

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const SOURCE: ComponentProps<typeof TaskResultDocument>["source"] = {
  taskId: "task-1",
  title: "Q3 [draft] \\",
  identifier: "SOK-12",
  projectId: "project-1",
  workspaceOrganizationId: "org-1",
};
const NAME = "Q3 [draft] - (SOK-12).md";
const taken = () => new DriveFileUploadError("duplicate", "taken");

/** Files' content route: each Document's text by resource id. */
function stubContent(texts: Record<string, string>) {
  const fetch = vi.fn(async (url: string) => {
    const id = /files\/([^/]+)\/content/.exec(url)?.[1] ?? "";
    return new Response(texts[id] ?? "", { status: id in texts ? 200 : 404 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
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
    /^_Saved from the task \[Q3 \\\[draft\\\] \\\\\]\(http:\/\/[^)]+\/tasks\/task-1\) on .+\._\n\n# Plan\n\n- ship\n$/,
  );
  expect(options).toEqual({
    scope: "org",
    organizationId: "org-1",
    projectId: "project-1",
  });
  expect(m.success).toHaveBeenCalledWith(
    `Saved “${NAME}” to Files.`,
    expect.anything(),
  );
  expect(screen.getByRole("link", { name: "Open document" })).toHaveAttribute(
    "href",
    "/documents/doc-1",
  );
});

it("opens this Task's Document already saved under that name instead of adding a copy", async () => {
  m.upload.mockRejectedValue(taken());
  // As Files lists them: pathname basenames, with resource ids only from catalog metadata.
  m.list.mockResolvedValue([
    { type: "file", name: "Q3_draft_SOK-12_2.md", resourceId: "other" },
    { type: "file", name: "Q3_draft_-_SOK-12.md", resourceId: "doc-0" },
  ]);
  stubContent({
    "doc-0": "_Saved from the task [Q3](https://x/tasks/task-1) on …_",
  });
  renderAction();

  await userEvent.click(
    screen.getByRole("button", { name: "Save as document" }),
  );

  expect(m.upload).toHaveBeenCalledTimes(1);
  expect(m.list).toHaveBeenCalledWith({
    scope: "org",
    organizationId: "org-1",
    q: "Q3_draft_-_SOK-12.md",
    includeCatalogMetadata: true,
  });
  expect(m.success).toHaveBeenCalledWith(
    `“${NAME}” is already in Files.`,
    expect.anything(),
  );
  expect(screen.getByRole("link", { name: "Open document" })).toHaveAttribute(
    "href",
    "/documents/doc-0",
  );
});

it("saves under the next free name when another file holds the Task's name", async () => {
  m.upload
    .mockRejectedValueOnce(taken())
    .mockResolvedValueOnce({ resourceId: "doc-2" });
  m.list.mockResolvedValue([
    { type: "file", name: "Q3_draft_-_SOK-12.md", resourceId: "upload-1" },
  ]);
  stubContent({ "upload-1": "Someone else's notes" });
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

it("saves to the Task's personal workspace whatever workspace is active", async () => {
  m.upload.mockResolvedValue({ resourceId: "doc-1" });
  renderAction({ ...SOURCE, workspaceOrganizationId: null, projectId: null });

  await userEvent.click(
    screen.getByRole("button", { name: "Save as document" }),
  );

  expect(m.upload.mock.calls[0][1]).toEqual({ scope: "me" });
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
