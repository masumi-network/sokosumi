"use client";

import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { signOutWithPushRelease } from "@/lib/auth/sign-out.client";

/**
 * Who is signing out. The id rides in beside the email rather than coming
 * from `useSession()`: this modal mounts from the root layout on every route,
 * so subscribing here would fetch the session on `/signin` and `/signup` too.
 */
export interface LogoutModalUser {
  id: string;
  email: string;
}

interface LogoutModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: LogoutModalUser | null;
}

export default function LogoutModal({
  open,
  onOpenChange,
  user,
}: LogoutModalProps) {
  const t = useTranslations("Components.Modals.LogoutModal");
  const [loading, setLoading] = useState(false);
  const isSubmittingRef = useRef(false);

  const handleOpenChange = (nextOpen: boolean) => {
    if ((loading || isSubmittingRef.current) && !nextOpen) {
      return;
    }
    onOpenChange(nextOpen);
  };

  const handleLogout = async () => {
    if (loading || isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    setLoading(true);
    let errored = false;
    try {
      const result = await signOutWithPushRelease(user?.id, {
        fetchOptions: {
          onError: () => {
            errored = true;
            toast.error(t("error"));
          },
        },
      });
      if (!errored && !result?.error) {
        onOpenChange(false);
      } else if (!errored && result?.error) {
        toast.error(t("error"));
      }
    } catch {
      if (!errored) {
        toast.error(t("error"));
      }
    } finally {
      isSubmittingRef.current = false;
      setLoading(false);
    }
  };

  return (
    <Dialog open={loading || open} onOpenChange={handleOpenChange}>
      <DialogContent className="w-sm">
        <DialogHeader>
          <DialogTitle className="text-center text-lg font-medium">
            {t("title")}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground text-center text-base">
            {t("description", { email: user?.email ?? "" })}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="block space-y-1.5">
          <Button
            type="button"
            variant="primary"
            className="w-full"
            onClick={handleLogout}
            loading={loading}
          >
            {t("logout")}
          </Button>
          <DialogClose asChild>
            <Button
              type="button"
              variant="secondary"
              className="w-full"
              disabled={loading}
            >
              {t("cancel")}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
