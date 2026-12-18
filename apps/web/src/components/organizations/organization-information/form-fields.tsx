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

type OrganizationFormNamespace =
  "Components.Organizations.InformationModal.Form";

interface FormFieldsProps<T extends FieldValues> {
  form: UseFormReturn<T>;
  formData: FormData<T, OrganizationFormNamespace>;
}

export function FormFields<T extends FieldValues>({
  form,
  formData,
}: FormFieldsProps<T>) {
  const t = useTranslations("Components.Organizations.InformationModal.Form");

  return (
    <div className="flex flex-col gap-4">
      {formData.map((formDataItem) => {
        const { type, labelKey, placeholderKey } = formDataItem;

        return (
          <FormField
            key={formDataItem.name.toString()}
            control={form.control}
            // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
            name={formDataItem.name as unknown as Path<T>}
            render={({ field }) => (
              <FormItem>
                {labelKey && <FormLabel>{t(labelKey)}</FormLabel>}
                <FormControl>
                  <Input
                    placeholder={placeholderKey && t(placeholderKey)}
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
