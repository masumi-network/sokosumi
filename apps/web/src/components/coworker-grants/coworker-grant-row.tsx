"use client";

import {
  type CoworkerGrant,
  CoworkerGrantScope,
  CoworkerGrantStatus,
  CoworkerSpendPolicy,
} from "@sokosumi/core-client";
import { ChevronDown, ChevronUp, Pause, Play, ShieldBan } from "lucide-react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  pauseWorkspaceCoworkerGrantAction,
  resumeWorkspaceCoworkerGrantAction,
  revokeWorkspaceCoworkerGrantAction,
  upsertWorkspaceCoworkerGrantAction,
} from "@/lib/actions/coworker-grants/action";
import { cn } from "@/lib/utils";

const ALL_SCOPES: readonly CoworkerGrantScope[] = [
  CoworkerGrantScope.TASKS_COLLABORATE,
  CoworkerGrantScope.CREDITS_SPEND_AGENTS,
  CoworkerGrantScope.CREDITS_CHARGE_USAGE,
  CoworkerGrantScope.TASKS_CREATE_AND_SCHEDULE,
  CoworkerGrantScope.WORKSPACE_DATA_READ,
  CoworkerGrantScope.WORKSPACE_DATA_WRITE,
];

const SCOPE_MESSAGE_KEY = {
  [CoworkerGrantScope.TASKS_COLLABORATE]: "tasks_collaborate",
  [CoworkerGrantScope.CREDITS_SPEND_AGENTS]: "credits_spend_agents",
  [CoworkerGrantScope.CREDITS_CHARGE_USAGE]: "credits_charge_usage",
  [CoworkerGrantScope.TASKS_CREATE_AND_SCHEDULE]: "tasks_create_and_schedule",
  [CoworkerGrantScope.WORKSPACE_DATA_READ]: "workspace_data_read",
  [CoworkerGrantScope.WORKSPACE_DATA_WRITE]: "workspace_data_write",
} as const satisfies Record<CoworkerGrantScope, string>;

const SPEND_POLICIES: readonly CoworkerSpendPolicy[] = [
  CoworkerSpendPolicy.NONE,
  CoworkerSpendPolicy.APPROVE_EACH,
  CoworkerSpendPolicy.CAPPED,
  CoworkerSpendPolicy.UNLIMITED,
];

interface CoworkerGrantRowProps {
  workspaceId: string;
  organizationSlug?: string | null;
  grant: CoworkerGrant;
  canEdit: boolean;
}

type CapParseResult = { ok: true; value: number | null } | { ok: false };

function parseCapInput(value: string): CapParseResult {
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, value: null };
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return { ok: false };
  }
  return { ok: true, value: parsed };
}

type PendingGrantAction = "save" | "pause" | "revoke" | null;

function toInputString(value: number | null): string {
  return value === null ? "" : String(value);
}

