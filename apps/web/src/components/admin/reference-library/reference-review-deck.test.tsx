import type { AdminReferenceImage } from "@sokosumi/core-client";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter, type UrlUpdateEvent } from "nuqs/adapters/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createFormats } from "@/i18n/time-format";

import messages from "../../../../messages/en.json";
import { ReferenceReviewDeck } from "./reference-review-deck";

const { claimActionMock, reviewActionMock, toastErrorMock } = vi.hoisted(
  () => ({
    claimActionMock: vi.fn(),
    reviewActionMock: vi.fn(),
    toastErrorMock: vi.fn(),
  }),
);

vi.mock("@/lib/actions/admin-reference-library/action", () => ({
  claimReferenceImagesAction: claimActionMock,
  reviewReferenceImagesAction: reviewActionMock,
}));

vi.mock("sonner", () => ({
  toast: { error: toastErrorMock, success: vi.fn() },
}));

function card(n: number): AdminReferenceImage {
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
    reviewPriority: 1,
    reviewFlags: ["low_res"],
    reviewStatus: "PENDING",
    reviewedAt: null,
    reviewedBy: null,
  };
}

function cards(count: number) {
  return Array.from({ length: count }, (_, i) => card(i + 1));
}

function renderDeck(
  initialCards = cards(2),
  { onUrlUpdate }: { onUrlUpdate?: (event: UrlUpdateEvent) => void } = {},
) {
  return render(
    <NuqsTestingAdapter searchParams="?priority=1" onUrlUpdate={onUrlUpdate}>
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        messages={messages}
        formats={createFormats()}
      >
        <ReferenceReviewDeck
          initialCards={initialCards}
          priority={1}
          kind={null}
          progress={{ reviewed: 10, total: 100 }}
        />
      </NextIntlClientProvider>
    </NuqsTestingAdapter>,
  );
}

function currentTitle() {
  return screen.getByRole("heading", { level: 2 }).textContent;
}

function press(key: string, init: KeyboardEventInit = {}) {
  fireEvent.keyDown(window, { key, ...init });
}

const pending = () => new Promise(() => {});
const okReview = { ok: true, value: { status: "KEPT", updated: 1 } };

