"use client";

import type { SokoBotStatus } from "@sokosumi/core-client";
import { MoreHorizontal } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Fragment, useId, useRef, useState, useTransition } from "react";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { performAdminSokoBotAction } from "@/lib/actions/admin-soko-bots/action";
import type { AdminSokoBotActionKind } from "@/lib/soko-bot/constants";
import { newOperationId } from "@/lib/soko-bot/operation-id";

interface AdminSokoBotActionsProps {
  sokoBotId: string;
  status: SokoBotStatus;
  /** Set only by an operator PAUSE; user archive also yields PAUSED status. */
  adminPausedAt?: Date | null;
  hasFailedTurn: boolean;
}

const DESTRUCTIVE: ReadonlySet<AdminSokoBotActionKind> = new Set([
  "RESET_SESSION",
  "RESET_MEMORY",
]);

/** Rare, and two of them wipe state: kept behind the menu, not on the page. */
const MENU_ACTIONS: readonly AdminSokoBotActionKind[] = [
  "RETRY_LAST_FAILED",
  "RESET_SESSION",
  "RESET_MEMORY",
];

/**
 * Operator controls: pause or resume up front, everything else in a menu.
 * Every action requires a reason and is recorded by Core as an immutable admin
 * audit entry.
 */
export function AdminSokoBotActions({
  sokoBotId,
  status,
  adminPausedAt = null,
  hasFailedTurn,
}: AdminSokoBotActionsProps) {
  const t = useTranslations("App.Admin.SokoBots.Actions");
  const router = useRouter();
  const reasonId = useId();
  const [selected, setSelected] = useState<AdminSokoBotActionKind | null>(null);
  const [operationId, setOperationId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [isPending, startTransition] = useTransition();
  const busyRef = useRef(false);

  const availability: Record<AdminSokoBotActionKind, boolean> = {
    PAUSE: status !== "PAUSED" && adminPausedAt === null,
    RESUME: adminPausedAt !== null,
    RESET_SESSION: true,
    RESET_MEMORY: true,
    RETRY_LAST_FAILED: hasFailedTurn,
  };

  const primary: AdminSokoBotActionKind = availability.RESUME
    ? "RESUME"
    : "PAUSE";

  function select(action: AdminSokoBotActionKind) {
    // New action → new operation. Retries of the same dialog keep the id.
    setSelected(action);
    setOperationId(newOperationId());
  }

  function close() {
    if (isPending || busyRef.current) return;
    setSelected(null);
    setOperationId(null);
    setReason("");
  }

  function confirm() {
    if (!selected || busyRef.current || isPending) return;
    const action = selected;
    busyRef.current = true;
    startTransition(async () => {
      try {
        const result = await performAdminSokoBotAction({
          input: {
            sokoBotId,
            action,
            reason: reason.trim(),
            operationId: operationId ?? newOperationId(),
          },
        });
        if (!result.ok) {
          // Keep operationId so a retry is idempotent on Core.
          toast.error(result.error.message ?? t("error"));
          return;
        }
        toast.success(t("done", { action: t(`labels.${action}`) }));
        setSelected(null);
        setOperationId(null);
        setReason("");
        router.refresh();
      } catch {
        toast.error(t("error"));
      } finally {
        busyRef.current = false;
      }
    });
  }

  return (
    <>
      <div className="flex gap-2" role="group" aria-label={t("group")}>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!availability[primary] || isPending}
          onClick={() => select(primary)}
        >
          {t(`labels.${primary}`)}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label={t("more")}
              className="size-10 md:size-8"
              disabled={isPending}
            >
              <MoreHorizontal aria-hidden className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {MENU_ACTIONS.map((action) => (
              <Fragment key={action}>
                {action === "RESET_SESSION" ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem
                  variant={DESTRUCTIVE.has(action) ? "destructive" : "default"}
                  disabled={!availability[action]}
                  onSelect={() => select(action)}
                >
                  {t(`labels.${action}`)}
                </DropdownMenuItem>
              </Fragment>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <Dialog
        open={selected !== null}
        onOpenChange={(open) => !open && close()}
      >
        <DialogContent showCloseButton={!isPending}>
          <DialogHeader>
            <DialogTitle>{selected ? t(`labels.${selected}`) : ""}</DialogTitle>
            <DialogDescription>
              {selected ? t(`descriptions.${selected}`) : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor={reasonId}>{t("reasonLabel")}</Label>
            <Textarea
              id={reasonId}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              disabled={isPending}
              rows={3}
              maxLength={500}
              placeholder={t("reasonPlaceholder")}
              required
            />
            <p className="text-muted-foreground text-xs">{t("reasonHint")}</p>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={close}
              disabled={isPending}
            >
              {t("cancel")}
            </Button>
            <Button
              type="button"
              variant={
                selected && DESTRUCTIVE.has(selected)
                  ? "destructive"
                  : "default"
              }
              onClick={confirm}
              loading={isPending}
              disabled={reason.trim().length < 3}
            >
              {t("confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
