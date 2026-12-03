import { type FocusEvent, useMemo, useState } from "react";
import { useLayoutResizeObserver } from "@/hooks/effects/use-resize-observer";

/**
 * A form dialog that can grow past the screen: a 16px margin round it, a body that scrolls, and a footer below the
 * body. The footer is outside the scroll area, so it never covers a focused field, and its top border shows where
 * the body ends. The submit button sits in the footer, outside the form, and names the form with `form={id}`.
 * Where the screen is too short for a usable body beside the header and the footer (a short window, or large text),
 * `useScrollDialogFit` marks the dialog `data-cramped`: then the whole dialog scrolls and the footer scrolls with
 * it, so one scroll reaches the submit. Only one of the two ever scrolls, so a wheel never stops in the body.
 */
export const SEO_SCROLL_DIALOG_CLASS =
  "app-scrollbar flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden data-cramped:overflow-y-auto sm:max-w-lg";

/** The scrolling body under the dialog header. The 4px inner top keeps a focus ring on its first field in view. */
export const SEO_SCROLL_DIALOG_BODY_CLASS =
  "app-scrollbar -mx-6 mt-3 min-h-0 overflow-y-auto px-6 pt-1 pb-4 in-data-cramped:shrink-0 in-data-cramped:overflow-visible";

/** The least body height that holds a label and a few lines of a field, in rem so it grows with the text. */
const MIN_BODY_REM = 8;

/** The footer at the dialog's foot, from edge to edge, with a top border. */
export const SEO_SCROLL_DIALOG_FOOTER_CLASS =
  "-mx-6 -mb-6 border-t px-6 pt-4 pb-6";

/**
 * Brings the focused field into the body's view. Radix moves focus from the dialog's last control to its first
 * without scrolling, so the first field stayed above the scrolled body. Native Tab already scrolls; this is a no-op
 * then.
 */
export function revealFocused(event: FocusEvent<HTMLElement>) {
  event.target.scrollIntoView({ block: "nearest" });
}

/**
 * Marks the dialog round the body as `data-cramped` while the body would get less than `MIN_BODY_REM` beside the
 * header and the footer. Everything but the body is `scrollHeight - offsetHeight`, the same whether the body or the
 * dialog scrolls, so the mark does not flip back and forth. Returns the body's ref: a callback, because the body
 * mounts in the dialog's portal after its parent's effects have run.
 */
export function useScrollDialogFit() {
  const [body, setBody] = useState<HTMLElement | null>(null);
  const dialog = body?.closest<HTMLElement>("[data-slot=dialog-content]");
  const targets = useMemo(() => [dialog, body], [dialog, body]);
  useLayoutResizeObserver(
    targets,
    () => {
      if (!body || !dialog) return;
      const rem = Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      );
      const rest = dialog.scrollHeight - body.offsetHeight;
      dialog.toggleAttribute(
        "data-cramped",
        dialog.clientHeight - rest < MIN_BODY_REM * rem,
      );
    },
    { immediate: true },
  );
  return setBody;
}
