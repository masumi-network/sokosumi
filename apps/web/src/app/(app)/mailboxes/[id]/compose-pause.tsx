import type { Mailbox } from "@sokosumi/core-client";
import { getFormatter, getTranslations } from "next-intl/server";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

import { RefreshWhenPauseEnds } from "./refresh-when-pause-ends.client";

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
      {/* Counted here, so a wrong clock on the device does not matter. */}
      <RefreshWhenPauseEnds
        endsInMs={Math.max(0, pause.until.getTime() - Date.now())}
      />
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
