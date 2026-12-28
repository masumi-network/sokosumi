"use client";

import { debounce, defaultRateLimit, useQueryState } from "nuqs";
import {
  type ComponentProps,
  type TransitionStartFunction,
  useRef,
  useState,
  useTransition,
} from "react";
import { PageSearchField } from "@/components/page-search-field";
import { getEnvPublicConfig } from "@/config/env.public";

/** The common query bound for paginated overview searches. */
const DEFAULT_PAGE_SEARCH_MAX_LENGTH = 200;

type PageQuerySearchFieldProps = Pick<
  ComponentProps<typeof PageSearchField>,
  "placeholder" | "inHeader" | "className" | "clearLabel" | "maxLength"
> & {
  startTransition?: TransitionStartFunction;
  /** The caller's transition is pending: pass it with `startTransition`. */
  loading?: boolean;
};

export function pageSearchUrlUpdates(value: string) {
  return {
    limitUrlUpdates: value
      ? debounce(getEnvPublicConfig().NEXT_PUBLIC_KEYBOARD_INPUT_DEBOUNCE_TIME)
      : defaultRateLimit,
  };
}

/** Search the full collection on the server while keeping the field focused. */
export function PageQuerySearchField({
  startTransition,
  loading = false,
  maxLength = DEFAULT_PAGE_SEARCH_MAX_LENGTH,
  ...field
}: PageQuerySearchFieldProps) {
  const [searching, startSearchTransition] = useTransition();
  // nuqs resolves every debounced call with one promise when the URL flushes,
  // and the server request starts in the transition at that moment, so the
  // spinner covers the debounce and the request without a gap.
  const [awaitingUrl, setAwaitingUrl] = useState(false);
  const latestUpdate = useRef(0);
  const [query, setQuery] = useQueryState("q", {
    defaultValue: "",
    shallow: false,
    clearOnDefault: true,
    startTransition: startTransition ?? startSearchTransition,
  });
  return (
    <PageSearchField
      {...field}
      maxLength={maxLength}
      value={query}
      loading={loading || searching || awaitingUrl}
      onValueChange={(next) => {
        const update = ++latestUpdate.current;
        setAwaitingUrl(true);
        void setQuery(next, pageSearchUrlUpdates(next)).finally(() => {
          if (latestUpdate.current === update) setAwaitingUrl(false);
        });
      }}
    />
  );
}
