import type { DataRoomTreeRow } from "@sokosumi/core-client";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

import { DataRoomChecklist } from "./data-room-checklist";
import { checklistStatus } from "./data-room-checklist-status";

function file(path: string): DataRoomTreeRow {
  return {
    kind: "file",
    path,
    name: path.split("/").at(-1) ?? path,
    depth: path.split("/").length - 1,
    number: "1",
    resourceId: "r",
    sizeBytes: 1,
    mimeType: "application/pdf",
    updatedAt: null,
  };
}

function covered(rows: DataRoomTreeRow[]) {
  return Object.fromEntries(
    checklistStatus(rows).map((item) => [item.id, item.file]),
  );
}

describe("checklistStatus", () => {
  it("counts any file in an item's own folder", () => {
    expect(covered([file("cap table/Owners 2026.xlsx")]).capTable).toBe(
      "Owners 2026.xlsx",
    );
  });

  it("counts a file elsewhere whose name says what it is", () => {
    const result = covered([
      file("Acme Deck v3.pdf"),
      file("Legal/Articles of Association.pdf"),
      file("Customer agreements/Globex.pdf"),
    ]);
    expect(result.pitchDeck).toBe("Acme Deck v3.pdf");
    expect(result.incorporation).toBe("Articles of Association.pdf");
    expect(result.contracts).toBe("Globex.pdf");
  });

  it("matches whole words only", () => {
    const result = covered([file("steam.pdf"), file("data.csv")]);
    expect(result.team).toBeNull();
  });

  it("counts a file in another language's folder", () => {
    const result = covered([
      file("Finanzen/Q3.pdf"),
      file("Verträge/Lieferant.pdf"),
      file("Estatutos/escritura.pdf"),
    ]);
    expect(result.financials).toBe("Q3.pdf");
    expect(result.contracts).toBe("Lieferant.pdf");
    expect(result.incorporation).toBe("escritura.pdf");
  });

  it("uploads into a folder already there in other capitals", () => {
    const folder = { ...file("financials"), kind: "folder" as const };
    const item = checklistStatus([folder]).find(
      (entry) => entry.id === "financials",
    );
    expect(item?.folder).toBe("financials");
  });

  it("leaves items without a file missing", () => {
    expect(Object.values(covered([])).every((value) => value === null)).toBe(
      true,
    );
  });

  it("ignores folders", () => {
    const folder = { ...file("Pitch deck"), kind: "folder" as const };
    expect(covered([folder]).pitchDeck).toBeNull();
  });
});

describe("DataRoomChecklist", () => {
  it("uploads into the item's folder and offers upload only for missing items", async () => {
    const onUpload = vi.fn().mockResolvedValue(undefined);
    const { container } = render(
      <DataRoomChecklist
        rows={[file("Pitch deck/deck.pdf")]}
        onUpload={onUpload}
      />,
    );
    expect(screen.getByText("deck.pdf")).toBeTruthy();
    // Five missing items, each with its own Upload.
    expect(screen.getAllByRole("button")).toHaveLength(5);

    await userEvent.click(screen.getAllByRole("button")[0]);
    const input =
      container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("no file input");
    const picked = new File(["x"], "owners.xlsx");
    await userEvent.upload(input, picked);
    expect(onUpload).toHaveBeenCalledWith([picked], "Cap table");
  });

  it("says the item is uploading until its upload ends", async () => {
    let finish = () => {};
    const onUpload = vi.fn(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    const { container } = render(
      <DataRoomChecklist rows={[]} onUpload={onUpload} />,
    );
    await userEvent.click(screen.getAllByRole("button")[0]);
    const input =
      container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("no file input");
    await userEvent.upload(input, new File(["x"], "deck.pdf"));
    expect(screen.getByText("uploading")).toBeTruthy();
    await act(async () => finish());
    await vi.waitFor(() => expect(screen.queryByText("uploading")).toBeNull());
  });
});
