"use client";

import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useRoomPdfRenderer } from "@/hooks/effects/use-room-pdf-renderer";

function RoomPdfCanvas({ url, onRetry }: { url: string; onRetry: () => void }) {
  const t = useTranslations("Share.Room");
  const container = useRef<HTMLDivElement>(null);
  const state = useRoomPdfRenderer({ container, url, t });

  return (
    <div className="grid gap-3">
      {state === "loading" ? (
        <p className="text-muted-foreground text-sm" role="status">
          {t("loadingFile")}
        </p>
      ) : null}
      {state === "failed" ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-semantic-destructive text-sm" role="alert">
            {t("fileFailed")}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            {t("retry")}
          </Button>
        </div>
      ) : null}
      <div ref={container} className="grid gap-3" />
    </div>
  );
}

/**
 * A PDF drawn page by page onto canvases, so the browser's own viewer, with
 * its save button, never opens a file the room does not let people download.
 * The watermark is in the pages themselves, stamped by Core.
 */
export function RoomPdf({ url }: { url: string }) {
  const [attempt, setAttempt] = useState(0);
  return (
    <RoomPdfCanvas
      key={attempt}
      url={url}
      onRetry={() => setAttempt((count) => count + 1)}
    />
  );
}
