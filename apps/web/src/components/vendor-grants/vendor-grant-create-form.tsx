"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ActionResultDto } from "@/lib/actions/action-result";
import type { ActionError } from "@/lib/actions/errors/action-error";

type VendorGrantFormNamespace =
  | "App.Account.VendorGrants"
  | "App.Organizations.OrganizationDetail.VendorGrants";

interface VendorGrantCreateFormProps {
  vendors: Array<{ id: string; name: string }>;
  disabledVendorIds?: string[];
  namespace: VendorGrantFormNamespace;
  onCreate: (params: {
    vendorId: string;
  }) => Promise<ActionResultDto<{ grantId: string }, ActionError>>;
}

export function VendorGrantCreateForm({
  vendors,
  disabledVendorIds = [],
  namespace,
  onCreate,
}: VendorGrantCreateFormProps) {
  const t = useTranslations(`${namespace}.GrantForm`);
  const router = useRouter();
  const disabledSet = new Set(disabledVendorIds);
  // Nothing is preselected: granting access to a vendor needs an explicit pick.
  const [vendorId, setVendorId] = useState("");
  const [loading, setLoading] = useState(false);
  const isSubmittingRef = useRef(false);

  const resolvedVendorId = disabledSet.has(vendorId) ? "" : vendorId;

  const hasSelectableVendor = vendors.some(
    (vendor) => !disabledSet.has(vendor.id),
  );

  if (vendors.length === 0 || !hasSelectableVendor) {
    return null;
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading || isSubmittingRef.current || !resolvedVendorId) {
      return;
    }

    isSubmittingRef.current = true;
    setLoading(true);
    try {
      const result = await onCreate({ vendorId: resolvedVendorId });

      if (!result.ok) {
        toast.error(result.error?.message ?? t("error"));
        return;
      }

      setVendorId("");
      toast.success(t("success"));
      router.refresh();
    } catch {
      toast.error(t("error"));
    } finally {
      isSubmittingRef.current = false;
      setLoading(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="flex flex-col gap-5 rounded-lg border p-6 sm:flex-row sm:items-end sm:justify-between"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-5">
        <label className="flex max-w-md flex-col gap-3 text-sm">
          <span className="text-muted-foreground font-medium">
            {t("vendorLabel")}
          </span>
          <Select
            value={resolvedVendorId}
            onValueChange={setVendorId}
            disabled={loading}
          >
            <SelectTrigger className="w-full min-w-0 px-3 [&_svg]:ml-1">
              <SelectValue placeholder={t("vendorPlaceholder")} />
            </SelectTrigger>
            <SelectContent>
              {vendors.map((vendor) => (
                <SelectItem
                  key={vendor.id}
                  value={vendor.id}
                  disabled={disabledSet.has(vendor.id)}
                >
                  {vendor.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
        <p className="text-muted-foreground text-sm">
          {t("workspaceAccessHint")}
        </p>
      </div>
      <Button
        type="submit"
        size="default"
        className="w-full shrink-0 sm:w-auto"
        disabled={!resolvedVendorId}
        loading={loading}
      >
        {t("submit")}
      </Button>
    </form>
  );
}
