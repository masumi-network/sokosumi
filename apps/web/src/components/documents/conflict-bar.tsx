"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** Non-blocking: the document stays editable while this is shown. */
export function ConflictBar(props: {
  mine: () => string;
  loadTheirs(): Promise<string>;
  onReload(): void;
  onKeepMine(): void;
}) {
  const t = useTranslations("App.Documents");
  const [diff, setDiff] = useState<
    { added: boolean; removed: boolean; value: string }[] | null
  >(null);

  return (
    <div
      role="alert"
      className="mx-auto flex w-full max-w-[720px] flex-wrap items-center gap-2 rounded-lg bg-card-background px-4 py-2 text-sm"
    >
      <span className="mr-auto">{t("conflict")}</span>
      <Button size="sm" variant="ghost" onClick={props.onReload}>
        {t("reload")}
      </Button>
      <Button size="sm" variant="ghost" onClick={props.onKeepMine}>
        {t("keepMine")}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onClick={async () => {
          const [{ diffLines }, theirs] = await Promise.all([
            import("diff"),
            props.loadTheirs(),
          ]);
          setDiff(diffLines(theirs, props.mine()));
        }}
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
