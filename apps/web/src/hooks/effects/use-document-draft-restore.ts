"use client";

import { useEffect, useEffectEvent } from "react";
import { loadDraft } from "@/lib/documents/document-drafts";

/**
 * On opening a Document, finds text kept in this browser for the same file
 * revision that never reached Core (a crash, or a dropped connection) and
 * hands it to `onRestore`.
 */
export function useDocumentDraftRestore(
  key: string,
  savedText: string,
  onRestore: (draft: string) => void,
): void {
  const restore = useEffectEvent(onRestore);
  useEffect(() => {
    let live = true;
    void loadDraft(key).then((draft) => {
      if (live && draft !== undefined && draft !== savedText) restore(draft);
    });
    return () => {
      live = false;
    };
  }, [key, savedText]);
}
