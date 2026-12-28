"use client";

import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type PendingConflictAction = "reload" | "keepMine" | "compare" | null;

/** Non-blocking: the document stays editable while this is shown. */
export function ConflictBar(props: {
  mine: () => string;
  loadTheirs(): Promise<string>;
  onReload(): void | Promise<void>;
  onKeepMine(): void | Promise<void>;
}) {
  const t = useTranslations("App.Documents");
  const [diff, setDiff] = useState<
    { added: boolean; removed: boolean; value: string }[] | null
  >(null);
  const [pendingAction, setPendingAction] =
    useState<PendingConflictAction>(null);
  const pendingRef = useRef<PendingConflictAction>(null);

  async function runAction(
    action: Exclude<PendingConflictAction, null>,
    fn: () => void | Promise<void>,
    errorKey: "reloadFailed" | "saveFailed",
  ) {
    if (pendingRef.current !== null) return;
    pendingRef.current = action;
    setPendingAction(action);
    try {
      await fn();
    } catch {
      toast.error(t(errorKey));
    } finally {
      pendingRef.current = null;
      setPendingAction(null);
    }
  }

  return (
    <div
      role="alert"
      className="mx-auto flex w-full max-w-[720px] flex-wrap items-center gap-2 rounded-lg bg-card-background px-4 py-2 text-sm"
    >
      <span className="mr-auto">{t("conflict")}</span>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        loading={pendingAction === "reload"}
        disabled={pendingAction !== null && pendingAction !== "reload"}
        onClick={() => void runAction("reload", props.onReload, "reloadFailed")}
      >
        {t("reload")}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        loading={pendingAction === "keepMine"}
        disabled={pendingAction !== null && pendingAction !== "keepMine"}
        onClick={() =>
          void runAction("keepMine", props.onKeepMine, "saveFailed")
        }
      >
        {t("keepMine")}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        loading={pendingAction === "compare"}
        disabled={pendingAction !== null && pendingAction !== "compare"}
        onClick={() =>
          void runAction(
            "compare",
            async () => {
              const [{ diffLines }, theirs] = await Promise.all([
                import("diff"),
                props.loadTheirs(),
              ]);
              setDiff(diffLines(theirs, props.mine()));
            },
            "reloadFailed",
          )
        }
      >
        {t("compare")}
      </Button>
      <Dialog open={diff !== null} onOpenChange={(o) => !o && setDiff(null)}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>{t("compare")}</DialogTitle>
          </DialogHeader>
          <pre className="max-h-[60dvh] overflow-auto whitespace-pre-wrap text-xs leading-5">
            {diff?.map((p, i) => (
              <span
                key={i}
                className={
                  p.added
                    ? "bg-accent"
                    : p.removed
                      ? "text-muted-foreground line-through"
                      : "text-muted-foreground"
                }
              >
                {p.value}
              </span>
            ))}
          </pre>
        </DialogContent>
      </Dialog>
    </div>
  );
}
