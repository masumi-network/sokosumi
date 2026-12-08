import type { Notice } from "@sokosumi/core-client";
import { NoticeKind } from "@sokosumi/core-client";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Suspense } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { acknowledgeNoticeMock, getPendingNoticesMock, noticeDialogMock } =
  vi.hoisted(() => ({
    acknowledgeNoticeMock: vi.fn(),
    getPendingNoticesMock: vi.fn(),
    noticeDialogMock: vi.fn(),
  }));

vi.mock("@/lib/actions/notice/action", () => ({
  acknowledgeNoticeAction: (...args: unknown[]) =>
    acknowledgeNoticeMock(...args),
  getPendingNoticesAction: (...args: unknown[]) =>
    getPendingNoticesMock(...args),
}));

vi.mock("./notice-dialog", () => ({
  NoticeDialog: (props: {
    pendingNotices: Notice[];
    noticeToShow?: Notice | null;
    onNoticeClose?: () => void;
    onNoticeAcknowledged?: () => Promise<void>;
  }) => {
    noticeDialogMock(props);
    return (
      <div data-testid="notice-dialog">
        <span data-testid="legal-ids">
          {props.pendingNotices.map((n) => n.id).join(",")}
        </span>
        <span data-testid="shown-id">{props.noticeToShow?.id ?? ""}</span>
        <button
          type="button"
          onClick={() => {
            void props.onNoticeAcknowledged?.();
          }}
        >
          acknowledge
        </button>
      </div>
    );
  },
}));

import { NoticeDialogProvider, useNoticeDialog } from "./notice-dialog-context";

function makeNotice(id: string, kind: Notice["kind"]): Notice {
  return {
    id,
    kind,
    bodyMarkdown: `Notice ${id}`,
    effectiveAt: new Date("2026-10-01T00:00:00.000Z"),
    isActive: true,
    createdAt: new Date("2026-10-01T00:00:00.000Z"),
    updatedAt: new Date("2026-10-01T00:00:00.000Z"),
  };
}

function AnnouncementProbe() {
  const { announcementNotices, dismissNotice, openNotice } = useNoticeDialog();
  return (
    <div>
      <span data-testid="announcement-ids">
        {announcementNotices.map((n) => n.id).join(",")}
      </span>
      {announcementNotices[0] ? (
        <>
          <button
            type="button"
            onClick={() => openNotice(announcementNotices[0])}
          >
            open
          </button>
          <button
            type="button"
            onClick={() => dismissNotice(announcementNotices[0])}
          >
            dismiss
          </button>
        </>
      ) : null}
    </div>
  );
}

describe("NoticeDialogProvider", () => {
  beforeEach(() => {
    acknowledgeNoticeMock.mockReset().mockResolvedValue({ ok: true });
    getPendingNoticesMock.mockReset();
    noticeDialogMock.mockReset();
  });

  it("renders children immediately while pendingNotices is unresolved and streams notices into Suspense overlays", async () => {
    const deferred = Promise.withResolvers<Notice[]>();
    const legal = makeNotice("legal-1", NoticeKind.LEGAL_TERMS);
    const announcement = makeNotice("ann-1", NoticeKind.ANNOUNCEMENT);

    await act(async () => {
      render(
        <NoticeDialogProvider pendingNotices={deferred.promise}>
          <main>shell content</main>
          <Suspense fallback={null}>
            <AnnouncementProbe />
          </Suspense>
        </NoticeDialogProvider>,
      );
    });

    // Shell renders immediately without waiting on Core.
    expect(screen.getByText("shell content")).toBeInTheDocument();
    expect(screen.queryByTestId("notice-dialog")).toBeNull();
    expect(screen.queryByTestId("announcement-ids")).toBeNull();

    await act(async () => {
      deferred.resolve([legal, announcement]);
      await deferred.promise;
    });

    expect(screen.getByTestId("legal-ids")).toHaveTextContent("legal-1");
    expect(screen.getByTestId("announcement-ids")).toHaveTextContent("ann-1");
  });

  it("dismisses announcements optimistically, refreshes on acknowledge, and resets when a new server promise arrives", async () => {
    const user = userEvent.setup();
    const legal1 = makeNotice("legal-1", NoticeKind.LEGAL_TERMS);
    const ann1 = makeNotice("ann-1", NoticeKind.ANNOUNCEMENT);
    const ann2 = makeNotice("ann-2", NoticeKind.ANNOUNCEMENT);
    const refreshedAnn = makeNotice("ann-refreshed", NoticeKind.ANNOUNCEMENT);
    const nextServerLegal = makeNotice("legal-2", NoticeKind.LEGAL_TERMS);

    const firstPromise = Promise.resolve([legal1, ann1, ann2]);
    getPendingNoticesMock.mockResolvedValue({
      ok: true,
      value: [refreshedAnn],
    });

    let rerender!: ReturnType<typeof render>["rerender"];
    await act(async () => {
      ({ rerender } = render(
        <NoticeDialogProvider pendingNotices={firstPromise}>
          <Suspense fallback={null}>
            <AnnouncementProbe />
          </Suspense>
        </NoticeDialogProvider>,
      ));
      await firstPromise;
    });

    expect(screen.getByTestId("announcement-ids")).toHaveTextContent(
      "ann-1,ann-2",
    );

    await user.click(screen.getByRole("button", { name: "open" }));
    expect(screen.getByTestId("shown-id")).toHaveTextContent("ann-1");

    await user.click(screen.getByRole("button", { name: "dismiss" }));
    expect(screen.getByTestId("announcement-ids")).toHaveTextContent("ann-2");
    expect(acknowledgeNoticeMock).toHaveBeenCalledWith("ann-1");

    await user.click(screen.getByRole("button", { name: "acknowledge" }));
    expect(screen.getByTestId("legal-ids")).toHaveTextContent("");
    expect(screen.getByTestId("announcement-ids")).toHaveTextContent(
      "ann-refreshed",
    );

    const secondPromise = Promise.resolve([nextServerLegal]);
    await act(async () => {
      rerender(
        <NoticeDialogProvider pendingNotices={secondPromise}>
          <Suspense fallback={null}>
            <AnnouncementProbe />
          </Suspense>
        </NoticeDialogProvider>,
      );
      await secondPromise;
    });

    expect(screen.getByTestId("legal-ids")).toHaveTextContent("legal-2");
    expect(screen.getByTestId("announcement-ids")).toHaveTextContent("");
  });
});
