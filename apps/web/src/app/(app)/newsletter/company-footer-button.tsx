"use client";

import { Building2 } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/auth/auth.client";
import { companyService } from "@/lib/services/company.client";
import { companyFooter } from "./company-footer";

/**
 * Fills the newsletter footer with the legal name, address and registration
 * from the organization's Company Profile. Hidden in a personal workspace,
 * which has no Company.
 */
export function CompanyFooterButton({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  const t = useTranslations("App.Projects.Newsletter.Design.company");
  const { data: session } = useSession();
  const [loading, setLoading] = useState(false);
  const [missing, setMissing] = useState(false);

  if (!session?.session.activeOrganizationId) return null;

  async function fill() {
    setLoading(true);
    setMissing(false);
    try {
      const { profile } = await companyService.profile();
      const text =
        profile &&
        companyFooter(profile.legal, {
          registration: (value) => t("registration", { value }),
          vat: (value) => t("vat", { value }),
        });
      if (!text) {
        setMissing(true);
        return;
      }
      const previous = value;
      onChange(text);
      toast.success(t("filled"), {
        action: previous.trim()
          ? { label: t("undo"), onClick: () => onChange(previous) }
          : undefined,
      });
    } catch {
      toast.error(t("error"));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled || loading}
        onClick={fill}
      >
        <Building2 aria-hidden="true" />
        {t("use")}
      </Button>
      {missing ? (
        <p role="status" className="text-muted-foreground text-sm">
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
      ) : null}
    </div>
  );
}
