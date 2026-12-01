"use client";

import { Building2 } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { COMPANY_KEY, useCompanyOrganization } from "@/app/company/use-company";
import { Button } from "@/components/ui/button";
import { companyService } from "@/lib/services/company.client";
import { useScopedQuery } from "@/queries/scoped-queries";
import { companyFooter } from "./company-footer";

interface CompanyFooterButtonProps {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}

/**
 * Fills the newsletter footer with the legal name, address and registration
 * saved in the organization's Company Profile. Only the owner and admins see
 * it, as only they read the profile. Without a saved profile that has an
 * address, it links to Company instead. Nothing in a personal workspace.
 */
export function CompanyFooterButton(props: CompanyFooterButtonProps) {
  const organizationId = useCompanyOrganization();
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
  // Under the Company key, so saving the profile in Company refreshes it.
  const { data } = useScopedQuery({
    scope: organizationId,
    queryKey: [...COMPANY_KEY, "profile"],
    queryFn: () => companyService.profile(),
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
      <p className="text-muted-foreground text-xs">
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
