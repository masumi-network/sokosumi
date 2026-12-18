import type {
  AdminReferenceImage,
  ReferenceImageReviewStatus,
} from "@sokosumi/core-client";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter, type UrlUpdateEvent } from "nuqs/adapters/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createFormats } from "@/i18n/time-format";

import messages from "../../../../messages/en.json";
import { ReferenceLibraryGrid } from "./reference-library-grid";

const { reviewActionMock, toastSuccessMock, toastErrorMock, refreshMock } =
  vi.hoisted(() => ({
    reviewActionMock: vi.fn(),
    toastSuccessMock: vi.fn(),
    toastErrorMock: vi.fn(),
    refreshMock: vi.fn(),
  }));

vi.mock("@/lib/actions/admin-reference-library/action", () => ({
  bulkReviewReferenceImagesAction: reviewActionMock,
}));

vi.mock("sonner", () => ({
  toast: { success: toastSuccessMock, error: toastErrorMock },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: refreshMock }),
}));

function image(
  n: number,
  status: ReferenceImageReviewStatus = "PENDING",
): AdminReferenceImage {
  return {
    id: `0000000${n}-0000-4000-8000-000000000000`,
    imageUrl: `https://blob.example/${n}.jpg`,
    width: 800,
    height: 1200,
    title: `Poster ${n}`,
    maker: "A. Maker",
    date: "1925",
    source: "Library of Congress",
    credit: "Public domain",
    kind: "poster",
    era: "art deco",
    description: "A bold travel poster.",
    technique: "lithograph",
    textAmount: "some",
    usable: 4,
    reviewPriority: 2,
    reviewFlags: [],
    reviewStatus: status,
    reviewedAt: status === "PENDING" ? null : new Date("2026-12-17T10:00:00Z"),
    reviewedBy: status === "PENDING" ? null : { id: "u1", name: "Ada" },
  };
}

function gridTree({
  status = "PENDING" as ReferenceImageReviewStatus,
  images = [image(1), image(2), image(3)],
  nextCursor = "2.10.00000003-0000-4000-8000-000000000000" as string | null,
  cursor = null as string | null,
  onUrlUpdate = undefined as ((event: UrlUpdateEvent) => void) | undefined,
} = {}) {
  return (
    <NuqsTestingAdapter
      searchParams={`?view=library&status=${status}`}
      onUrlUpdate={onUrlUpdate}
      hasMemory
    >
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        messages={messages}
        formats={createFormats()}
      >
        <ReferenceLibraryGrid
          status={status}
          priority={null}
          kind={null}
          cursor={cursor}
          images={images}
          total={50}
          nextCursor={nextCursor}
          counts={{ PENDING: 50, KEPT: 4, UNSURE: 2, REMOVED: 1 }}
        />
      </NextIntlClientProvider>
    </NuqsTestingAdapter>
  );
}

function renderGrid(options: Parameters<typeof gridTree>[0] = {}) {
  return render(gridTree(options));
}

const okReview = { ok: true, value: { status: "REMOVED", updated: 1 } };

