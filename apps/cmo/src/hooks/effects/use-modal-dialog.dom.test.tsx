// @vitest-environment happy-dom

import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useModalDialog } from "./use-modal-dialog";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function Harness({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useModalDialog(ref, open, onClose);
  return (
    <dialog ref={ref} aria-label="Inspector">
      <p>Details</p>
    </dialog>
  );
}

describe("useModalDialog", () => {
  it("opens via showModal, notifies on close event, and cleans up on unmount", async () => {
    const onClose = vi.fn();
    await act(async () => {
      root.render(<Harness open={true} onClose={onClose} />);
    });

    const dialog = container.querySelector("dialog");
    expect(dialog).not.toBeNull();
    expect(dialog?.open).toBe(true);

    // A queued close from a previous opening must not dismiss the current one.
    await act(async () => {
      dialog?.dispatchEvent(new Event("close"));
    });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      dialog?.close();
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.render(<Harness open={false} onClose={onClose} />);
    });
    expect(dialog?.open).toBe(false);
  });

  it("closes on outside pointerdown + pointerup when closedBy is unsupported", async () => {
    const onClose = vi.fn();
    await act(async () => {
      root.render(<Harness open={true} onClose={onClose} />);
    });

    const dialog = container.querySelector("dialog");
    if (!dialog) throw new Error("Missing dialog");
    vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue({
      left: 100,
      right: 500,
      top: 50,
      bottom: 450,
      width: 400,
      height: 400,
      x: 100,
      y: 50,
      toJSON: () => ({}),
    });

    // Drag starting inside and releasing outside should NOT dismiss.
    await act(async () => {
      dialog.dispatchEvent(
        new PointerEvent("pointerdown", { clientX: 200, clientY: 200 }),
      );
      dialog.dispatchEvent(
        new PointerEvent("pointerup", { clientX: 20, clientY: 20 }),
      );
    });
    expect(onClose).not.toHaveBeenCalled();

    // Press and release outside the dialog bounds dismisses cleanly.
    await act(async () => {
      dialog.dispatchEvent(
        new PointerEvent("pointerdown", { clientX: 20, clientY: 20 }),
      );
      dialog.dispatchEvent(
        new PointerEvent("pointerup", { clientX: 20, clientY: 20 }),
      );
    });
    expect(dialog.open).toBe(false);
  });
});