describe("ReferenceReviewDeck", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reviewActionMock.mockResolvedValue(okReview);
    claimActionMock.mockReturnValue(pending());
  });

  it.each([
    ["ArrowRight", "KEPT"],
    ["k", "KEPT"],
    ["K", "KEPT"],
    ["ArrowLeft", "REMOVED"],
    ["j", "REMOVED"],
    ["s", "UNSURE"],
  ])("%s sends %s for the current card", async (key, status) => {
    renderDeck();

    await act(async () => press(key));

    expect(reviewActionMock).toHaveBeenCalledWith({
      input: { ids: [card(1).id], status },
    });
    expect(currentTitle()).toBe("Poster 2");
  });

  it("advances before the review resolves", () => {
    reviewActionMock.mockReturnValue(pending());
    renderDeck();

    act(() => press("k"));

    expect(currentTitle()).toBe("Poster 2");
    expect(screen.getByText("11 of 100 reviewed")).toBeInTheDocument();
  });

  it("puts the card back and toasts when the review fails", async () => {
    reviewActionMock.mockResolvedValue({
      ok: false,
      error: { code: "INTERNAL_SERVER_ERROR", message: "boom" },
    });
    renderDeck();

    await act(async () => press("j"));

    expect(currentTitle()).toBe("Poster 1");
    expect(toastErrorMock).toHaveBeenCalled();
    expect(screen.getByText("10 of 100 reviewed")).toBeInTheDocument();
  });

  it("ignores keys typed in an input, with a modifier or on repeat", () => {
    renderDeck();
    const input = document.createElement("input");
    document.body.append(input);

    fireEvent.keyDown(input, { key: "k" });
    press("k", { metaKey: true });
    press("K", { shiftKey: true });
    press("k", { ctrlKey: true });
    press("j", { altKey: true });
    press("s", { repeat: true });

    expect(reviewActionMock).not.toHaveBeenCalled();
    expect(currentTitle()).toBe("Poster 1");
    input.remove();
  });

  it("U sends PENDING for the last verdict and shows that card again", async () => {
    renderDeck(cards(3));

    await act(async () => press("k"));
    await act(async () => press("j"));
    expect(currentTitle()).toBe("Poster 3");

    await act(async () => press("u"));
    expect(reviewActionMock).toHaveBeenLastCalledWith({
      input: { ids: [card(2).id], status: "PENDING" },
    });
    expect(currentTitle()).toBe("Poster 2");

    await act(async () => press("U"));
    expect(reviewActionMock).toHaveBeenLastCalledWith({
      input: { ids: [card(1).id], status: "PENDING" },
    });
    expect(currentTitle()).toBe("Poster 1");
  });

  it("does nothing on undo with an empty stack", async () => {
    renderDeck();

    await act(async () => press("u"));

    expect(reviewActionMock).not.toHaveBeenCalled();
    expect(currentTitle()).toBe("Poster 1");
  });

  it("claims more at five left, never twice in flight, and skips cards it holds", async () => {
    let resolveClaim: (value: unknown) => void = () => {};
    claimActionMock.mockReturnValue(
      new Promise((resolve) => {
        resolveClaim = resolve;
      }),
    );
    renderDeck(cards(7));

    await act(async () => press("k"));
    expect(claimActionMock).not.toHaveBeenCalled();

    await act(async () => press("k"));
    expect(claimActionMock).toHaveBeenCalledTimes(1);
    expect(claimActionMock).toHaveBeenCalledWith({
      input: { limit: 20, priorities: [1] },
    });

    await act(async () => press("k"));
    expect(claimActionMock).toHaveBeenCalledTimes(1);

    // The claim returns the reviewer's own leased cards first, including ones
    // just reviewed whose request has not landed yet.
    await act(async () =>
      resolveClaim({ ok: true, value: [card(2), card(4), card(8), card(9)] }),
    );

    for (const expected of [4, 5, 6, 7, 8, 9]) {
      expect(currentTitle()).toBe(`Poster ${expected}`);
      await act(async () => press("k"));
    }
  });

  it("shows the empty state when a claim returns nothing", async () => {
    claimActionMock.mockResolvedValue({ ok: true, value: [] });
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    renderDeck(cards(1), { onUrlUpdate });

    await act(async () => press("k"));

    expect(
      screen.getByText("Nothing left to review at this priority"),
    ).toBeInTheDocument();

    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Review priority 2" }),
      ),
    );
    await vi.waitFor(() =>
      expect(
        onUrlUpdate.mock.calls.at(-1)?.[0].searchParams.get("priority"),
      ).toBe("2"),
    );
  });

  it("signs a broken image again once, then says it is unavailable", async () => {
    const fresh = { ...card(1), imageUrl: "https://blob.example/1-fresh.jpg" };
    claimActionMock.mockResolvedValueOnce({ ok: true, value: [fresh] });
    const { container } = renderDeck();

    await act(async () =>
      fireEvent.error(screen.getByRole("img", { name: "Poster 1" })),
    );
    expect(claimActionMock).toHaveBeenCalledTimes(1);
    expect(
      container.querySelector(`img[src="${fresh.imageUrl}"]`),
    ).not.toBeNull();

    await act(async () =>
      fireEvent.error(screen.getByRole("img", { name: "Poster 1" })),
    );
    expect(claimActionMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Image unavailable")).toBeInTheDocument();
  });

  it("says an image is unavailable when the claim no longer holds its card", async () => {
    // The lease (15 min) ends before the URL (30 min): the claim may skip it.
    claimActionMock.mockResolvedValueOnce({ ok: true, value: [] });
    renderDeck();

    await act(async () =>
      fireEvent.error(screen.getByRole("img", { name: "Poster 1" })),
    );

    expect(screen.getByText("Image unavailable")).toBeInTheDocument();
  });

  it("offers priority 4 when the default queue is empty", () => {
    render(
      <NuqsTestingAdapter>
        <NextIntlClientProvider
          locale="en"
          timeZone="UTC"
          messages={messages}
          formats={createFormats()}
        >
          <ReferenceReviewDeck
            initialCards={[]}
            priority={null}
            kind={null}
            progress={{ reviewed: 0, total: 0 }}
          />
        </NextIntlClientProvider>
      </NuqsTestingAdapter>,
    );

    expect(
      screen.getByRole("button", { name: "Review priority 4" }),
    ).toBeInTheDocument();
  });

  it("names actions without their key hint and exposes the shortcut", () => {
    renderDeck();

    expect(screen.getByRole("button", { name: "Keep" })).toHaveAttribute(
      "aria-keyshortcuts",
      "K ArrowRight",
    );
  });

  it("prefetches the next three images, hidden from assistive tech", () => {
    const { container } = renderDeck(cards(5));

    const sources = [...container.querySelectorAll("img")].map((img) =>
      img.getAttribute("src"),
    );
    expect(sources).toEqual(
      expect.arrayContaining([
        card(2).imageUrl,
        card(3).imageUrl,
        card(4).imageUrl,
      ]),
    );
    expect(sources).not.toContain(card(5).imageUrl);

    for (const n of [2, 3, 4]) {
      const img = container.querySelector(`img[src="${card(n).imageUrl}"]`);
      expect(img).toHaveAttribute("loading", "eager");
      expect(img?.closest('[aria-hidden="true"]')).not.toBeNull();
    }
    expect(screen.getByRole("img", { name: "Poster 1" })).toBeInTheDocument();
  });
});
