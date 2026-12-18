"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { deleteAdminInvoiceAction } from "@/lib/actions/invoice-admin/action";
import type { InvoiceStatus } from "@/lib/services/invoice-admin.service";

interface InvoiceDeleteButtonProps {
  invoiceId: string;
  status: InvoiceStatus | null;
  variant?: "outline" | "destructive";
  size?: "default" | "sm";
  disabled?: boolean;
  onDeleted?: () => void;
  redirectToList?: boolean;
}

function isDeletableStatus(status: InvoiceStatus | null): boolean {
  return status === "draft" || status === "open";
}

export function InvoiceDeleteButton({
  invoiceId,
  status,
  variant = "outline",
  size = "sm",
  disabled = false,
  onDeleted,
  redirectToList = false,
}: InvoiceDeleteButtonProps) {
  const t = useTranslations("App.Admin.Invoices");
  const router = useRouter();
  const [isOpen, setIsOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const deletingRef = useRef(false);

  if (!isDeletableStatus(status)) {
    return null;
  }

  function handleOpenChange(nextOpen: boolean) {
    if (deletingRef.current || isDeleting) {
      return;
    }
    setIsOpen(nextOpen);
  }

  async function handleDelete() {
    if (deletingRef.current || isDeleting) {
      return;
    }
    deletingRef.current = true;
    setIsDeleting(true);
    try {
      const result = await deleteAdminInvoiceAction({ invoiceId });
      if (!result.ok) {
        toast.error(result.error.message ?? t("deleteError"));
        return;
      }
      toast.success(t("deleteSuccess"));
      setIsOpen(false);
      onDeleted?.();
      if (redirectToList) {
        router.push("/admin/invoices");
      }
    } catch {
      toast.error(t("deleteError"));
    } finally {
      deletingRef.current = false;
      setIsDeleting(false);
    }
  }

  return (
    <AlertDialog open={isOpen} onOpenChange={handleOpenChange}>
      <AlertDialogTrigger asChild disabled={disabled || isDeleting}>
        <Button
          variant={variant}
          size={size}
          disabled={disabled}
          loading={isDeleting}
        >
          {t("delete")}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("deleteConfirmTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("deleteConfirmDescription")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isDeleting}>
            {t("cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={(event) => {
              event.preventDefault();
              void handleDelete();
            }}
            loading={isDeleting}
            className="bg-semantic-destructive-solid text-semantic-destructive-foreground hover:bg-destructive-hover"
          >
            {t("delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
