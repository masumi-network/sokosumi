import type { ComponentProps } from "react";
import { VIEW_PATHS, type View } from "../../lib/views";
import { preloadView } from "./view-chunks";

interface ViewLinkProps extends Omit<ComponentProps<"a">, "href" | "onClick"> {
  view: View;
  open: (view: View) => void;
}

/**
 * A link to one of the app's pages, opened in place without a page load. Pointing at, touching or tabbing to it
 * warms the page's chunk, so it opens without a wait.
 */
export function ViewLink({ view, open, ...rest }: ViewLinkProps) {
  return (
    <a
      {...rest}
      href={VIEW_PATHS[view]}
      onPointerEnter={(event) => {
        preloadView(view);
        rest.onPointerEnter?.(event);
      }}
      onTouchStart={(event) => {
        preloadView(view);
        rest.onTouchStart?.(event);
      }}
      onFocus={(event) => {
        preloadView(view);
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
