"use client";

import type { ProjectSeoAction } from "@sokosumi/core-client";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { type ReactNode, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import type { SeoFixCheck } from "./seo-action-check-model";
import { SeoDismissalReason } from "./seo-dismissal-reason";
import {
  SeoFindingBody,
  SeoFindingEvidence,
  SeoFindingList,
  type SeoOverviewFinding,
} from "./seo-overview";
import { checkName, seoCheckedAt } from "./seo-overview-model";
import { SeoMetaLine, SeoSource, seoMarketName } from "./seo-shared";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

export function DetailPart({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-1.5">
      <h3 lang="en" className="font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** When, where and on which device the check read the finding, and the way to its full result. */
function EvidenceSource({
  finding,
  devices,
  model,
}: {
  finding: SeoOverviewFinding;
  /** The devices of every finding this line speaks for. */
  devices: SeoOverviewFinding["devices"];
  model: SeoWorkspaceModel;
}) {
  const t = useTranslations("App.Seo");
  const locale = useLocale();
  const format = useFormatter();
  const observation = model.data.observations.find(
    (item) => item.id === finding.observationId,
  );
  return (
    <SeoMetaLine
      className="text-xs"
      items={[
        [
          "date",
          t("actions.finding.checkedOn", {
            day: format.dateTime(new Date(seoCheckedAt(model.data, finding)), {
              dateStyle: "medium",
              timeZone: "UTC",
            }),
          }),
        ],
        ["device", devices.length === 1 ? t(`analysis.${devices[0]}`) : null],
        [
          "market",
          observation?.countryCode
            ? seoMarketName(
                locale,
                observation.countryCode,
                observation.languageCode,
              )
            : null,
        ],
        [
          "source",
          observation?.sourceTaskId ? (
            <SeoSource
              key="source"
              named
              observationId={finding.observationId}
              workspace={model.data}
            >
              {t("actions.finding.viewEvidence")}
            </SeoSource>
          ) : null,
        ],
      ]}
    />
  );
}

/** What the check found behind an action: one finding stands open, several are a list that opens one at a time. */
export function SeoActionEvidence({
  findings,
  model,
  className,
}: {
  findings: SeoOverviewFinding[];
  model: SeoWorkspaceModel;
  /** The tint of the action's severity. */
  className?: string;
}) {
  const t = useTranslations("App.Seo");
  const report = useSeoResultTranslations("App.Seo");
  const [first] = findings;
  if (!first) return null;
  if (findings.length > 1) {
    const pages = new Set(
      findings.map((finding) => finding.relatedPageUrl ?? finding.pageUrl),
    ).size;
    return (
      <DetailPart title={report("actions.checkFound")}>
        <p className="text-muted-foreground">
          {t("actions.finding.scope", { findings: findings.length, pages })}
        </p>
        <SeoFindingList
          model={model}
          findings={findings}
          showPage={pages > 1}
        />
        <EvidenceSource
          finding={first}
          devices={[...new Set(findings.flatMap((finding) => finding.devices))]}
          model={model}
        />
      </DetailPart>
    );
  }
  return (
    <DetailPart title={report("actions.checkFound")}>
      <div
        className={cn("space-y-1 rounded-md border-s-4 px-4 py-3", className)}
      >
        <p lang="en" className="font-medium break-words">
          {checkName(first.title)}
        </p>
        <SeoFindingEvidence finding={first} />
      </div>
      <EvidenceSource finding={first} devices={first.devices} model={model} />
      <SeoFindingBody
        model={model}
        finding={first}
        showPage={false}
        context="action"
      />
    </DetailPart>
  );
}

/**
 * How to tell whether the change worked, where the free check of the page cannot say it. A closed, verified or
 * dismissed action waits for no proof, and a strategy action names its own next check.
 */
export function SeoActionVerify({
  action,
  target,
  canRequest,
}: {
  action: ProjectSeoAction;
  target: SeoFixCheck;
  canRequest: boolean;
}) {
  const t = useTranslations("App.Seo");
  const report = useSeoResultTranslations("App.Seo");
  if (action.dismissed || action.decision || action.status === "verified")
    return null;
  const note = target.ok
    ? canRequest
      ? null
      : "permission"
    : target.reason === "closed"
      ? null
      : target.reason === "kind"
        ? "compare"
        : target.reason === "rules"
          ? "audit"
          : "source";
  return note ? (
    <DetailPart title={report("actions.nextCheck")}>
      <p>{t(`actions.verify.${note}`)}</p>
    </DetailPart>
  ) : null;
}

/** The last word on an action: hide it, with what that does in words, or bring it back. */
export function SeoActionDismiss({
  action,
  model,
}: {
  action: ProjectSeoAction;
  model: SeoWorkspaceModel;
}) {
  const t = useTranslations("App.Seo");
  const [busy, setBusy] = useState(false);
  const helpId = useId();
  const dismissed = action.dismissed === true;
  const { canEdit } = model.data.availableActions;
  if (!dismissed && !canEdit) return null;
  return (
    <section className="space-y-2 border-t pt-4">
      {/* The words keep a dismissed action from reading as verified: the check still finds the issue. */}
      {dismissed && action.status === "verified" ? null : (
        <p id={helpId} className="text-muted-foreground text-xs">
          {t(
            dismissed ? "actions.dismissed.note" : "actions.dismissActionHelp",
          )}
        </p>
      )}
      {dismissed && (
        <SeoDismissalReason
          reason={action.dismissedReason}
          canEdit={canEdit}
          pending={model.pending}
          onSave={(reason) => model.setActionDismissed(action, true, reason)}
        />
      )}
      {/* Not a fourth button in the bar at the foot: the bar is for the work. Dismiss only with the edit right, and
          never in place of a verification; Restore is the way back. */}
      {canEdit && (
        <Button
          type="button"
          size="sm"
          variant="link"
          className="hit-area text-muted-foreground h-auto p-0 text-xs"
          aria-describedby={helpId}
          loading={busy}
          disabled={model.pending && !busy}
          onClick={async () => {
            setBusy(true);
            try {
              await model.setActionDismissed(action, !dismissed);
            } finally {
              setBusy(false);
            }
          }}
        >
          {t(dismissed ? "actions.dismissed.restore" : "actions.dismissAction")}
        </Button>
      )}
    </section>
  );
}
