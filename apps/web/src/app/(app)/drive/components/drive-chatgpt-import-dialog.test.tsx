import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  useFormatter: () => ({ dateTime: (date: Date) => date.toISOString() }),
}));

import { DriveChatgptImportDialog } from "./drive-chatgpt-import-dialog";

// File names carry the reader's local day; pin the zone so they read the same everywhere.
const originalTimeZone = process.env.TZ;
beforeEach(() => {
  process.env.TZ = "UTC";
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

function renderDialog() {
  const onImport = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <DriveChatgptImportDialog
      open
      onOpenChange={onOpenChange}
      onImport={onImport}
    />,
  );
  return { onImport, onOpenChange };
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
      "ChatGPT/2025-12-01 Launch plan.md",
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
