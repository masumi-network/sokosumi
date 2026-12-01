"use client";

import { useTranslations } from "next-intl";
import type { seoPlanReasoning } from "./seo-plan-message-model";

/** A label in front of the worker's text, in the reader's language. */
const LABEL_CLASS = "text-foreground font-medium";
const NOTE_CLASS =
  "border-control-border text-muted-foreground border-s-2 ps-3";

/**
 * What the worker weighed and turned down, and what to look at again later. Every text is the worker's own
 * English text; nothing shows for a plan without them.
 */
export function SeoPlanReasoning({
  alternative,
  revisit,
}: ReturnType<typeof seoPlanReasoning>) {
  const ui = useTranslations("App.Seo");
  return (
    <>
      {alternative ? (
        <p className={NOTE_CLASS}>
          <span className={LABEL_CLASS}>{ui("planMessage.alternative")}</span>{" "}
          <span lang="en">{alternative.option}</span>
          {alternative.whyNot ? (
            <>
              {" "}
              <span className={LABEL_CLASS}>{ui("planMessage.whyNot")}</span>{" "}
              <span lang="en">{alternative.whyNot}</span>
            </>
          ) : null}
        </p>
      ) : null}
      {revisit ? (
        <p className={NOTE_CLASS}>
          <span className={LABEL_CLASS}>{ui("planMessage.revisit")}</span>{" "}
          <span lang="en">{revisit}</span>
        </p>
      ) : null}
    </>
  );
}
