"use client";

import { type RefObject, useEffect, useEffectEvent } from "react";

/**
 * Synchronizes a native HTML `<dialog>` element with the browser's top-layer
 * modal state (`showModal()` / `close()`), the `close` event, and a fallback
 * light-dismiss handler for browsers without native `closedby="any"` support.
 */
export function useModalDialog(
  dialogRef: RefObject<HTMLDialogElement | null>,
  open: boolean,
  onClose: () => void,
): void {
  const handleClose = useEffectEvent(onClose);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      if (!dialog.open) {
        if (typeof dialog.showModal === "function") {
          dialog.showModal();
        } else {
          dialog.setAttribute("open", "");
        }
      }
    } else if (dialog.open) {
      if (typeof dialog.close === "function") {
        dialog.close();
      } else {
        dialog.removeAttribute("open");
      }
    }

    if (!open) return;

    const onDialogClose = () => {
      // A close event from Strict Mode cleanup can arrive after the dialog reopened.
      if (dialog.open) return;
      dialog.returnValue = "";
      handleClose();
    };
    dialog.addEventListener("close", onDialogClose);

    // Fallback for browsers without native `closedby="any"` (e.g. Safari):
    // require both pointerdown and pointerup outside the dialog box so text
    // selection drags ending on the backdrop do not dismiss it.
    const needsFallback =
      typeof HTMLDialogElement !== "undefined" &&
      !("closedBy" in HTMLDialogElement.prototype);

    let pressedOutside = false;
    const isOutside = (event: PointerEvent): boolean => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };

    const onPointerDown = (event: PointerEvent) => {
      pressedOutside = isOutside(event);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (!pressedOutside || !isOutside(event)) return;
      pressedOutside = false;
      if (typeof dialog.close === "function") {
        dialog.close();
      } else {
        dialog.removeAttribute("open");
        handleClose();
      }
    };

    if (needsFallback) {
      dialog.addEventListener("pointerdown", onPointerDown);
      dialog.addEventListener("pointerup", onPointerUp);
    }

    return () => {
      dialog.removeEventListener("close", onDialogClose);
      if (needsFallback) {
        dialog.removeEventListener("pointerdown", onPointerDown);
        dialog.removeEventListener("pointerup", onPointerUp);
      }
      if (dialog.open) {
        if (typeof dialog.close === "function") {
          dialog.close();
        } else {
          dialog.removeAttribute("open");
        }
      }
    };
  }, [dialogRef, open]);
}
