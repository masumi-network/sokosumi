import { putDriveResourcesByIdContent } from "@sokosumi/core-client";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { type Ref, useEffect, useImperativeHandle } from "react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { createTask } from "@/lib/actions/task/action";
import { linkTodo, openTodos } from "@/lib/documents/document-todos";
import messages from "../../../messages/en.json";
import type { DocumentEditorHandle } from "./document-editor";
import { DocumentPage } from "./document-page";

// The page's real save path (flush, the in-flight save, If-Match, 409) with
// a stand-in for the lazy CodeMirror editor: it keeps the text in `doc`.
const editor = vi.hoisted(() => ({
  doc: "",
  props: null as null | { onChange(): void; onSave(): void },
}));

function StubEditor(props: {
  handle: Ref<DocumentEditorHandle>;
  text: string;
  onChange(): void;
  onSave(): void;
  onReady(): void;
}) {
  editor.props = props;
  useImperativeHandle(props.handle, () => ({
    view: { state: { sliceDoc: () => editor.doc } } as never,
    format: () => {},
    setText: (text) => {
      editor.doc = text;
    },
    focus: () => {},
    todos: () => openTodos(editor.doc),
    linkTodo(todo, label, href) {
      const lines = editor.doc.split("\n");
      lines[todo.line - 1] = linkTodo(lines[todo.line - 1], label, href);
      editor.doc = lines.join("\n");
      props.onChange();
      return true;
    },
  }));
  useEffect(() => props.onReady(), []);
  return null;
}

vi.mock("next/dynamic", () => ({ default: () => StubEditor }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
vi.mock("@sokosumi/core-client", async (original) => ({
  ...(await original<object>()),
  putDriveResourcesByIdContent: vi.fn(),
  patchDriveFilesRename: vi.fn(),
}));
vi.mock("@/lib/clients/core.browser.client", () => ({
  getBrowserCoreClient: () => ({}),
}));
vi.mock("@/lib/actions/task/action", () => ({ createTask: vi.fn() }));
vi.mock("@/lib/documents/document-drafts", () => ({
  draftKey: (id: string) => id,
  saveDraft: vi.fn(async () => {}),
  clearDraft: vi.fn(async () => {}),
}));
vi.mock("@/hooks/effects/use-document-draft-restore", () => ({
  useDocumentDraftRestore: () => {},
}));
vi.mock("@/app/drive/components/drive-share-dialog", () => ({
  DriveShareDialog: () => null,
}));
vi.mock("@/lib/utils/drive-file-upload.client", () => ({
  uploadDriveFile: vi.fn(),
}));
vi.mock("@/components/markdown", () => ({ default: () => null }));

const NOTES = "# Kickoff\n\n- [ ] Send the deck\n- [ ] Draft the budget\n";
/** The parts of the content PUT's answer the page reads. */
type PutResult = {
  response: { status: number };
  data?: { data: { entityTag: string } };
};
const put = putDriveResourcesByIdContent as unknown as Mock<
  (options: unknown) => Promise<PutResult>
>;
const saved = (entityTag: string): PutResult => ({
  response: { status: 200 },
  data: { data: { entityTag } },
});

function renderPage() {
  editor.doc = NOTES;
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <DocumentPage
        id="doc-1"
        organizationId={null}
        name="kickoff.md"
        pathname="/me/kickoff.md"
        initialText={NOTES}
        initialEtag="e0"
      />
    </NextIntlClientProvider>,
  );
}

async function makeBothTasks() {
  await userEvent.click(
    await screen.findByRole("button", { name: "Make 2 Tasks" }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Create 2 Draft Tasks" }),
  );
}

describe("DocumentPage Make Tasks save", () => {
  beforeEach(() => {
    put.mockReset();
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.warning).mockReset();
    vi.mocked(createTask).mockReset();
    vi.mocked(createTask).mockImplementation(async (params) => ({
      ok: true,
      value: {
        taskId: `id-${params?.name}`,
        name: params?.name ?? "",
        identifier: null,
      },
    }));
  });

  it("waits for an autosave already in flight, then saves the links on its new revision", async () => {
    let finishFirst!: (r: PutResult) => void;
    let finishSecond!: (r: PutResult) => void;
    put
      .mockImplementationOnce(
        () => new Promise<PutResult>((resolve) => (finishFirst = resolve)),
      )
      .mockImplementationOnce(
        () => new Promise<PutResult>((resolve) => (finishSecond = resolve)),
      );
    renderPage();
    await screen.findByRole("button", { name: "Make 2 Tasks" });

    // An edit saved with Cmd+S: its PUT is still out when Make Tasks runs.
    act(() => {
      editor.doc += "Notes from the call.\n";
      editor.props?.onChange();
      editor.props?.onSave();
    });
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));

    await makeBothTasks();
    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(2));
    expect(toast.success).not.toHaveBeenCalled();

    await act(async () => finishFirst(saved("e1")));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    // Not yet: the links are only on the server once this second save lands.
    expect(toast.success).not.toHaveBeenCalled();
    await act(async () => finishSecond(saved("e2")));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const second = put.mock.calls[1][0] as {
      body: string;
      headers: Record<string, string>;
    };
    expect(second.headers["If-Match"]).toBe("e1");
    expect(second.body.match(/\]\(\/tasks\//g)).toHaveLength(2);
  });

  it("does not save over a conflict met by the autosave it waited for", async () => {
    let finishFirst!: (r: PutResult) => void;
    put.mockImplementationOnce(
      () => new Promise<PutResult>((resolve) => (finishFirst = resolve)),
    );
    renderPage();
    await screen.findByRole("button", { name: "Make 2 Tasks" });
    act(() => {
      editor.doc += "Notes from the call.\n";
      editor.props?.onChange();
      editor.props?.onSave();
    });
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));

    await makeBothTasks();
    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(2));
    await act(async () => finishFirst({ response: { status: 409 } }));

    await waitFor(() => expect(toast.warning).toHaveBeenCalled());
    // The user decides the conflict; nothing is written over it.
    expect(put).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("keeps the user on the Document when the save meets a conflict", async () => {
    put.mockResolvedValue({ response: { status: 409 } });
    renderPage();

    await makeBothTasks();

    await waitFor(() => expect(toast.warning).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Changed elsewhere.");
  });
});
