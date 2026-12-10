"use client";

import type { DriveShare } from "@sokosumi/core-client";
import { useEffect, useEffectEvent, useState } from "react";
import { toast } from "sonner";
import type { DriveShareItem } from "@/app/drive/components/drive-share-dialog";
import {
  type FileStore,
  fetchDriveShare,
} from "@/lib/utils/file-search.client";

/**
 * Owns share and password draft state for `DriveShareDialog`, reloading the
 * share link whenever the target item or store changes.
 */
export function useDriveShareLoader(
  item: DriveShareItem | null,
  store: FileStore,
  loadFailedMessage: string,
) {
  const [share, setShare] = useState<DriveShare | null | undefined>(undefined);
  const [password, setPassword] = useState("");
  const onLoadFailed = useEffectEvent(() => {
    toast.error(loadFailedMessage);
  });

  useEffect(() => {
    if (!item) return;
    const controller = new AbortController();
    setShare(undefined);
    setPassword("");
    fetchDriveShare({
      store,
      target: item.target,
      signal: controller.signal,
    })
      .then((found) => {
        if (!controller.signal.aborted) setShare(found);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setShare(null);
        onLoadFailed();
      });
    return () => {
      controller.abort();
    };
  }, [item, store]);

  return { share, setShare, password, setPassword };
}
