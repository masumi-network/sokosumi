"use client";

import { useTranslations } from "next-intl";
import { useId, useOptimistic, useTransition } from "react";
import { toast } from "sonner";

import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { setMailboxSharedWithEveryoneAction } from "@/lib/actions/mailbox/action";

export function MailboxSharing({
  mailboxId,
  sharedWithEveryone,
}: {
  mailboxId: string;
  sharedWithEveryone: boolean;
}) {
  const t = useTranslations("App.Mailboxes");
  const id = useId();
  const [shared, setShared] = useOptimistic(sharedWithEveryone);
  const [isPending, startTransition] = useTransition();

  function handleChange(next: boolean) {
    startTransition(async () => {
      setShared(next);
      try {
        const result = await setMailboxSharedWithEveryoneAction({
          mailboxId,
          sharedWithEveryone: next,
        });
        if (!result.ok) toast.error(t("Roster.error"));
      } catch {
        toast.error(t("Roster.error"));
      }
    });
  }

  return (
    <section className="flex items-start justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <Label htmlFor={id}>{t("Sharing.label")}</Label>
        <p
          id={`${id}-description`}
          className="text-muted-foreground max-w-prose text-sm"
        >
          {t(sharedWithEveryone ? "Sharing.on" : "Sharing.off")}
        </p>
      </div>
      <Switch
        id={id}
        aria-describedby={`${id}-description`}
        checked={shared}
        disabled={isPending}
        onCheckedChange={handleChange}
      />
    </section>
  );
}
