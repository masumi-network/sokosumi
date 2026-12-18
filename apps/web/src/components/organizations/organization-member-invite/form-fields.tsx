"use client";

import { useTranslations } from "next-intl";
import type { FieldValues, Path, UseFormReturn } from "react-hook-form";

import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import type { FormData } from "@/lib/form";

type OrganizationInviteFormNamespace =
  "Components.Organizations.InviteMemberModal.Form";

interface FormFieldsProps<T extends FieldValues> {
  form: UseFormReturn<T>;
  formData: FormData<T, OrganizationInviteFormNamespace>;
}

export function FormFields<T extends FieldValues>({
  form,
  formData,
}: FormFieldsProps<T>) {
  const t = useTranslations("Components.Organizations.InviteMemberModal.Form");

  return (
    <div className="flex flex-col gap-4">
      {formData.map((formDataItem) => {
        const { type, labelKey, placeholderKey } = formDataItem;
        const placeholder = placeholderKey ? t(placeholderKey) : undefined;

        return (
          <FormField
            key={formDataItem.name.toString()}
            control={form.control}
            // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
            name={formDataItem.name as unknown as Path<T>}
            render={({ field }) => (
              <FormItem>
                {labelKey ? (
                  <FormLabel>{t(labelKey)}</FormLabel>
                ) : placeholder ? (
                  <FormLabel className="sr-only">{placeholder}</FormLabel>
                ) : null}
                <FormControl>
                  <Input
                    placeholder={placeholder}
                    type={type ?? "text"}
                    {...field}
                    value={typeof field.value === "string" ? field.value : ""}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        );
      })}
    </div>
  );
}
