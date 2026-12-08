"use client";

import type { Notice } from "@sokosumi/core-client";
import { NoticeKind } from "@sokosumi/core-client";
import {
  createContext,
  Suspense,
  use,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import {
  acknowledgeNoticeAction,
  getPendingNoticesAction,
} from "@/lib/actions/notice/action";

import { NoticeDialog } from "./notice-dialog";

interface NoticeDialogContextValue {
  openNotice: (notice: Notice) => void;
  /** Hides an announcement for good, as if it had been read. */
  dismissNotice: (notice: Notice) => void;
  announcementNotices: Notice[];
}

interface NoticeDialogInternalContextValue {
  pendingNotices: Promise<Notice[]>;
  refreshedNotices: Notice[] | null;
  dismissedIds: ReadonlySet<string>;
  openNotice: (notice: Notice) => void;
  dismissNotice: (notice: Notice) => void;
}

const NoticeDialogContext =
  createContext<NoticeDialogInternalContextValue | null>(null);

interface NoticeDialogProviderProps {
  children: React.ReactNode;
  pendingNotices: Promise<Notice[]>;
}

function PendingLegalNoticeDialog({
  pendingNotices,
  refreshedNotices,
  noticeToShow,
  onNoticeClose,
  onNoticeAcknowledged,
}: {
  pendingNotices: Promise<Notice[]>;
  refreshedNotices: Notice[] | null;
  noticeToShow: Notice | null;
  onNoticeClose: () => void;
  onNoticeAcknowledged: () => Promise<void>;
}) {
  const initialNotices = use(pendingNotices);
  const sourceNotices = refreshedNotices ?? initialNotices;
  const legalNotices = useMemo(
    () =>
      sourceNotices.filter((notice) => notice.kind === NoticeKind.LEGAL_TERMS),
    [sourceNotices],
  );

  return (
    <NoticeDialog
      pendingNotices={legalNotices}
      noticeToShow={noticeToShow}
      onNoticeClose={onNoticeClose}
      onNoticeAcknowledged={onNoticeAcknowledged}
    />
  );
}

/**
 * Holds pending legal and announcement notices for the app shell.
 * `pendingNotices` is an unawaited promise from `AuthenticatedAppFrame`, so
 * shell chrome paints without waiting on Core and only the notice overlays
 * suspend.
 */
export function NoticeDialogProvider({
  children,
  pendingNotices,
}: NoticeDialogProviderProps) {
  const [prevPendingNotices, setPrevPendingNotices] = useState(pendingNotices);
  const [refreshedNotices, setRefreshedNotices] = useState<Notice[] | null>(
    null,
  );
  const [dismissedIds, setDismissedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [noticeToShow, setNoticeToShow] = useState<Notice | null>(null);

  if (prevPendingNotices !== pendingNotices) {
    setPrevPendingNotices(pendingNotices);
    setRefreshedNotices(null);
    setDismissedIds(new Set());
  }

  const openNotice = useCallback((notice: Notice) => {
    setNoticeToShow(notice);
  }, []);

  const dismissNotice = useCallback((notice: Notice) => {
    setDismissedIds((current) => {
      const next = new Set(current);
      next.add(notice.id);
      return next;
    });
    void acknowledgeNoticeAction(notice.id);
  }, []);

  const value = useMemo<NoticeDialogInternalContextValue>(
    () => ({
      pendingNotices,
      refreshedNotices,
      dismissedIds,
      openNotice,
      dismissNotice,
    }),
    [dismissNotice, dismissedIds, openNotice, pendingNotices, refreshedNotices],
  );

  function handleNoticeClose() {
    setNoticeToShow(null);
  }

  async function handleNoticeAcknowledged() {
    const result = await getPendingNoticesAction();
    if (result.ok) {
      setRefreshedNotices(result.value);
      setDismissedIds(new Set());
    }
  }

  return (
    <NoticeDialogContext.Provider value={value}>
      {children}
      <Suspense fallback={null}>
        <PendingLegalNoticeDialog
          pendingNotices={pendingNotices}
          refreshedNotices={refreshedNotices}
          noticeToShow={noticeToShow}
          onNoticeClose={handleNoticeClose}
          onNoticeAcknowledged={handleNoticeAcknowledged}
        />
      </Suspense>
    </NoticeDialogContext.Provider>
  );
}

export function useNoticeDialog(): NoticeDialogContextValue {
  const context = useContext(NoticeDialogContext);

  if (!context) {
    throw new Error(
      "useNoticeDialog must be used within NoticeDialogProvider.",
    );
  }

  const initialNotices = use(context.pendingNotices);
  const sourceNotices = context.refreshedNotices ?? initialNotices;
  const announcementNotices = useMemo(
    () =>
      sourceNotices.filter(
        (notice) =>
          notice.kind === NoticeKind.ANNOUNCEMENT &&
          !context.dismissedIds.has(notice.id),
      ),
    [context.dismissedIds, sourceNotices],
  );

  return {
    openNotice: context.openNotice,
    dismissNotice: context.dismissNotice,
    announcementNotices,
  };
}
