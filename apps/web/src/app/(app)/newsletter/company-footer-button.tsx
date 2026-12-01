"use client";

import { useQuery } from "@tanstack/react-query";
import { Building2 } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/auth/auth.client";
import { companyService } from "@/lib/services/company.client";
import { companyFooter } from "./company-footer";

/**
 * Fills the newsletter footer with the legal name, address and registration
 * saved in the organization's Company Profile. Only the owner and admins see
 * it, as only they read the profile. Without a saved profile that has an
 * address, it links to Company instead. Nothing in a personal workspace.
 */
interface CompanyFooterButtonProps {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}

export function CompanyFooterButton(props: CompanyFooterButtonProps) {
  const { data: session } = useSession();
  const organizationId = session?.session.activeOrganizationId;
  return organizationId ? (
    <CompanyFooterFill organizationId={organizationId} {...props} />
  ) : null;
}

function CompanyFooterFill({
  organizationId,
  value,
  onChange,
  disabled,
}: CompanyFooterButtonProps & { organizationId: string }) {
  const t = useTranslations("App.Projects.Newsletter.Design.company");
  const { data } = useQuery({
    queryKey: ["company-profile", organizationId],
    queryFn: () => companyService.profile(),
    retry: false,
  });

  if (!data?.manage) return null;

  const text =
    data.source === "profile" && data.profile
      ? companyFooter(data.profile.legal, {
          registration: (value) => t("registration", { value }),
          vat: (value) => t("vat", { value }),
        })
      : null;

  if (!text) {
    return (
      <p className="text-muted-foreground text-sm">
        {t.rich("missing", {
          link: (chunks) => (
            <Link
              href="/company/profile"
              className="text-foreground underline underline-offset-4"
            >
              {chunks}
            </Link>
          ),
        })}
      </p>
    );
  }

  function fill(footer: string) {
    const previous = value;
    onChange(footer);
    toast.success(t("filled"), {
      action: previous.trim()
        ? { label: t("undo"), onClick: () => onChange(previous) }
        : undefined,
    });
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="w-fit"
      disabled={disabled}
      onClick={() => fill(text)}
    >
      <Building2 aria-hidden="true" />
      {t("use")}
    </Button>
  );
}
