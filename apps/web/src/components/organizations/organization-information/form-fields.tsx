"use client";

import { useTranslations } from "next-intl";
import type {
  ControllerRenderProps,
  FieldValues,
  Path,
  UseFormReturn,
} from "react-hook-form";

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
      {formData.map((formDataItem) => (
        <FormField
          key={formDataItem.name.toString()}
          control={form.control}
          // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
          name={formDataItem.name as unknown as Path<T>}
          render={({ field }) => (
            <FormItem>
              <FormControl>
                <FormInput field={field} formDataItem={formDataItem} t={t} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      ))}
    </div>
  );
}

interface FormInputProps<T extends FieldValues> {
  field: ControllerRenderProps<T, Path<T>>;
  formDataItem: FormData<T, OrganizationFormNamespace>[number];
  t: IntlTranslation<OrganizationFormNamespace>;
}

function FormInput<T extends FieldValues>({
  field,
  formDataItem,
  t,
}: FormInputProps<T>) {
  const { type, name, labelKey, placeholderKey } = formDataItem;

  return (
    <>
      {labelKey && (
        <FormLabel htmlFor={name.toString()}>{t(labelKey)}</FormLabel>
      )}
      <Input
        id={name.toString()}
        placeholder={placeholderKey && t(placeholderKey)}
        type={type ?? "text"}
        {...field}
        value={typeof field.value === "string" ? field.value : ""}
      />
    </>
  );
}
