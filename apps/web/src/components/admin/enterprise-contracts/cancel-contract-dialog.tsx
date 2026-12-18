"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";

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
import { cancelEnterpriseContractAction } from "@/lib/actions/enterprise-contract/action";

interface CancelContractDialogProps {
  contractId: string;
}

export function CancelContractDialog({
  contractId,
}: CancelContractDialogProps) {
  const t = useTranslations("App.Admin.EnterpriseContracts.Cancel");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleCancel() {
    setIsSubmitting(true);
    try {
      const result = await cancelEnterpriseContractAction({ id: contractId });
      if (!result.ok) {
        toast.error(result.error.message ?? t("error"));
        return;
      }

      toast.success(t("success"));
      setOpen(false);
      router.refresh();
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="destructive">{t("trigger")}</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => setOpen(false)}
            disabled={isSubmitting}
          >
            {t("keepActive")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={handleCancel}
            loading={isSubmitting}
          >
            {t("trigger")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
