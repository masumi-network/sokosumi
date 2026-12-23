import type { Mailbox } from "@sokosumi/core-client";
import { getFormatter, getTranslations } from "next-intl/server";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

/** Why the Mailbox sends no new email now, and until when. */
export async function ComposePause({
  pause,
}: {
  pause: NonNullable<Mailbox["composePause"]>;
}) {
  const [t, format] = await Promise.all([
    getTranslations("App.Mailboxes.ComposePause"),
    getFormatter(),
  ]);
  return (
    <Alert role="status">
      <AlertTitle>{t("title")}</AlertTitle>
      <AlertDescription>
        <p>{t(pause.reason)}</p>
        <p>
          {t("until", { time: format.dateTime(pause.until, "dateTimeMedium") })}
        </p>
      </AlertDescription>
    </Alert>
  );
}
