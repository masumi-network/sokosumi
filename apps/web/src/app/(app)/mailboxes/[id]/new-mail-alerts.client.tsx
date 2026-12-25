"use client";

import { BellOff, BellRing } from "lucide-react";
import { useTranslations } from "next-intl";
import { useOptimistic, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { setMailboxNewMailAlertsAction } from "@/lib/actions/mailbox/action";

/** The reader's own switch, for this Mailbox only. */
export function NewMailAlerts({
  mailboxId,
  enabled,
}: {
  mailboxId: string;
  enabled: boolean;
}) {
  const t = useTranslations("App.Mailboxes");
  const [checked, setChecked] = useOptimistic(enabled);
  const [isPending, startTransition] = useTransition();

  function handleChange(next: boolean) {
    startTransition(async () => {
      setChecked(next);
      try {
        const result = await setMailboxNewMailAlertsAction({
          mailboxId,
          newMailAlerts: next,
        });
        if (!result.ok) toast.error(t("Roster.error"));
      } catch {
        toast.error(t("Roster.error"));
      }
    });
  }

  return (
    <Button
      type="button"
      role="switch"
      size="icon"
      variant="ghost"
      className="size-10 shrink-0 md:size-8"
      aria-checked={checked}
      aria-label={t("NewMailAlerts.label")}
      title={t("NewMailAlerts.label")}
      disabled={isPending}
      onClick={() => handleChange(!checked)}
    >
      {checked ? <BellRing aria-hidden /> : <BellOff aria-hidden />}
    </Button>
  );
}
