import type { Connection } from "@sokosumi/core-client";
import { useState } from "react";

/**
 * The search query of `/connections`, prefilled from `?provider=`.
 *
 * The page stays mounted across navigations (Cache Components), so every change
 * of the param applies again. The first edit drops the param from the URL: a
 * reload does not bring the old search back, and the same link works again.
 */
export function useProviderSearch(
  provider: string | null,
  connections: Connection[],
  onArrive: () => void,
) {
  const seed = provider
    ? (connections.find((c) => c.provider === provider)?.name ?? provider)
    : "";
  const [query, setQuery] = useState(seed);
  const [seen, setSeen] = useState({ provider, seed });

  if (seen.provider !== provider) {
    setSeen({ provider, seed });
    if (provider) {
      setQuery(seed);
      onArrive();
    } else if (query === seen.seed) {
      // Left for the plain page without touching the prefill.
      setQuery("");
    }
  }

  function editQuery(value: string) {
    setQuery(value);
    if (!provider) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("provider");
    window.history.replaceState(null, "", url);
  }

  return [query, editQuery] as const;
}
