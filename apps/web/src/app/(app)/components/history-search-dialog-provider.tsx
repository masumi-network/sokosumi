"use client";

import { lazyChunk, usePreloadWhenIdle } from "@sokosumi/lazy-chunk";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useRef,
  useState,
} from "react";
import { DefaultErrorBoundaryError } from "@/components/default-error-boundary";
import { ChunkBoundary } from "@/components/lazy-chunk";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCoreNetwork } from "@/contexts/core-network-context";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import useIsApplePlatform from "@/hooks/use-is-apple-platform";
import { isEditableKeyboardTarget } from "@/lib/utils/is-editable-keyboard-target";

// `dynamic` repeats the `import()` inline: Next reads it there to preload the
// chunk of a server-rendered view.
const dialog = lazyChunk(
  dynamic(() =>
    import("@/app/components/history-search-dialog").then(
      (module) => module.HistorySearchDialog,
    ),
  ),
  () =>
    import("@/app/components/history-search-dialog").then(
      (module) => module.HistorySearchDialog,
    ),
);
const HistorySearchDialog = dialog.Component;

interface HistorySearchContextValue {
  /** `opener` gets focus back when the dialog closes. */
  openHistorySearch: (opener?: HTMLElement | null) => void;
  searchShortcutLabel: string;
}

const HistorySearchContext = createContext<HistorySearchContextValue | null>(
  null,
);

export function useHistorySearch() {
  const context = useContext(HistorySearchContext);
  if (!context) {
    throw new Error(
      "useHistorySearch must be used within HistorySearchDialogProvider.",
    );
  }

  return context;
}

/**
 * Soft read for layout chrome that may SSR under the app Suspense fallback
 * (`AppShellLoadingFrame`) before `HistorySearchDialogProvider` mounts.
 * Instant Navigations validation uses that path — throwing there drops the
 * page segment and fails `instant` checks.
 */
export function useOptionalHistorySearch(): HistorySearchContextValue | null {
  return useContext(HistorySearchContext);
}

interface HistorySearchDialogProviderProps {
  activeOrganizationId: string | null;
  currentUserId: string;
  children: ReactNode;
}

export function HistorySearchDialogProvider({
  activeOrganizationId,
  currentUserId,
  children,
}: HistorySearchDialogProviderProps) {
  const network = useCoreNetwork();
  const tSearch = useTranslations("App.HistorySearchDialog");
  const [open, setOpen] = useState(false);
  // The dialog and its chunk wait for the first open; idle warms the chunk.
  const [opened, setOpened] = useState(false);
  usePreloadWhenIdle(dialog.preload);
  const isApplePlatform = useIsApplePlatform();
  const searchShortcutLabel = isApplePlatform ? "⌘K" : "Ctrl+K";

  // The dialog has no DialogTrigger, so Radix cannot return focus itself.
  const openerRef = useRef<HTMLElement | null>(null);

  const openHistorySearch = useCallback(
    (opener?: HTMLElement | null) => {
      // Already open (⌘K again): keep the original opener, not a dialog control.
      if (open) return;
      openerRef.current =
        opener ??
        (document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null);
      setOpened(true);
      setOpen(true);
    },
    [open],
  );

  const restoreOpenerFocus = useCallback((event: Event) => {
    const opener = openerRef.current;
    openerRef.current = null;
    if (opener?.isConnected) {
      event.preventDefault();
      opener.focus();
    }
  }, []);

  useEventListener("window", "keydown", (event) => {
    if (isEditableKeyboardTarget(event.target)) {
      return;
    }

    if (event.key?.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey)) {
      return;
    }

    event.preventDefault();
    openHistorySearch();
  });

  return (
    <HistorySearchContext.Provider
      value={{ openHistorySearch, searchShortcutLabel }}
    >
      {children}
      {opened ? (
        <ChunkBoundary
          boundaryName="history-search-dialog"
          chunks={[dialog]}
          loading={null}
          // In a dialog bound to `open`, not inline in the app shell: the
          // reader closes it and Search opens again.
          fallback={(retry) => (
            <Dialog open={open} onOpenChange={setOpen}>
              <DialogContent onCloseAutoFocus={restoreOpenerFocus}>
                <DialogTitle className="sr-only">
                  {tSearch("title")}
                </DialogTitle>
                <DialogDescription className="sr-only">
                  {tSearch("description")}
                </DialogDescription>
                <DefaultErrorBoundaryError onRetry={retry} />
              </DialogContent>
            </Dialog>
          )}
        >
          <HistorySearchDialog
            key={JSON.stringify([network, activeOrganizationId])}
            open={open}
            onOpenChange={setOpen}
            onCloseAutoFocus={restoreOpenerFocus}
            activeOrganizationId={activeOrganizationId}
            currentUserId={currentUserId}
            labels={{
              dialogTitle: tSearch("title"),
              dialogDescription: tSearch("description"),
              searchPlaceholder: tSearch("searchPlaceholder"),
              empty: tSearch("empty"),
              loading: tSearch("loading"),
              error: tSearch("error"),
              created: tSearch("created"),
              filesGroup: tSearch("filesGroup"),
              filesSeeAll: tSearch("filesSeeAll"),
              tasksSeeAll: (query) => tSearch("tasksSeeAll", { query }),
              filesFilenameMatch: tSearch("filesFilenameMatch"),
              peopleGroup: tSearch("peopleGroup"),
              eventsGroup: tSearch("eventsGroup"),
              eventAllDay: tSearch("eventAllDay"),
              copyEmail: (email) => tSearch("copyEmail", { email }),
              emailCopied: tSearch("emailCopied"),
              emailCopyFailed: tSearch("emailCopyFailed"),
              mentionInTask: (name) => tSearch("mentionInTask", { name }),
              tagsGroup: tSearch("tagsGroup"),
              tagTasksGroup: (tag) => tSearch("tagTasksGroup", { tag }),
              tagsError: tSearch("tagsError"),
              tagTasksError: tSearch("tagTasksError"),
              projectsGroup: tSearch("projectsGroup"),
              channelsGroup: tSearch("channelsGroup"),
              schedulesGroup: tSearch("schedulesGroup"),
              coworkersGroup: tSearch("coworkersGroup"),
              newTask: tSearch("newTask"),
              teammatesGroup: tSearch("teammatesGroup"),
              message: tSearch("message"),
              messageFailed: (name) => tSearch("messageFailed", { name }),
              messageOpening: (name) => tSearch("messageOpening", { name }),
            }}
          />
        </ChunkBoundary>
      ) : null}
    </HistorySearchContext.Provider>
  );
}
