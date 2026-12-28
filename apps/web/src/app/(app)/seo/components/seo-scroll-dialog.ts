import type { FocusEvent } from "react";

/**
 * A form dialog that can grow past the screen: a 16px margin round it, a body that scrolls, and a footer below the
 * body. The footer is outside the scroll area, so it never covers a focused field, and its top border shows where
 * the body ends. The submit button sits in the footer, outside the form, and names the form with `form={id}`.
 * On a screen under 30em tall the header and the footer leave the body too little room, so there the whole dialog
 * scrolls and the footer scrolls with it: one scroll reaches the submit. A media query decides this, not a measured
 * height, so the mode stays the same while the content changes.
 * A dialog may take the first focus itself, as a place to start from: no outline round all of it.
 */
export const SEO_SCROLL_DIALOG_CLASS =
  "app-scrollbar flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-y-auto overscroll-contain outline-none sm:max-w-lg";

/**
 * The scrolling body under the dialog header. The 4px inner top keeps a focus ring on its first field in view.
 * `min-h-32` is the least body height that holds a label and a few lines of a field, in rem so it grows with the
 * text. A media query's em does not follow a root font size set in CSS, so a tall screen with large text can still
 * crowd the body: then it keeps this height and scrolls inside the scrolling dialog.
 */
export const SEO_SCROLL_DIALOG_BODY_CLASS =
  "app-scrollbar relative -mx-6 mt-3 min-h-32 overflow-y-auto overscroll-contain px-6 pt-1 pb-6 scroll-py-4 [@media(max-height:30em)]:shrink-0 [@media(max-height:30em)]:overflow-visible";

/** The footer at the dialog's foot, from edge to edge, with a top border. */
export const SEO_SCROLL_DIALOG_FOOTER_CLASS =
  "-mx-6 -mb-6 shrink-0 border-t px-6 pt-4 pb-6";

/** Keeps popovers inside the dialog so touch scroll works while the dialog locks body scroll. */
export const SEO_DIALOG_CONTENT_SELECTOR = '[data-slot="dialog-content"]';

/**
 * Brings the focused field into the body's view. Radix moves focus from the dialog's last control to its first
 * without scrolling, so the first field stayed above the scrolled body. Native Tab already scrolls; this is a no-op
 * then. Set it on the dialog, not the form: Shift+Tab from the first field wraps to Close, which sits outside the
 * form, and on a short screen Close had scrolled out of view.
 */
export function revealFocused(event: FocusEvent<HTMLElement>) {
  // A portaled overlay positions itself after autofocus. Scrolling here moves its anchor.
  if (
    !event.currentTarget.contains(event.target) ||
    event.target.closest('[data-slot="popover-content"]')
  )
    return;
  event.target.scrollIntoView({ block: "nearest" });
}
