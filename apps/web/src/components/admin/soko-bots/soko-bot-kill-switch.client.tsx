"use client";

import type { SokoBotAvailability } from "@sokosumi/core-client";
import { Power, PowerOff } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { setSokoBotAvailabilityAction } from "@/lib/actions/admin-soko-bots/action";

/**
 * Switches the whole feature off: no turns start and no model calls are made,
 * whatever would have started them. A database flag, so it takes effect at
 * once rather than waiting for a redeploy.
 *
 * Quiet while on (one line, the switch behind a confirmation) and loud while
 * off, because only the off state needs an operator's attention.
 */
export function SokoBotKillSwitch({
  initial,
  disabled = false,
}: {
  initial: SokoBotAvailability;
  disabled?: boolean;
}) {
  const t = useTranslations("App.Admin.SokoBots.KillSwitch");
  const router = useRouter();
  const reasonId = useId();
  const [availability, setAvailability] = useState(initial);
  const [prevInitial, setPrevInitial] = useState(initial);
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");
  const [pending, startTransition] = useTransition();
  const busyRef = useRef(false);

  if (
    prevInitial.disabled !== initial.disabled ||
    prevInitial.disabledReason !== initial.disabledReason ||
    prevInitial.standupPaused !== initial.standupPaused
  ) {
    setPrevInitial(initial);
    setAvailability(initial);
  }

  function toggle(nextDisabled: boolean) {
    if (disabled || busyRef.current || pending) return;
    busyRef.current = true;
    startTransition(async () => {
      try {
        const result = await setSokoBotAvailabilityAction({
          input: {
            disabled: nextDisabled,
            ...(reason.trim() ? { reason: reason.trim() } : {}),
          },
        });
        if (!result.ok) {
          toast.error(result.error.message ?? t("error"));
          return;
        }
        setAvailability(result.value);
        setConfirming(false);
        setReason("");
        toast.success(nextDisabled ? t("disabled") : t("enabled"));
        // The page places the two states differently; let it re-render.
        router.refresh();
      } catch {
        toast.error(t("error"));
      } finally {
        busyRef.current = false;
      }
    });
  }

  if (availability.disabled) {
    return (
      <div className="border-border bg-muted flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
        <div className="space-y-1">
          <p className="text-sm font-medium">{t("offTitle")}</p>
          <p className="text-muted-foreground text-xs">
            {t("stateDisabled", {
              reason: availability.disabledReason ?? t("noReason"),
            })}
          </p>
        </div>
        <Button
          size="sm"
          disabled={disabled}
          loading={pending}
          onClick={() => toggle(false)}
        >
          <Power aria-hidden className="size-4" />
          {t("enable")}
        </Button>
      </div>
    );
  }

  return (
    <>
      <div className="text-muted-foreground flex items-center gap-2 text-xs">
        <span
          aria-hidden
          className="bg-semantic-success size-1.5 rounded-full"
        />
        <span>{t("stateEnabled")}</span>
        <Button
          variant="link"
          size="sm"
          disabled={disabled}
          className="text-muted-foreground hover:text-foreground h-auto p-0 text-xs"
          onClick={() => setConfirming(true)}
        >
          {t("disableEllipsis")}
        </Button>
      </div>

      <Dialog
        open={confirming}
        onOpenChange={(open) =>
          !pending && !busyRef.current && setConfirming(open)
        }
      >
        <DialogContent showCloseButton={!pending}>
          <DialogHeader>
            <DialogTitle>{t("confirmTitle")}</DialogTitle>
            <DialogDescription>{t("confirmDescription")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor={reasonId}>{t("reasonLabel")}</Label>
            <Input
              id={reasonId}
              value={reason}
              disabled={pending}
              onChange={(event) => setReason(event.target.value)}
              placeholder={t("reasonPlaceholder")}
            />
          </div>
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() => setConfirming(false)}
            >
              {t("cancel")}
            </Button>
            <Button
              variant="destructive"
              loading={pending}
              onClick={() => toggle(true)}
            >
              <PowerOff aria-hidden className="size-4" />
              {t("disable")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
