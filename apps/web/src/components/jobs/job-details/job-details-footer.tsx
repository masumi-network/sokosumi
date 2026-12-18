import type { Agent } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";

interface JobDetailsFooterProps {
  legal?: Agent["legal"] | null;
}

export function JobDetailsFooter({ legal }: JobDetailsFooterProps) {
  const t = useTranslations("App.Agents.Jobs.Footer");

  if (!legal) {
    return null;
  }

  const { terms, privacyPolicy, dpa, other } = legal;

  return (
    <div className="text-muted-foreground mt-4 mb-4 flex flex-wrap items-center justify-center gap-2">
      {terms ? (
        <a
          href={terms}
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-foreground text-sm transition-colors"
        >
          {t("termsAndConditions")}
        </a>
      ) : null}
      {privacyPolicy ? (
        <a
          href={privacyPolicy}
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-foreground text-sm transition-colors"
        >
          {t("privacyPolicy")}
        </a>
      ) : null}
      {dpa ? (
        <a
          href={dpa}
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-foreground text-sm transition-colors"
        >
          {t("dpa")}
        </a>
      ) : null}
      {other ? (
        <a
          href={other}
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-foreground text-sm transition-colors"
        >
          {t("customerSupport")}
        </a>
      ) : null}
    </div>
  );
}
