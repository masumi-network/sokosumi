"use client";

import { useEffect, useEffectEvent } from "react";
import {
  type Draft,
  loadDraft,
  SAVED_COPY_MS,
} from "@/lib/documents/document-drafts";

/**
 * On opening a Document, finds text kept in this browser that Core does not
 * show yet and hands it to `onRestore`: text typed but never saved (a crash,
 * a dropped connection), or text saved a moment ago that storage still
 * answers with the older copy of.
 */
export function useDocumentDraftRestore(
  key: string,
  serverText: string,
  onRestore: (draft: Draft) => void,
): void {
  const restore = useEffectEvent(onRestore);
  useEffect(() => {
    let live = true;
    void loadDraft(key).then((draft) => {
      if (!live || !draft || draft.text === serverText) return;
      const recentlySaved =
        draft.savedEtag !== undefined && Date.now() - draft.at < SAVED_COPY_MS;
      if (draft.savedEtag === undefined || recentlySaved) restore(draft);
    });
    return () => {
      live = false;
    };
  }, [key, serverText]);
}
