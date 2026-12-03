"use client";

import {
  type AbstractIntlMessages,
  type IntlError,
  IntlErrorCode,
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
 * Outside production a message the bags do not ship throws, so tests and
 * `next dev` catch what client-message-coverage.test.ts cannot read.
 * Production keeps next-intl's default: log and show the key.
 */
const onError =
  process.env.NODE_ENV === "production"
    ? undefined
    : (error: IntlError) => {
        if (error.code === IntlErrorCode.MISSING_MESSAGE) {
          throw error;
        }
        console.error(error);
      };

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
    <NextIntlClientProvider locale={locale} messages={merged} onError={onError}>
      {children}
    </NextIntlClientProvider>
  );
}
