"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type FormEvent, useRef, useState } from "react";
import { toast } from "sonner";

import { MIN_CREDITS_PER_MONTH } from "@/components/admin/enterprise-contracts/contract-form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { updateEnterpriseContractAction } from "@/lib/actions/enterprise-contract/action";

interface ChangeCreditsPerMonthDialogProps {
  contractId: string;
  creditsPerMonth: number;
}

export function ChangeCreditsPerMonthDialog({
  contractId,
  creditsPerMonth,
}: ChangeCreditsPerMonthDialogProps) {
  const t = useTranslations("App.Admin.EnterpriseContracts.ChangeCredits");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(() => String(creditsPerMonth));
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingRef = useRef(false);

  function handleOpenChange(nextOpen: boolean) {
    if (submittingRef.current || isSubmitting) return;
    if (nextOpen) setValue(String(creditsPerMonth));
    setOpen(nextOpen);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current || isSubmitting) return;

    const trimmed = value.trim();
    const parsed = Number(trimmed);
    if (
      !trimmed ||
      !Number.isInteger(parsed) ||
      parsed < MIN_CREDITS_PER_MONTH
    ) {
      toast.error(t("min", { min: MIN_CREDITS_PER_MONTH }));
      return;
    }

    submittingRef.current = true;
    setIsSubmitting(true);
    try {
      const result = await updateEnterpriseContractAction({
        id: contractId,
        body: { creditsPerMonth: parsed },
      });
      if (!result.ok) {
        toast.error(result.error.message ?? t("error"));
        return;
      }

      toast.success(t("success"));
      setOpen(false);
      router.refresh();
    } catch {
      toast.error(t("error"));
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline">{t("title")}</Button>
      </DialogTrigger>
      <DialogContent showCloseButton={!isSubmitting}>
        <form onSubmit={handleSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="changeCreditsPerMonth">{t("label")}</Label>
            <Input
              id="changeCreditsPerMonth"
              type="number"
              min={MIN_CREDITS_PER_MONTH}
              step={1}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              required
              disabled={isSubmitting}
            />
            <p className="text-muted-foreground text-xs">
              {t("min", { min: MIN_CREDITS_PER_MONTH })}
            </p>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
              disabled={isSubmitting}
            >
              {t("cancel")}
            </Button>
            <Button type="submit" loading={isSubmitting}>
              {t("submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
