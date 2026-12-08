import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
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
  session: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: m.success, error: m.error } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/auth/auth.client", () => ({
  authClient: { getSession: m.session },
}));
vi.mock("@/lib/utils/drive-file-upload.client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  uploadDriveFile: m.upload,
}));
vi.mock("@/lib/utils/drive-file-list.client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listDriveItems: m.list,
}));

afterEach(() => vi.clearAllMocks());

const SOURCE = {
  taskId: "task-1",
  title: "Q3 plan",
  identifier: "SOK-12",
  projectId: "project-1",
};

function renderAction() {
  m.session.mockResolvedValue({
    data: { session: { activeOrganizationId: "org-1" } },
  });
  render(
    <TestQueryProvider>
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <TaskResultDocument markdown={"# Plan\n\n- ship"} source={SOURCE} />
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
});

it("saves the result as a Markdown Document in the workspace's Files and then links to it", async () => {
  m.upload.mockResolvedValue({ resourceId: "doc-1" });
  renderAction();

  await userEvent.click(
    screen.getByRole("button", { name: "Save as document" }),
  );

  const [file, options] = m.upload.mock.calls[0];
  expect(file.name).toBe("Q3 plan (SOK-12).md");
  expect(file.type).toBe("text/markdown");
  const text = await file.text();
  expect(text).toMatch(
    /^_Saved from the task \[Q3 plan\]\(http:\/\/[^)]+\/tasks\/task-1\) on .+\._\n\n# Plan\n\n- ship\n$/,
  );
  expect(options).toEqual({
    scope: "org",
    organizationId: "org-1",
    projectId: "project-1",
  });
  expect(m.success).toHaveBeenCalledWith(
    "Saved “Q3 plan (SOK-12).md” to Files.",
    expect.anything(),
  );
  expect(screen.getByRole("link", { name: "Open document" })).toHaveAttribute(
    "href",
    "/documents/doc-1",
  );
});

it("opens the Document already saved under that name instead of adding a copy", async () => {
  m.upload.mockRejectedValue(new DriveFileUploadError("duplicate", "taken"));
  m.list.mockResolvedValue([
    { type: "file", name: "Q3 plan.md", resourceId: "other" },
    { type: "file", name: "Q3 plan (SOK-12).md", resourceId: "doc-0" },
  ]);
  renderAction();

  await userEvent.click(
    screen.getByRole("button", { name: "Save as document" }),
  );

  expect(m.list).toHaveBeenCalledWith({
    scope: "org",
    organizationId: "org-1",
    q: "Q3 plan (SOK-12)",
  });
  expect(m.success).toHaveBeenCalledWith(
    "“Q3 plan (SOK-12).md” is already in Files.",
    expect.anything(),
  );
  expect(screen.getByRole("link", { name: "Open document" })).toHaveAttribute(
    "href",
    "/documents/doc-0",
  );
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
