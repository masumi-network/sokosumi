"use client";

import {
  type AbstractIntlMessages,
  NextIntlClientProvider,
  useLocale,
  useMessages,
} from "next-intl";
import { type ReactNode, useMemo } from "react";

import { mergeMessages } from "@/i18n/pick-messages";

interface MergedMessagesProviderProps {
  children: ReactNode;
  messages: AbstractIntlMessages;
}

/**
 * Adds a route's messages to the bag above it, so a page ships only the
 * namespaces its own feature needs. Time zone, formats and `now` carry over
 * from the parent provider.
 */
export function MergedMessagesProvider({
  children,
  messages,
}: MergedMessagesProviderProps) {
  const locale = useLocale();
  const parent = useMessages();
  const merged = useMemo(
    () => mergeMessages(parent, messages),
    [parent, messages],
  );

  return (
    <NextIntlClientProvider locale={locale} messages={merged}>
      {children}
    </NextIntlClientProvider>
  );
}
