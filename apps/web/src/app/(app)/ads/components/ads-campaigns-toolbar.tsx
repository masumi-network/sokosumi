"use client";

import type { ProjectAdAccount } from "@sokosumi/core-client";
import { Plus } from "lucide-react";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { useQueryStates } from "nuqs";
import { useState } from "react";

import { adsSearchParams, type RangeParam } from "@/app/ads/ads-query";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import { AdsRangeToggle } from "./ads-range-toggle";

const AdsNewCampaignDialog = dynamic(
  () =>
    import("./ads-new-campaign-dialog").then(
      (module) => module.AdsNewCampaignDialog,
    ),
  { ssr: false },
);

const queryParsers = { account: adsSearchParams.account };

interface AdsCampaignsToolbarProps {
  accounts: ProjectAdAccount[];
  account: ProjectAdAccount;
  range: RangeParam;
}

/** Which campaigns show: the account and the days. The page header's filters. */
export function AdsCampaignsToolbar({
  accounts,
  account,
  range,
}: AdsCampaignsToolbarProps) {
  const t = useTranslations("App.Ads.campaigns");
  const [, setQuery] = useQueryStates(queryParsers, { shallow: false });

  return (
    <>
      {accounts.length > 1 ? (
        <Select
          value={account.id}
          onValueChange={(value) => void setQuery({ account: value })}
        >
          <SelectTrigger aria-label={t("account")} className="w-48" size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {accounts.map((candidate) => (
              <SelectItem key={candidate.id} value={candidate.id}>
                {candidate.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      <AdsRangeToggle range={range} />
    </>
  );
}

export function AdsNewCampaignButton({
  account,
  projectId,
}: {
  account: ProjectAdAccount;
  projectId: string;
}) {
  const t = useTranslations("App.Ads.campaigns");
  const [creating, setCreating] = useState(false);

  return (
    <>
      <Button onClick={() => setCreating(true)} type="button">
        <Plus aria-hidden className="size-4" />
        {t("new")}
      </Button>
      {creating ? (
        <AdsNewCampaignDialog
          account={account}
          onClose={() => setCreating(false)}
          projectId={projectId}
        />
      ) : null}
    </>
  );
}