export function CoworkerGrantRow({
  workspaceId,
  organizationSlug,
  grant,
  canEdit,
}: CoworkerGrantRowProps) {
  const t = useTranslations("Components.CoworkerGrants");
  const formatter = useFormatter();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [pendingAction, setPendingAction] = useState<PendingGrantAction>(null);
  const pendingActionRef = useRef<PendingGrantAction>(null);
  const [isExpanded, setIsExpanded] = useState(false);

  const [scopes, setScopes] = useState<CoworkerGrantScope[]>(grant.scopes);
  const [spendPolicy, setSpendPolicy] = useState<CoworkerSpendPolicy>(
    grant.spendPolicy,
  );
  const [maxPerCharge, setMaxPerCharge] = useState(() =>
    toInputString(grant.maxPerChargeCredits),
  );
  const [maxDaily, setMaxDaily] = useState(() =>
    toInputString(grant.maxDailyCredits),
  );
  const [maxMonthly, setMaxMonthly] = useState(() =>
    toInputString(grant.maxMonthlyCredits),
  );
  const [defaultTaskMax, setDefaultTaskMax] = useState(() =>
    toInputString(grant.defaultTaskMaxCredits),
  );
  const [capError, setCapError] = useState(false);

  const grantSignature = JSON.stringify({
    spendPolicy: grant.spendPolicy,
    scopes: grant.scopes,
    maxPerChargeCredits: grant.maxPerChargeCredits,
    maxDailyCredits: grant.maxDailyCredits,
    maxMonthlyCredits: grant.maxMonthlyCredits,
    defaultTaskMaxCredits: grant.defaultTaskMaxCredits,
  });
  const [syncedSignature, setSyncedSignature] = useState(grantSignature);
  if (syncedSignature !== grantSignature) {
    setSyncedSignature(grantSignature);
    setScopes(grant.scopes);
    setSpendPolicy(grant.spendPolicy);
    setMaxPerCharge(toInputString(grant.maxPerChargeCredits));
    setMaxDaily(toInputString(grant.maxDailyCredits));
    setMaxMonthly(toInputString(grant.maxMonthlyCredits));
    setDefaultTaskMax(toInputString(grant.defaultTaskMaxCredits));
    setCapError(false);
  }

  const parsedMaxPerCharge = parseCapInput(maxPerCharge);
  const parsedMaxDaily = parseCapInput(maxDaily);
  const parsedMaxMonthly = parseCapInput(maxMonthly);
  const parsedDefaultTaskMax = parseCapInput(defaultTaskMax);
  const isActionBusy = isPending || pendingAction !== null;

  const revokeDialogRef = useRef<HTMLDialogElement>(null);
  const revokeTitleId = useId();
  const isThirdParty = grant.coworker.vendorTrustTier === "THIRD_PARTY";
  const isPaused = Boolean(grant.pausedAt);
  const isRevoked = grant.status === CoworkerGrantStatus.REVOKED;
  const isDenied = grant.status === CoworkerGrantStatus.DENIED;
  const isPendingGrant = grant.status === CoworkerGrantStatus.PENDING;
  const isExpired =
    grant.expiresAt !== null && new Date(grant.expiresAt) <= new Date();
  const isInactive =
    isRevoked || isDenied || isPendingGrant || isExpired || isPaused;

  const isDirty =
    spendPolicy !== grant.spendPolicy ||
    maxPerCharge !== toInputString(grant.maxPerChargeCredits) ||
    maxDaily !== toInputString(grant.maxDailyCredits) ||
    maxMonthly !== toInputString(grant.maxMonthlyCredits) ||
    defaultTaskMax !== toInputString(grant.defaultTaskMaxCredits) ||
    scopes.length !== grant.scopes.length ||
    scopes.some((scope) => !grant.scopes.includes(scope));

  function resetForm() {
    setScopes(grant.scopes);
    setSpendPolicy(grant.spendPolicy);
    setMaxPerCharge(toInputString(grant.maxPerChargeCredits));
    setMaxDaily(toInputString(grant.maxDailyCredits));
    setMaxMonthly(toInputString(grant.maxMonthlyCredits));
    setDefaultTaskMax(toInputString(grant.defaultTaskMaxCredits));
    setCapError(false);
  }

  function toggleScope(scope: CoworkerGrantScope) {
    setScopes((current) =>
      current.includes(scope)
        ? current.filter((entry) => entry !== scope)
        : [...current, scope],
    );
  }

  function applySuggestedCaps() {
    const suggestedTask = grant.suggestedTaskMaxCredits;
    setDefaultTaskMax(String(suggestedTask));
    if (!maxPerCharge.trim()) {
      setMaxPerCharge(String(suggestedTask));
    }
    if (!maxDaily.trim()) {
      setMaxDaily(String(suggestedTask * 3));
    }
    if (spendPolicy === CoworkerSpendPolicy.NONE) {
      setSpendPolicy(CoworkerSpendPolicy.CAPPED);
    }
  }

  function handleSave() {
    if (pendingActionRef.current !== null || isActionBusy) return;
    if (
      !parsedMaxPerCharge.ok ||
      !parsedMaxDaily.ok ||
      !parsedMaxMonthly.ok ||
      !parsedDefaultTaskMax.ok
    ) {
      setCapError(true);
      toast.error(t("invalidCapError"));
      return;
    }

    setCapError(false);
    pendingActionRef.current = "save";
    setPendingAction("save");
    startTransition(async () => {
      try {
        const result = await upsertWorkspaceCoworkerGrantAction({
          workspaceId,
          coworkerId: grant.coworkerId,
          organizationSlug,
          status: "GRANTED",
          scopes,
          spendPolicy,
          maxPerChargeCredits: parsedMaxPerCharge.value,
          maxDailyCredits: parsedMaxDaily.value,
          maxMonthlyCredits: parsedMaxMonthly.value,
          defaultTaskMaxCredits: parsedDefaultTaskMax.value,
        });
        if (!result.ok) {
          toast.error(t("saveError"));
          return;
        }
        setMaxPerCharge(toInputString(parsedMaxPerCharge.value));
        setMaxDaily(toInputString(parsedMaxDaily.value));
        setMaxMonthly(toInputString(parsedMaxMonthly.value));
        setDefaultTaskMax(toInputString(parsedDefaultTaskMax.value));
        toast.success(t("saveSuccess", { name: grant.coworker.name }));
        router.refresh();
      } catch {
        toast.error(t("saveError"));
      } finally {
        pendingActionRef.current = null;
        setPendingAction(null);
      }
    });
  }

  function handlePauseToggle() {
    if (pendingActionRef.current !== null || isActionBusy) return;
    const wasPaused = isPaused;
    pendingActionRef.current = "pause";
    setPendingAction("pause");
    startTransition(async () => {
      try {
        const action = wasPaused
          ? resumeWorkspaceCoworkerGrantAction
          : pauseWorkspaceCoworkerGrantAction;
        const result = await action({
          workspaceId,
          coworkerId: grant.coworkerId,
          organizationSlug,
        });
        if (!result.ok) {
          toast.error(wasPaused ? t("resumeError") : t("pauseError"));
          return;
        }
        toast.success(
          wasPaused
            ? t("resumeSuccess", { name: grant.coworker.name })
            : t("pauseSuccess", { name: grant.coworker.name }),
        );
        router.refresh();
      } catch {
        toast.error(wasPaused ? t("resumeError") : t("pauseError"));
      } finally {
        pendingActionRef.current = null;
        setPendingAction(null);
      }
    });
  }

  function openRevokeDialog() {
    revokeDialogRef.current?.showModal();
  }

  function closeRevokeDialog() {
    if (pendingActionRef.current === "revoke") return;
    const dialog = revokeDialogRef.current;
    if (!dialog) return;
    dialog.returnValue = "";
    if (dialog.open) {
      dialog.close();
    }
  }

  function handleRevokeConfirm() {
    if (pendingActionRef.current !== null || isActionBusy) return;
    pendingActionRef.current = "revoke";
    setPendingAction("revoke");
    startTransition(async () => {
      try {
        const result = await revokeWorkspaceCoworkerGrantAction({
          workspaceId,
          coworkerId: grant.coworkerId,
          organizationSlug,
        });
        if (!result.ok) {
          toast.error(t("revokeError"));
          return;
        }
        const dialog = revokeDialogRef.current;
        if (dialog) {
          dialog.returnValue = "";
          if (dialog.open) {
            dialog.close();
          }
        }
        toast.success(t("revokeSuccess", { name: grant.coworker.name }));
        router.refresh();
      } catch {
        toast.error(t("revokeError"));
      } finally {
        pendingActionRef.current = null;
        setPendingAction(null);
      }
    });
  }

  const spent24hLabel = formatter.number(grant.spent24hCredits, {
    maximumFractionDigits: 2,
  });
  const dailyCapLabel =
    grant.maxDailyCredits !== null
      ? formatter.number(grant.maxDailyCredits, { maximumFractionDigits: 2 })
      : null;
  const dailyPct =
    grant.maxDailyCredits && grant.maxDailyCredits > 0
      ? Math.min(
          100,
          Math.round((grant.spent24hCredits / grant.maxDailyCredits) * 100),
        )
      : null;

  const statusBadgeText = isRevoked
    ? t("statusRevoked")
    : isDenied
      ? t("statusDenied")
      : isPendingGrant
        ? t("statusPending")
        : isExpired
          ? t("statusExpired")
          : isPaused
            ? t("statusPaused")
            : t(`spendPolicy.${grant.spendPolicy}`);

  return (
    <div className="border-border bg-background rounded-lg border">
      <div className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-foreground text-sm font-medium">
              {grant.coworker.name}
            </span>
            <span className="text-muted-foreground text-xs">
              {grant.coworker.vendorName}
            </span>
            <span
              className={cn(
                "rounded-full px-2 py-0.5 text-2xs font-medium",
                isInactive
                  ? "bg-semantic-warning text-semantic-warning-foreground"
                  : "bg-muted text-muted-foreground",
              )}
            >
              {statusBadgeText}
            </span>
          </div>
          <p className="text-muted-foreground text-xs tabular-nums">
            {dailyCapLabel
              ? t("meterWithCap", {
                  spent: spent24hLabel,
                  cap: dailyCapLabel,
                  percent: dailyPct ?? 0,
                })
              : t("meterNoCap", { spent: spent24hLabel })}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canEdit && !isRevoked ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={pendingAction === "pause"}
              disabled={isActionBusy && pendingAction !== "pause"}
              onClick={handlePauseToggle}
            >
              {isPaused ? (
                <>
                  <Play className="size-3.5" aria-hidden />
                  {t("resume")}
                </>
              ) : (
                <>
                  <Pause className="size-3.5" aria-hidden />
                  {t("pause")}
                </>
              )}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={isExpanded}
            onClick={() => setIsExpanded((open) => !open)}
          >
            {isExpanded ? t("closeEditor") : t("edit")}
            {isExpanded ? (
              <ChevronUp className="size-3.5" aria-hidden />
            ) : (
              <ChevronDown className="size-3.5" aria-hidden />
            )}
          </Button>
        </div>
      </div>

      {isExpanded ? (
        <div className="border-border space-y-5 border-t px-4 py-4">
          <fieldset className="space-y-2" disabled={!canEdit || isActionBusy}>
            <legend className="text-foreground text-xs font-medium">
              {t("spendPolicyHeading")}
            </legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {SPEND_POLICIES.map((policy) => (
                <label
                  key={policy}
                  className={cn(
                    "border-border flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2 text-xs transition-colors",
                    spendPolicy === policy ? "bg-muted" : "bg-background",
                  )}
                >
                  <input
                    type="radio"
                    name={`spend-policy-${grant.coworkerId}`}
                    value={policy}
                    checked={spendPolicy === policy}
                    onChange={() => setSpendPolicy(policy)}
                    className="mt-0.5"
                  />
                  <span className="space-y-0.5">
                    <span className="text-foreground block font-medium">
                      {t(`spendPolicy.${policy}`)}
                    </span>
                    <span className="text-muted-foreground block">
                      {t(`spendPolicyHint.${policy}`)}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-foreground text-xs font-medium">
                {t("capsHeading")}
              </p>
              {canEdit ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isActionBusy}
                  onClick={applySuggestedCaps}
                  className="h-7 px-2 text-xs tabular-nums"
                >
                  {t("applySuggested", {
                    credits: formatter.number(grant.suggestedTaskMaxCredits, {
                      maximumFractionDigits: 2,
                    }),
                  })}
                </Button>
              ) : null}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground block">
                  {t("capPerCharge")}
                </span>
                <Input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  aria-invalid={!parsedMaxPerCharge.ok || undefined}
                  disabled={!canEdit || isActionBusy}
                  value={maxPerCharge}
                  onChange={(event) => {
                    setMaxPerCharge(event.target.value);
                    setCapError(false);
                  }}
                  placeholder={t("capNonePlaceholder")}
                  className="h-8 text-xs tabular-nums"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground block">
                  {t("capDaily")}
                </span>
                <Input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  aria-invalid={!parsedMaxDaily.ok || undefined}
                  disabled={!canEdit || isActionBusy}
                  value={maxDaily}
                  onChange={(event) => {
                    setMaxDaily(event.target.value);
                    setCapError(false);
                  }}
                  placeholder={t("capNonePlaceholder")}
                  className="h-8 text-xs tabular-nums"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground block">
                  {t("capMonthly")}
                </span>
                <Input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  aria-invalid={!parsedMaxMonthly.ok || undefined}
                  disabled={!canEdit || isActionBusy}
                  value={maxMonthly}
                  onChange={(event) => {
                    setMaxMonthly(event.target.value);
                    setCapError(false);
                  }}
                  placeholder={t("capNonePlaceholder")}
                  className="h-8 text-xs tabular-nums"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground block">
                  {t("capDefaultTask")}
                </span>
                <Input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  aria-invalid={!parsedDefaultTaskMax.ok || undefined}
                  disabled={!canEdit || isActionBusy}
                  value={defaultTaskMax}
                  onChange={(event) => {
                    setDefaultTaskMax(event.target.value);
                    setCapError(false);
                  }}
                  placeholder={t("capNonePlaceholder")}
                  className="h-8 text-xs tabular-nums"
                />
              </label>
            </div>
            {capError ? (
              <p className="text-semantic-destructive text-xs" role="alert">
                {t("invalidCapError")}
              </p>
            ) : null}
          </div>

          <fieldset className="space-y-2" disabled={!canEdit || isActionBusy}>
            <legend className="text-foreground text-xs font-medium">
              {t("scopesHeading")}
            </legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {ALL_SCOPES.map((scope) => {
                const disabledByTier =
                  isThirdParty &&
                  scope === CoworkerGrantScope.CREDITS_CHARGE_USAGE;
                const checked = !disabledByTier && scopes.includes(scope);
                return (
                  <label
                    key={scope}
                    className={cn(
                      "border-border flex items-start gap-2 rounded-md border px-3 py-2 text-xs",
                      disabledByTier
                        ? "bg-muted text-muted-foreground cursor-not-allowed"
                        : "cursor-pointer",
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabledByTier || !canEdit || isActionBusy}
                      onChange={() => toggleScope(scope)}
                      className="mt-0.5"
                    />
                    <span className="space-y-0.5">
                      <span className="text-foreground block font-medium">
                        {t(`scope.${SCOPE_MESSAGE_KEY[scope]}`)}
                      </span>
                      <span className="text-muted-foreground block">
                        {disabledByTier
                          ? t("usageBlockedForThirdParty")
                          : t(`scopeHint.${SCOPE_MESSAGE_KEY[scope]}`)}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          {canEdit ? (
            <div className="border-border flex flex-wrap items-center justify-between gap-2 border-t pt-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isActionBusy || isRevoked}
                onClick={openRevokeDialog}
                className="text-semantic-destructive"
              >
                <ShieldBan className="size-3.5" aria-hidden />
                {t("revoke")}
              </Button>

              <div className="flex flex-wrap items-center gap-2">
                {isDirty ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isActionBusy}
                    onClick={resetForm}
                  >
                    {t("discard")}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  loading={pendingAction === "save"}
                  disabled={
                    !isDirty || (isActionBusy && pendingAction !== "save")
                  }
                  onClick={handleSave}
                >
                  {t("saveChanges")}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <dialog
        ref={revokeDialogRef}
        aria-labelledby={revokeTitleId}
        onCancel={(event) => {
          if (pendingActionRef.current === "revoke") {
            event.preventDefault();
          }
        }}
        onClose={() => {
          if (revokeDialogRef.current) {
            revokeDialogRef.current.returnValue = "";
          }
        }}
        className="native-modal-dialog bg-background text-foreground border-border m-auto w-full max-w-md rounded-xl border p-5 shadow-lg"
      >
        <div className="space-y-4">
          <div className="space-y-1">
            <h3
              id={revokeTitleId}
              className="text-base font-semibold tracking-tight"
            >
              {t("revokeDialogTitle", { name: grant.coworker.name })}
            </h3>
            <p className="text-muted-foreground text-sm">
              {t("revokeDialogDescription")}
            </p>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              autoFocus
              disabled={pendingAction === "revoke"}
              onClick={closeRevokeDialog}
            >
              {t("cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              loading={pendingAction === "revoke"}
              disabled={isActionBusy && pendingAction !== "revoke"}
              onClick={handleRevokeConfirm}
            >
              {t("revokeConfirm")}
            </Button>
          </div>
        </div>
      </dialog>
    </div>
  );
}
