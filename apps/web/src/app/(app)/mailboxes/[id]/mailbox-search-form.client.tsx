"use client";

import Form from "next/form";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { SearchFieldIcon } from "@/components/search-field-icon";
import { Input } from "@/components/ui/input";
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

  return (
    <Form
      action={listHref(mailboxId, "")}
      role="search"
      className="relative shrink-0"
      onSubmit={(event) => {
        event.preventDefault();
        const words = value.trim();
        setSubmitted(words);
        startTransition(() =>
          router.push(listHref(mailboxId, listQuery("open", undefined, words))),
        );
      }}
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
