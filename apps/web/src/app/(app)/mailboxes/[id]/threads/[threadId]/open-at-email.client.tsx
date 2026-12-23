"use client";

import { useState } from "react";

import { useFocusWhen } from "@/hooks/effects/use-focus-when";
import { useScrollIntoViewWhen } from "@/hooks/effects/use-scroll-into-view-when";
import { elementId } from "./email-side";

/**
 * Brings the reader to one email when the thread opens, and only then: mail
 * that arrives later must not take the focus from a reply being written. Null
 * opens it at the top; render it then too, or a later id would count as first.
 */
export function OpenAtEmail({ emailId }: { emailId: string | null }) {
  const [id] = useState(() => emailId && elementId(emailId));
  const email = () => (id ? document.getElementById(id) : null);
  useFocusWhen(
    () => email()?.querySelector<HTMLElement>("[tabindex]"),
    id !== null,
    {
      preventScroll: true,
    },
  );
  useScrollIntoViewWhen(email, id !== null, { block: "start" });
  return null;
}
