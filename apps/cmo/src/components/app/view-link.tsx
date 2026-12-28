"use client";

import { type ComponentProps, createContext, useContext } from "react";
import { pagePath, type View } from "../../lib/views";
import { viewIntent } from "./view-chunks";

/** Active Cuso's project id, so modified-click new tabs stay on the same Cuso. */
export const CmoProjectIdContext = createContext<string | null>(null);

/** The route the app runs under when not its own (the design-system fixture). */
export const CmoPathBaseContext = createContext<string | null>(null);

interface ViewLinkProps extends Omit<ComponentProps<"a">, "href" | "onClick"> {
  view: View;
  fragment?: string;
  query?: Record<string, string>;
  open: (view: View) => void;
}

/**
 * A link to one of the app's pages, opened in place without a page load. Reaching for it (pointer, touch, focus)
 * warms the page's chunk, so it opens without a wait.
 */
export function ViewLink({
  view,
  open,
  fragment,
  query,
  ...rest
}: ViewLinkProps) {
  const intent = viewIntent(view);
  const projectId = useContext(CmoProjectIdContext);
  const base = useContext(CmoPathBaseContext);
  const path = pagePath(view, projectId, base);
  const search = query
    ? (path.includes("?") ? "&" : "?") + new URLSearchParams(query).toString()
    : "";
  return (
    <a
      {...rest}
      href={path + search + (fragment ? "#" + fragment : "")}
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
