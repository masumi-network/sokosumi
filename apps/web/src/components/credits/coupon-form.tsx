"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import type { Organization } from "@sokosumi/core-client";
import { Building2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import * as z from "zod";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { useTrackView } from "@/hooks/effects/use-track-view";
import { claimFreeCreditsWithCoupon } from "@/lib/actions/credits/action";
import { toActionRejectionError } from "@/lib/actions/errors/action-error";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import { CreditsErrorCode } from "@/lib/actions/errors/error-codes/credits";
import { fireGTMEvent } from "@/lib/gtm-events";

const couponFormSchema = (t: IntlTranslation<"App.Credits">) =>
  z.object({
    coupon: z
      .string()
      .trim()
      .min(1, {
        message: t("Errors.couponRequired"),
      }),
  });

type CouponFormData = z.infer<ReturnType<typeof couponFormSchema>>;

interface CouponFormProps {
  organization: Organization | null;
  returnPath?: string;
}

export default function CouponForm({
  organization,
  returnPath,
}: CouponFormProps) {
  const t = useTranslations("App.Credits");
  const router = useRouter();

  const form = useForm<CouponFormData>({
    resolver: zodResolver(couponFormSchema(t)),
    defaultValues: {
      coupon: "",
    },
  });

  useTrackView("view_credits");

  const { isSubmitting } = form.formState;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("couponPageTitle")}</CardTitle>
        <CardDescription>
          {organization ? (
            <div className="flex items-center gap-2">
              <Building2 className="size-4" />
              {t("purchaseForOrganization", {
                organization: organization.name,
              })}
            </div>
          ) : (
            t("couponPageDescription")
          )}
        </CardDescription>
      </CardHeader>
      <Form {...form}>
        <form
          onSubmit={form.handleSubmit(async (data) => {
            const result = await claimFreeCreditsWithCoupon({
              organizationId: organization?.id ?? null,
              couponId: data.coupon,
              returnPath,
            })
              // A dropped connection rejects the action instead of returning an
              // error; show the general error rather than nothing.
              .catch((error: unknown) => ({
                error: toActionRejectionError(error),
                ok: false as const,
              }));

            if (result.ok) {
              fireGTMEvent.beginCheckout();
              window.location.assign(result.value.url);
              return;
            }

            switch (result.error.code) {
              case CommonErrorCode.UNAUTHENTICATED:
                toast.error(t("Errors.unauthenticated"), {
                  action: {
                    label: t("Errors.unauthenticatedAction"),
                    onClick: () => {
                      router.push(`/signin`);
                    },
                  },
                });
                break;
              case CreditsErrorCode.INVALID_COUPON:
                // On the field, so the reason stays beside the code it is about.
                form.setError(
                  "coupon",
                  { message: t("Errors.invalidCoupon") },
                  { shouldFocus: true },
                );
                break;
              case CommonErrorCode.UNAUTHORIZED:
                if (organization) {
                  toast.error(t("Errors.unauthorizedOrganization"));
                } else {
                  toast.error(t("Errors.unauthorizedPersonal"));
                }
                break;
              default:
                toast.error(t("Error.title"));
            }
          })}
        >
          <CardContent className="space-y-4">
            <FormField
              control={form.control}
              name="coupon"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("couponLabel")}</FormLabel>
                  <FormControl>
                    <Input
                      type="text"
                      placeholder={t("couponPlaceholder")}
                      autoComplete="off"
                      // Read-only, not disabled: a rejected code moves focus
                      // back here while the submit is still settling.
                      readOnly={isSubmitting}
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </CardContent>
          <CardFooter className="flex items-end justify-between gap-4 pt-6">
            <Button type="submit" loading={isSubmitting}>
              {organization ? t("couponButtonOrganization") : t("couponButton")}
            </Button>
            <p className="text-muted-foreground text-right text-xs">
              {t("couponExpiryPolicyNotice")}
            </p>
          </CardFooter>
        </form>
      </Form>
    </Card>
  );
}
