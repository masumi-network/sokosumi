"use client";

import {
  type AvailableAdAccount,
  type FinalizeProjectAdConnectionResponse,
  type ProjectAdAccount,
  ProjectAdProvider,
} from "@sokosumi/core-client";
import { CORE_API_ERROR_KINDS, META_ADS_OFFERED } from "@sokosumi/utils";
import { Megaphone } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { PageEmpty } from "@/components/common/page-empty";
import { usePageListSearch } from "@/components/page-list-search";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { LIST_BOX_CLASS } from "@/components/ui/holder-surface";
import {
  attachAdAccounts,
  discardAdConnection,
  disconnectAdAccount,
  finalizeAdConnection,
  initiateAdConnection,
} from "@/lib/actions/ads/action";
import type { ActionError } from "@/lib/actions/errors/action-error";
import { useComposioConnection } from "@/lib/composio/use-composio-connection";
import { cn } from "@/lib/utils";

import { AdAccountPickerDialog } from "./ad-account-picker-dialog";

const PROVIDERS = Object.values(ProjectAdProvider);
const COMING_SOON_PROVIDERS = new Set<ProjectAdProvider>([
  ProjectAdProvider.META_ADS,
]);

interface PickerState {
  accounts: AvailableAdAccount[];
  connectionId: string;
  provider: ProjectAdProvider;
}

interface AdsAccountsProps {
  accounts: ProjectAdAccount[];
  projectId: string;
  /** A CMO Project: CMO runs its ads, so they are only read (ADR 0066). */
  readOnly?: boolean;
}

/**
 * The Accounts tab: connect Google Ads or Meta Ads through Composio's popup,
 * pick which of the login's ad accounts this project manages, and disconnect
 * them again. The list itself comes from the server, so writes revalidate
 * `/ads` rather than patching local state.
 */
