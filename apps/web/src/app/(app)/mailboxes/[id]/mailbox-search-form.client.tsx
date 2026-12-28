"use client";

import Form from "next/form";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { PageSearchField } from "@/components/page-search-field";
import { SEARCH_PARAM } from "@/lib/analytics/mailbox-search";
import { listHref, listQuery } from "./list-query";

/** Core's limit. */
const MAX_LENGTH = 256;

/**
 * Searches the whole Mailbox on Enter; empty leads back to the Inbox. The list
 * stays mounted across tabs, so the field follows `search`, but keeps what was
 * typed since it was sent. It is busy while the transition runs, which also
 * ends when another navigation takes over.
 */
export function MailboxSearchForm({
  mailboxId,
  search = "",
  label,
}: {
  mailboxId: string;
  search?: string;
  label: string;
}) {
  const router = useRouter();
  const [loading, startTransition] = useTransition();
  const [value, setValue] = useState(search);
  const [submitted, setSubmitted] = useState<string | null>(null);
  const [shown, setShown] = useState(search);
  const settled = submitted !== null && !loading;
  if (shown !== search || settled) {
    setShown(search);
    setSubmitted(null);
    if (submitted !== search) setValue(search);
  }

  function go(words: string) {
    setSubmitted(words);
    startTransition(() =>
      router.push(listHref(mailboxId, listQuery("open", undefined, words))),
    );
  }

  return (
    <Form
      action={listHref(mailboxId, "")}
      role="search"
      // The field itself is the header's item.
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        go(value.trim());
      }}
    >
      <PageSearchField
        inHeader
        name={SEARCH_PARAM}
        value={value}
        onValueChange={(next) => {
          setValue(next);
          // Emptied, the field closes: no search may stay on behind it.
          if (!next && search) go("");
        }}
        maxLength={MAX_LENGTH}
        placeholder={label}
        loading={loading}
      />
    </Form>
  );
}