describe("ReferenceLibraryGrid", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reviewActionMock.mockResolvedValue(okReview);
  });

  it("switches the status tab and drops the cursor", async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    renderGrid({
      cursor: "2.1.00000001-0000-4000-8000-000000000000",
      onUrlUpdate,
    });

    await userEvent.click(screen.getByRole("tab", { name: /Kept/ }));

    const params = onUrlUpdate.mock.calls.at(-1)?.[0].searchParams;
    expect(params?.get("status")).toBe("KEPT");
    expect(params?.has("cursor")).toBe(false);
  });

  it("pages forward with nextCursor and back with the client stack", async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const next = "2.10.00000003-0000-4000-8000-000000000000";
    const { rerender } = renderGrid({ onUrlUpdate, nextCursor: next });
    expect(screen.getByText("50 images")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(onUrlUpdate.mock.calls.at(-1)?.[0].searchParams.get("cursor")).toBe(
      next,
    );

    // The server renders the next page.
    rerender(gridTree({ onUrlUpdate, cursor: next, nextCursor: null }));

    await userEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(onUrlUpdate.mock.calls.at(-1)?.[0].searchParams.has("cursor")).toBe(
      false,
    );
  });

  it("goes back to the page before the one on screen after browser Back", async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const first = "2.10.00000003-0000-4000-8000-000000000000";
    const second = "2.20.00000004-0000-4000-8000-000000000000";
    const third = "2.30.00000005-0000-4000-8000-000000000000";
    const { rerender } = renderGrid({ onUrlUpdate, nextCursor: first });

    // Next twice, as the server renders each page.
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    rerender(gridTree({ onUrlUpdate, cursor: first, nextCursor: second }));
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    rerender(gridTree({ onUrlUpdate, cursor: second, nextCursor: third }));

    // Browser Back lands on the first cursor's page.
    rerender(gridTree({ onUrlUpdate, cursor: first, nextCursor: second }));
    await userEvent.click(screen.getByRole("button", { name: "Previous" }));

    expect(onUrlUpdate.mock.calls.at(-1)?.[0].searchParams.has("cursor")).toBe(
      false,
    );
  });

  it("removes the selected images in one call and hides them", async () => {
    renderGrid();

    await userEvent.click(
      screen.getByRole("checkbox", { name: "Select Poster 1" }),
    );
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Select Poster 3" }),
    );
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove" }));

    expect(reviewActionMock).toHaveBeenCalledTimes(1);
    expect(reviewActionMock).toHaveBeenCalledWith({
      input: { ids: [image(1).id, image(3).id], status: "REMOVED" },
    });
    expect(
      screen.queryByRole("checkbox", { name: "Select Poster 1" }),
    ).toBeNull();
    expect(
      screen.getByRole("checkbox", { name: "Select Poster 2" }),
    ).toBeInTheDocument();
    // The action re-renders the page itself.
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("puts images back when the bulk review fails", async () => {
    reviewActionMock.mockResolvedValue({
      ok: false,
      error: { code: "INTERNAL_SERVER_ERROR", message: "boom" },
    });
    renderGrid();

    await userEvent.click(
      screen.getByRole("checkbox", { name: "Select Poster 1" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Keep" }));

    expect(toastErrorMock).toHaveBeenCalled();
    expect(
      screen.getByRole("checkbox", { name: "Select Poster 1" }),
    ).toBeInTheDocument();
  });

  it("shows who removed an image and restores it as KEPT", async () => {
    renderGrid({ status: "REMOVED", images: [image(1, "REMOVED")] });

    expect(screen.getByText(/Removed by Ada/)).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Select Poster 1" }),
    );
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Restore" }));

    expect(reviewActionMock).toHaveBeenCalledWith({
      input: { ids: [image(1).id], status: "KEPT" },
    });
  });

  it("shows a restored image on the Kept tab", async () => {
    const { rerender } = renderGrid({
      status: "REMOVED",
      images: [image(1, "REMOVED")],
    });

    await userEvent.click(
      screen.getByRole("checkbox", { name: "Select Poster 1" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(
      screen.queryByRole("checkbox", { name: "Select Poster 1" }),
    ).toBeNull();

    rerender(gridTree({ status: "KEPT", images: [image(1, "KEPT")] }));

    expect(
      screen.getByRole("checkbox", { name: "Select Poster 1" }),
    ).toBeInTheDocument();
  });

  it("a toast's Undo reverts only its own step", async () => {
    renderGrid();

    await userEvent.click(
      screen.getByRole("checkbox", { name: "Select Poster 1" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Remove" }));
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Select Poster 2" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Keep" }));

    const [, firstOptions] = toastSuccessMock.mock.calls[0] ?? [];
    await act(async () => firstOptions.action.onClick());

    expect(reviewActionMock).toHaveBeenLastCalledWith({
      input: { ids: [image(1).id], status: "PENDING" },
    });
    expect(
      screen.getByRole("checkbox", { name: "Select Poster 1" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("checkbox", { name: "Select Poster 2" }),
    ).toBeNull();
  });

  it("opens an image's details and reviews it from the dialog", async () => {
    renderGrid();

    await userEvent.click(
      screen.getByRole("button", { name: "Open Poster 2" }),
    );
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByRole("heading", { name: "Poster 2" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText("A bold travel poster."),
    ).toBeInTheDocument();

    await userEvent.click(
      within(dialog).getByRole("button", { name: "Unsure" }),
    );

    expect(reviewActionMock).toHaveBeenCalledWith({
      input: { ids: [image(2).id], status: "UNSURE" },
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