export function AdsAccounts({
  accounts,
  projectId,
  readOnly = false,
}: AdsAccountsProps) {
  const t = useTranslations("App.Ads.accounts");
  const visibleAccounts = usePageListSearch(accounts, (account) => ({
    primary: [account.name, account.externalAccountId],
    secondary: [t(`providers.${account.provider}`), account.currency],
  }));
  const { connect } = useComposioConnection();
  const sectionRef = useRef<HTMLElement | null>(null);
  const [connecting, setConnecting] = useState<ProjectAdProvider | null>(null);
  // Providers Core said it has no auth config for, until the page reloads.
  const [unavailable, setUnavailable] = useState<readonly ProjectAdProvider[]>(
    [],
  );
  const [noAccountsFound, setNoAccountsFound] = useState(false);
  const [picker, setPicker] = useState<PickerState | null>(null);
  const [isAttaching, setIsAttaching] = useState(false);
  const [disconnectTarget, setDisconnectTarget] =
    useState<ProjectAdAccount | null>(null);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);

  function providerName(provider: ProjectAdProvider): string {
    return t(`providers.${provider}`);
  }

  function failConnect(
    provider: ProjectAdProvider,
    error: ActionError | null,
  ): void {
    if (error?.kind === CORE_API_ERROR_KINDS.INTEGRATION_NOT_CONFIGURED) {
      setUnavailable((current) =>
        current.includes(provider) ? current : [...current, provider],
      );
      return;
    }
    toast.error(t("errors.connect", { provider: providerName(provider) }));
  }

  function showFinalization(
    provider: ProjectAdProvider,
    { availableAccounts, connection }: FinalizeProjectAdConnectionResponse,
  ): void {
    if (availableAccounts.length === 0) {
      setNoAccountsFound(true);
    } else if (connection) {
      setPicker({
        accounts: availableAccounts,
        connectionId: connection.id,
        provider,
      });
    } else {
      failConnect(provider, null);
    }
  }

  async function handleConnect(provider: ProjectAdProvider): Promise<void> {
    const outcome = await connect({
      onStart: () => {
        setNoAccountsFound(false);
        setConnecting(provider);
      },
      initiate: () => initiateAdConnection({ projectId, provider }),
      finalize: (connectionId) =>
        finalizeAdConnection({ projectId, connectionId }),
    });

    switch (outcome.kind) {
      case "in_flight":
        toast.error(t("errors.inFlight"));
        return;
      case "popup_blocked":
        toast.error(t("errors.popupBlocked"));
        return;
      case "connected":
        showFinalization(provider, outcome.value);
        break;
      case "timeout":
        toast.error(t("errors.timeout"));
        break;
      case "failed":
        failConnect(provider, outcome.error);
        break;
      case "cancelled":
        break;
    }
    setConnecting(null);
  }

  async function handleAttach(externalAccountIds: string[]): Promise<void> {
    if (!picker) return;
    setIsAttaching(true);
    try {
      const result = await attachAdAccounts({
        projectId,
        adConnectionId: picker.connectionId,
        externalAccountIds,
      });
      if (!result.ok) {
        toast.error(t("errors.attach"));
        return;
      }
      toast.success(t("success.connected"));
      setPicker(null);
    } catch {
      toast.error(t("errors.attach"));
    } finally {
      setIsAttaching(false);
    }
  }

  /**
   * Closing the picker leaves a finalized connection with no accounts, which
   * Core would otherwise keep authorized. Discard it in the background.
   */
  function handleCancelPicker(): void {
    if (!picker) return;
    const adConnectionId = picker.connectionId;
    setPicker(null);
    void discardAdConnection({ projectId, adConnectionId })
      .then((result) => {
        if (!result.ok) toast.error(t("errors.discard"));
      })
      .catch(() => toast.error(t("errors.discard")));
  }

  async function handleDisconnect(account: ProjectAdAccount): Promise<void> {
    setDisconnectingId(account.id);
    try {
      const result = await disconnectAdAccount({
        projectId,
        accountId: account.id,
      });
      if (!result.ok) {
        toast.error(t("errors.disconnect"));
        return;
      }
      toast.success(t("success.disconnected"));
      setDisconnectTarget(null);
      // Dialog still traps focus until React paints the close; wait a tick.
      setTimeout(() => {
        sectionRef.current?.focus();
      }, 0);
    } catch {
      toast.error(t("errors.disconnect"));
    } finally {
      setDisconnectingId(null);
    }
  }

  const connectControls = readOnly ? null : (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-start">
        {PROVIDERS.filter(
          (provider) =>
            provider !== ProjectAdProvider.META_ADS || META_ADS_OFFERED,
        ).map((provider) => {
          const isComingSoon = COMING_SOON_PROVIDERS.has(provider);
          const isUnavailable = unavailable.includes(provider);
          const noteId = isComingSoon
            ? `ads-coming-soon-${provider}`
            : `ads-unavailable-${provider}`;
          const showNote = isComingSoon || isUnavailable;
          return (
            <div
              key={provider}
              className="flex flex-col items-stretch gap-1.5 sm:items-start"
            >
              <Button
                aria-describedby={showNote ? noteId : undefined}
                disabled={isComingSoon || isUnavailable || connecting !== null}
                loading={connecting === provider}
                onClick={() => void handleConnect(provider)}
                type="button"
              >
                {t("connect", { provider: providerName(provider) })}
                {isComingSoon ? (
                  <span
                    aria-hidden="true"
                    className="bg-background text-foreground border-border rounded-full border px-2 py-0.5 text-2xs font-medium"
                    id={noteId}
                  >
                    {t("comingSoon")}
                  </span>
                ) : null}
              </Button>
              {isUnavailable && !isComingSoon ? (
                <p className="text-muted-foreground text-xs" id={noteId}>
                  {t("unavailable", { provider: providerName(provider) })}
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
      {noAccountsFound ? (
        <p className="text-muted-foreground text-sm" role="status">
          {t("noAccountsFound")}
        </p>
      ) : null}
    </div>
  );

  return (
    <section
      aria-label={t("sectionLabel")}
      className="flex flex-col gap-6 outline-none"
      data-testid="ads-accounts"
      ref={sectionRef}
      tabIndex={-1}
    >
      {accounts.length === 0 ? (
        <PageEmpty
          kind="first"
          icon={Megaphone}
          action={connectControls}
          description={t(META_ADS_OFFERED ? "emptyBody" : "emptyBodyGoogle")}
          title={t("emptyTitle")}
        />
      ) : (
        <>
          {connectControls}
          <ul
            aria-label={t("listLabel")}
            className={cn(LIST_BOX_CLASS, "divide-border divide-y")}
          >
            {visibleAccounts.map((account) => (
              <li
                key={account.id}
                className="flex flex-col gap-2 px-3 py-2 md:flex-row md:items-center md:justify-between md:gap-4"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{account.name}</p>
                  <p className="text-muted-foreground text-xs">
                    {providerName(account.provider)} ·{" "}
                    {account.externalAccountId} · {account.currency}
                  </p>
                </div>
                {readOnly ? null : (
                  <Button
                    aria-label={t("disconnectLabel", { name: account.name })}
                    className="self-start md:self-auto"
                    disabled={disconnectingId === account.id}
                    onClick={() => setDisconnectTarget(account)}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    {t("disconnect")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {picker ? (
        <AdAccountPickerDialog
          accounts={picker.accounts}
          isAttaching={isAttaching}
          onAttach={(ids) => void handleAttach(ids)}
          onCancel={handleCancelPicker}
          provider={picker.provider}
        />
      ) : null}

      <AlertDialog
        open={disconnectTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDisconnectTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("disconnectDialog.title", {
                name: disconnectTarget?.name ?? "",
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("disconnectDialog.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={disconnectingId !== null}>
              {t("cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              loading={disconnectingId !== null}
              onClick={(event) => {
                event.preventDefault();
                if (disconnectTarget) void handleDisconnect(disconnectTarget);
              }}
            >
              {t("disconnectDialog.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
