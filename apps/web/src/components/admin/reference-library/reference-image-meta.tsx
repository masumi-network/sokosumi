"use client";

import type { AdminReferenceImage } from "@sokosumi/core-client";
import { useFormatter, useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";

interface ReferenceImageMetaProps {
  image: AdminReferenceImage;
}

/**
 * Everything a reviewer reads beside a reference image, below its title:
 * the card in the deck and the grid's detail dialog both show it.
 */
export function ReferenceImageMeta({ image }: ReferenceImageMetaProps) {
  const t = useTranslations("App.Admin.ReferenceLibrary");
  const formatter = useFormatter();
  const byline = [image.maker, image.date].filter(Boolean).join(" · ");
  const sourceLine = [image.source, image.credit].filter(Boolean).join(" · ");

  return (
    <div className="space-y-4 text-sm">
      {byline && <p className="text-muted-foreground">{byline}</p>}

      <div className="flex flex-wrap gap-1.5">
        {image.kind && <Badge variant="outline">{image.kind}</Badge>}
        {image.era && <Badge variant="outline">{image.era}</Badge>}
        {image.reviewFlags.map((flag) => (
          <Badge key={flag} variant="muted">
            {t(`flags.${flag}`)}
          </Badge>
        ))}
      </div>

      {image.description && (
        <p className="max-w-prose leading-relaxed">{image.description}</p>
      )}

      <p className="text-muted-foreground tabular-nums">
        {t("meta.usable", { usable: image.usable })}
        <span aria-hidden="true"> · </span>
        {t("meta.priority", { priority: image.reviewPriority })}
        <span aria-hidden="true"> · </span>
        {image.width}×{image.height}
      </p>

      {image.reviewedBy && image.reviewedAt && (
        <p className="text-muted-foreground">
          {t("meta.reviewed", {
            status: t(`statuses.${image.reviewStatus}`),
            name: image.reviewedBy.name,
            date: formatter.dateTime(image.reviewedAt, "dateTime"),
          })}
        </p>
      )}

      {sourceLine && (
        <p className="text-muted-foreground text-xs break-words">
          {sourceLine}
        </p>
      )}
    </div>
  );
}
