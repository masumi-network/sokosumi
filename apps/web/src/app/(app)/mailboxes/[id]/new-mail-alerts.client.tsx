"use client";

import { useTranslations } from "next-intl";
import { useId, useOptimistic, useTransition } from "react";
import { toast } from "sonner";

import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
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
  const id = useId();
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
    <div className="flex shrink-0 items-center gap-2">
      <Label htmlFor={id}>{t("NewMailAlerts.label")}</Label>
      <Switch
        id={id}
        checked={checked}
        disabled={isPending}
        onCheckedChange={handleChange}
      />
    </div>
  );
}
