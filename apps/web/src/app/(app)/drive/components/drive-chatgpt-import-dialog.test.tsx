import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  useFormatter: () => ({ dateTime: (date: Date) => date.toISOString() }),
}));

const reader = vi.hoisted(() => ({
  override: null as
    | null
    | ((file: File, signal?: AbortSignal) => Promise<unknown>),
}));
vi.mock("@/app/drive/chatgpt-export", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/app/drive/chatgpt-export")>();
  return {
    ...actual,
    readChatgptExport: (file: File, signal?: AbortSignal) =>
      reader.override
        ? reader.override(file, signal)
        : actual.readChatgptExport(file, signal),
  };
});

import { DriveChatgptImportDialog } from "./drive-chatgpt-import-dialog";

// File names carry the reader's local day; pin the zone so they read the same everywhere.
const originalTimeZone = process.env.TZ;
beforeEach(() => {
  process.env.TZ = "UTC";
  reader.override = null;
});
afterEach(() => {
  if (originalTimeZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalTimeZone;
});

function chat(id: string, title: string, createTime: number, text: string) {
  return {
    id,
    title,
    create_time: createTime,
    current_node: `${id}-u`,
    mapping: {
      [`${id}-u`]: {
        parent: null,
        message: {
          author: { role: "user" },
          content: {
            content_type: "multimodal_text",
            parts: [{ content_type: "image_asset_pointer" }, text],
          },
        },
      },
    },
  };
}

const EXPORT = new File(
  [
    JSON.stringify([
      chat("a", "Launch plan", 1_764_590_400, "Plan it"),
      chat("b", "Pricing", 1_764_633_600, "Price it"),
    ]),
  ],
  "conversations.json",
  { type: "application/json" },
);

function exportOf(chats: unknown[]) {
  return new File([JSON.stringify(chats)], "conversations.json", {
    type: "application/json",
  });
}

function renderDialog() {
  const onImport = vi.fn();
  const onOpenChange = vi.fn();
  const onCloseFocus = vi.fn();
  const view = render(
    <DriveChatgptImportDialog
      open
      onOpenChange={onOpenChange}
      onImport={onImport}
      onCloseFocus={onCloseFocus}
    />,
  );
  const rerender = (open: boolean) =>
    view.rerender(
      <DriveChatgptImportDialog
        open={open}
        onOpenChange={onOpenChange}
        onImport={onImport}
        onCloseFocus={onCloseFocus}
      />,
    );
  return { onImport, onOpenChange, onCloseFocus, rerender };
}

describe("DriveChatgptImportDialog", () => {
  it("lists the export's chats, all picked, and imports the ticked ones", async () => {
    const user = userEvent.setup();
    const { onImport, onOpenChange } = renderDialog();

    await user.upload(screen.getByTestId("chatgpt-import-input"), EXPORT);

    expect(await screen.findByText('found {"count":2}')).toBeInTheDocument();
    expect(
      screen.getByText('attachmentsSkipped {"count":2}'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: /Pricing/ }));
    await user.click(
      screen.getByRole("button", { name: 'import {"count":1}' }),
    );

    expect(onImport).toHaveBeenCalledTimes(1);
    const [entries] = onImport.mock.calls[0];
    expect(entries.map((e: { path: string }) => e.path)).toEqual([
      "ChatGPT/Launch plan (a).md",
    ]);
    expect(await entries[0].file.text()).toContain("**you**\n\nPlan it");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("filters by title and selects only the shown chats", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.upload(screen.getByTestId("chatgpt-import-input"), EXPORT);
    await screen.findByText('found {"count":2}');

    await user.click(screen.getByRole("checkbox", { name: /selectAll/ }));
    expect(
      screen.getByRole("button", { name: 'import {"count":0}' }),
    ).toBeDisabled();
    await user.type(screen.getByRole("searchbox"), "pric");
    expect(screen.queryByText("Launch plan")).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("checkbox", { name: 'selectAll {"count":1}' }),
    );
    expect(
      screen.getByRole("button", { name: 'import {"count":1}' }),
    ).toBeEnabled();
  });

  it("finds an untitled chat by the title its row shows", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.upload(
      screen.getByTestId("chatgpt-import-input"),
      exportOf([
        chat("u", "", 1_764_590_400, "Hi"),
        chat("p", "Pricing", 1_764_633_600, "P"),
      ]),
    );
    await screen.findByText('found {"count":2}');
    await user.type(screen.getByRole("searchbox"), "untitled");
    expect(
      screen.getByRole("checkbox", { name: /^untitled/ }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Pricing")).not.toBeInTheDocument();
  });

  it("ticks only the newest 200 of a bigger export and says so", async () => {
    const user = userEvent.setup();
    const { onImport } = renderDialog();
    const chats = Array.from({ length: 201 }, (_, i) =>
      chat(`c${i}`, `Chat ${i}`, 1_700_000_000 + i * 60, "text"),
    );
    await user.upload(
      screen.getByTestId("chatgpt-import-input"),
      exportOf(chats),
    );
    expect(
      await screen.findByText(/newestTicked \{"max":200\}/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: /^Chat 0 / }),
    ).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /^Chat 200 / })).toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: /^Chat 0 / }));
    expect(screen.getByRole("alert")).toHaveTextContent('tooMany {"max":200}');
    expect(
      screen.getByRole("button", { name: 'import {"count":201}' }),
    ).toBeDisabled();
    expect(onImport).not.toHaveBeenCalled();
  });

  it("closes while a big file is still being read and drops its late result", async () => {
    const user = userEvent.setup();
    let finish: (value: unknown) => void = () => {};
    let readSignal: AbortSignal | undefined;
    reader.override = (_file, signal) => {
      readSignal = signal;
      return new Promise((resolve) => {
        finish = resolve;
      });
    };
    const { onOpenChange, onCloseFocus, rerender } = renderDialog();
    await user.upload(screen.getByTestId("chatgpt-import-input"), EXPORT);
    await user.click(screen.getByRole("button", { name: "cancel" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(readSignal?.aborted).toBe(true);
    rerender(false);
    await waitFor(() => expect(onCloseFocus).toHaveBeenCalled());

    finish({ kind: "chats", conversations: [] });
    rerender(true);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "pickFile" })).toBeEnabled();
  });

  it("says so when the export is too big to open", async () => {
    const user = userEvent.setup();
    reader.override = async () => ({ kind: "tooBig" });
    renderDialog();
    await user.upload(screen.getByTestId("chatgpt-import-input"), EXPORT);
    expect(await screen.findByRole("alert")).toHaveTextContent("tooBig");
  });

  it("says so when the file is not a ChatGPT export", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.upload(
      screen.getByTestId("chatgpt-import-input"),
      new File(["[1,2]"], "numbers.json", { type: "application/json" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("notAnExport");
    expect(
      screen.queryByRole("button", { name: /import/ }),
    ).not.toBeInTheDocument();
  });
});
