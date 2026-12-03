import type { ComponentProps } from "react";
import { VIEW_PATHS, type View } from "../../lib/views";
import { viewIntent } from "./view-chunks";

interface ViewLinkProps extends Omit<ComponentProps<"a">, "href" | "onClick"> {
  view: View;
  open: (view: View) => void;
}

/**
 * A link to one of the app's pages, opened in place without a page load. Reaching for it (pointer, touch, focus)
 * warms the page's chunk, so it opens without a wait.
 */
export function ViewLink({ view, open, ...rest }: ViewLinkProps) {
  const intent = viewIntent(view);
  return (
    <a
      {...rest}
      href={VIEW_PATHS[view]}
      onPointerEnter={(event) => {
        intent.onPointerEnter();
        rest.onPointerEnter?.(event);
      }}
      onPointerDown={(event) => {
        intent.onPointerDown();
        rest.onPointerDown?.(event);
      }}
      onTouchStart={(event) => {
        intent.onTouchStart();
        rest.onTouchStart?.(event);
      }}
      onFocus={(event) => {
        intent.onFocus();
        rest.onFocus?.(event);
      }}
      onClick={(event) => {
        // A modified click opens the page in a new tab as usual.
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        open(view);
      }}
    />
  );
}
