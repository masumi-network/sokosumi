import type { PendingInvitation } from "@sokosumi/core-client";
import { MemberRole } from "@sokosumi/core-client";
import { Ellipsis, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { authClient } from "@/lib/auth/auth.client";
import type { OrganizationMembershipSelf } from "@/lib/types/core-dto";
import { cn } from "@/lib/utils";

import {
  InvitationAction,
  useInvitationActionsModalContext,
} from "./invitation-actions-modal-context";

interface InvitationActionsDropdownProps {
  me: OrganizationMembershipSelf;
  invitation: PendingInvitation;
  className?: string;
}

export default function InvitationActionsDropdown({
  me,
  invitation,
  className,
}: InvitationActionsDropdownProps) {
  const t = useTranslations("Components.MembersTable.InvitationActions");
  const { email, organizationId } = invitation;

  const { openActionModal } = useInvitationActionsModalContext();

  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const resendInFlightRef = useRef(false);

  const handleResend = async () => {
    if (resendInFlightRef.current) {
      return;
    }
    resendInFlightRef.current = true;
    setLoading(true);
    try {
      const result = await authClient.organization.inviteMember({
        email,
        organizationId,
        role: invitation.role ?? MemberRole.MEMBER,
        resend: true,
      });

      if (result.error) {
        console.error("Failed to resend invitation", result.error);
        toast.error(t("resendError"));
        return;
      }

      toast.success(t("resendSuccess"));
      router.refresh();
    } catch (error) {
      console.error("Failed to resend invitation", error);
      toast.error(t("resendError"));
    } finally {
      resendInFlightRef.current = false;
      setLoading(false);
      setOpen(false);
    }
  };

  const handleCancel = () => {
    openActionModal(invitation, InvitationAction.CANCEL);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (loading || resendInFlightRef.current) {
      return;
    }
    setOpen(nextOpen);
  };

  const isOwnerOrAdmin =
    me.role === MemberRole.OWNER || me.role === MemberRole.ADMIN;

  return (
    <DropdownMenu open={open} onOpenChange={handleOpenChange}>
      <DropdownMenuTrigger asChild disabled={!isOwnerOrAdmin || loading}>
        <Button
          variant="outline"
          size="icon"
          className={cn("p-2!", className)}
          aria-label={t("open")}
        >
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault();
            void handleResend();
          }}
          disabled={loading}
        >
          {loading && (
            <Loader2 className="mr-2 size-4 animate-spin motion-reduce:animate-pulse" />
          )}
          {t("resend")}
        </DropdownMenuItem>
        <DropdownMenuItem
          variant="destructive"
          onClick={handleCancel}
          disabled={loading}
        >
          {t("cancel")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
