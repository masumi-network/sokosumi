"use client";

import { type RefObject, useEffect, useEffectEvent, useRef } from "react";

/**
 * Owns the Document editor's view. The editor is an external system, so it is
 * created inside `host` once, destroyed on unmount, and told about a changed
 * `mode` through `reconfigure`; React never re-creates it from props.
 * Returns a ref to the live view.
 */
export function useDocumentEditorView<V extends { destroy(): void }>(
  host: RefObject<HTMLElement | null>,
  create: (parent: HTMLElement) => V,
  reconfigure: (view: V, mode: string) => void,
  mode: string,
): RefObject<V | null> {
  const view = useRef<V | null>(null);
  const build = useEffectEvent(create);
  const apply = useEffectEvent(reconfigure);

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const created = build(parent);
    view.current = created;
    return () => {
      view.current = null;
      created.destroy();
    };
  }, [host]);

  useEffect(() => {
    if (view.current) apply(view.current, mode);
  }, [mode]);

  return view;
}
