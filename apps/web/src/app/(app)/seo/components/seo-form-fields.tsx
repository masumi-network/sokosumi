"use client";

import type { ReactNode } from "react";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

/** The id of a SeoField's help text, for the input's aria-describedby. */
export function seoFieldHelpId(id: string) {
  return `${id}-help`;
}

export function SeoField({
  label,
  id,
  children,
  help,
}: {
  label: string;
  id: string;
  children: ReactNode;
  help?: string;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {help ? (
        <p id={seoFieldHelpId(id)} className="text-muted-foreground text-sm">
          {help}
        </p>
      ) : null}
    </div>
  );
}

export function SeoSelect({
  id,
  name,
  value,
  defaultValue,
  onValueChange,
  options,
  placeholder,
  required,
  disabled,
  lang,
  triggerClassName,
  describedBy,
}: {
  id: string;
  name?: string;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  options: { value: string; label: string }[];
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  lang?: string;
  triggerClassName?: string;
  /** The id of the text that explains the value. */
  describedBy?: string;
}) {
  return (
    <Select
      name={name}
      value={value}
      defaultValue={defaultValue}
      onValueChange={onValueChange}
      required={required}
      disabled={disabled}
    >
      <SelectTrigger
        id={id}
        lang={lang}
        aria-describedby={describedBy}
        className={cn("w-full", triggerClassName)}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent lang={lang}>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            <bdi>{option.label}</bdi>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
