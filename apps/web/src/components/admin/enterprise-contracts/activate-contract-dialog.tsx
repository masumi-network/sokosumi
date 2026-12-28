"use client";

import type { EnterpriseContractActivationBlocker } from "@sokosumi/core-client";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { ActivationBlockerAlert } from "@/components/admin/enterprise-contracts/activation-blocker-alert";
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
import { activateEnterpriseContractAction } from "@/lib/actions/enterprise-contract/action";

interface ActivateContractDialogProps {
  contractId: string;
}

export function ActivateContractDialog({
  contractId,
}: ActivateContractDialogProps) {
  const t = useTranslations("App.Admin.EnterpriseContracts.Activate");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [paymentReference, setPaymentReference] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [blocker, setBlocker] =
    useState<EnterpriseContractActivationBlocker | null>(null);
  const [blockerMessage, setBlockerMessage] = useState<string | null>(null);

  function resetState() {
    setPaymentReference("");
    setBlocker(null);
    setBlockerMessage(null);
  }

  function handleOpenChange(nextOpen: boolean) {
    if (submittingRef.current || isSubmitting) return;
    setOpen(nextOpen);
    if (!nextOpen) {
      resetState();
    }
  }

  async function handleActivate() {
    if (submittingRef.current || isSubmitting) return;
    submittingRef.current = true;
    setIsSubmitting(true);
    setBlocker(null);
    setBlockerMessage(null);

    try {
      const result = await activateEnterpriseContractAction({
        id: contractId,
        paymentReference: paymentReference.trim() || undefined,
      });

      if (!result.ok) {
        if (
          "blocker" in result.error &&
          result.error.kind === "enterprise_activation_blocked"
        ) {
          setBlocker(result.error.blocker);
          setBlockerMessage(result.error.message);
          return;
        }

        toast.error(result.error.message ?? t("error"));
        return;
      }

      toast.success(t("success"));
      setOpen(false);
      resetState();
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
        <Button>{t("title")}</Button>
      </DialogTrigger>
      <DialogContent showCloseButton={!isSubmitting}>
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="activate-paymentReference">
              {t("paymentReferenceLabel")}
            </Label>
            <Input
              id="activate-paymentReference"
              value={paymentReference}
              onChange={(event) => setPaymentReference(event.target.value)}
              placeholder={t("paymentReferencePlaceholder")}
              disabled={isSubmitting}
            />
          </div>

          {blocker && blockerMessage ? (
            <ActivationBlockerAlert
              message={blockerMessage}
              blocker={blocker}
            />
          ) : null}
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
          <Button type="button" onClick={handleActivate} loading={isSubmitting}>
            {t("submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
