"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { notifyAdminCusoOwnerAction } from "@/lib/actions/admin-soko-bots/action";
import { newOperationId } from "@/lib/soko-bot/operation-id";

const MAX_LINES = 5;
const MAX_LINE_LENGTH = 240;

/**
 * Shows every member of a Cuso's business a small dialog in CMO, once each.
 * Same audited path as the other operator actions, so the note and who sent
 * it stay in the audit log.
 */
export function AdminSokoBotNotice({ sokoBotId }: { sokoBotId: string }) {
  const t = useTranslations("App.Admin.SokoBots.Notice");
  const router = useRouter();
  const titleId = useId();
  const linesId = useId();
  const reasonId = useId();
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [reason, setReason] = useState("");
  const [operationId, setOperationId] = useState(() => newOperationId());
  const [isPending, startTransition] = useTransition();
  const busyRef = useRef(false);

  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const tooLong =
    lines.length > MAX_LINES ||
    lines.some((line) => line.length > MAX_LINE_LENGTH);

  function send() {
    if (busyRef.current || isPending) return;
    busyRef.current = true;
    startTransition(async () => {
      try {
        const result = await notifyAdminCusoOwnerAction({
          input: {
            sokoBotId,
            notice: { title: title.trim(), lines },
            reason: reason.trim(),
            operationId,
          },
        });
        if (!result.ok) {
          toast.error(result.error.message ?? t("error"));
          return;
        }
        toast.success(t("done"));
        setTitle("");
        setText("");
        setReason("");
        setOperationId(newOperationId());
        router.refresh();
      } catch {
        toast.error(t("error"));
      } finally {
        busyRef.current = false;
      }
    });
  }

  return (
    <section id="notice" className="space-y-3 rounded-lg border p-4">
      <div>
        <h2 className="font-medium text-sm">{t("title")}</h2>
        <p className="text-muted-foreground text-xs">{t("description")}</p>
      </div>

      <div className="space-y-2">
        <Label htmlFor={titleId}>{t("titleLabel")}</Label>
        <Input
          id={titleId}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          disabled={isPending}
          maxLength={80}
          required
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor={linesId}>{t("linesLabel")}</Label>
        <Textarea
          id={linesId}
          value={text}
          onChange={(event) => setText(event.target.value)}
          disabled={isPending}
          rows={4}
          aria-invalid={tooLong}
          aria-describedby={`${linesId}-hint`}
          required
        />
        <p
          id={`${linesId}-hint`}
          className={
            tooLong
              ? "text-semantic-destructive text-xs"
              : "text-muted-foreground text-xs"
          }
        >
          {t("linesHint", { lines: MAX_LINES, characters: MAX_LINE_LENGTH })}
        </p>
      </div>

      <div className="space-y-2">
        <Label htmlFor={reasonId}>{t("reasonLabel")}</Label>
        <Textarea
          id={reasonId}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          disabled={isPending}
          rows={2}
          maxLength={500}
          placeholder={t("reasonPlaceholder")}
          required
        />
      </div>

      <Button
        type="button"
        size="sm"
        onClick={send}
        loading={isPending}
        disabled={
          !title.trim() ||
          lines.length === 0 ||
          tooLong ||
          reason.trim().length < 3
        }
      >
        {t("confirm")}
      </Button>
    </section>
  );
}
