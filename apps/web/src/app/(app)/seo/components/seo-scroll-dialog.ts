import type { FocusEvent } from "react";

/**
 * A form dialog that can grow past the screen: a 16px margin round it, a body that scrolls, and a footer below the
 * body. The footer is outside the scroll area, so it never covers a focused field, and its top border shows where
 * the body ends. The submit button sits in the footer, outside the form, and names the form with `form={id}`.
 */
export const SEO_SCROLL_DIALOG_CLASS =
  "flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden sm:max-w-lg";

/** The scrolling body under the dialog header. The 4px inner top keeps a focus ring on its first field in view. */
export const SEO_SCROLL_DIALOG_BODY_CLASS =
  "app-scrollbar -mx-6 mt-3 min-h-0 overflow-y-auto px-6 pt-1 pb-4";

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
