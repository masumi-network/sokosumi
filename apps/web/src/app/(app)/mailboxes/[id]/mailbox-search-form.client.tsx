"use client";

import Form from "next/form";
import { useState } from "react";
import { SearchFieldIcon } from "@/components/search-field-icon";
import { Input } from "@/components/ui/input";
import { SEARCH_PARAM } from "@/lib/analytics/mailbox-search";
import { listHref } from "./list-query";

/** Core's limit. */
const MAX_LENGTH = 256;

/**
 * Searches the whole Mailbox on Enter; empty leads back to the Inbox. The list
 * stays mounted across tabs, so the field follows `search`, but keeps what was
 * typed since it was sent.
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
  const [value, setValue] = useState(search);
  const [submitted, setSubmitted] = useState<string | null>(null);
  const [shown, setShown] = useState(search);
  if (shown !== search) {
    setShown(search);
    setSubmitted(null);
    if (submitted !== search) setValue(search);
  }
  const loading = submitted !== null && submitted !== search;

  return (
    <Form
      action={listHref(mailboxId, "")}
      role="search"
      className="relative shrink-0"
      onSubmit={() => setSubmitted(value.trim())}
    >
      <SearchFieldIcon
        loading={loading}
        className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
      />
      <Input
        type="search"
        name={SEARCH_PARAM}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        maxLength={MAX_LENGTH}
        placeholder={label}
        aria-label={label}
        aria-busy={loading || undefined}
        className="pl-9"
      />
    </Form>
  );
}
