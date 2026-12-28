"use client";

import { type RefObject, useLayoutEffect } from "react";

/**
 * Opens and shuts a native `<dialog>` without the top layer (`show()` /
 * `close()`), so the page behind it stays live. Runs before paint, so the
 * dialog's own CSS transition starts from the first frame.
 */
export function useNonModalDialog(
  dialogRef: RefObject<HTMLDialogElement | null>,
  open: boolean,
): void {
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.show();
    if (!open && dialog.open) dialog.close();
  }, [dialogRef, open]);
}
