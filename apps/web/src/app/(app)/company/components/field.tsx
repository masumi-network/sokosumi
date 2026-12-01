"use client";
import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/** A labelled input, the one shape every Company form is made of. */
export function Field({
  label,
  value,
  onChange,
  type = "text",
  multiline = false,
  required = false,
  hint,
  className,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "email" | "date" | "url" | "number" | "tel";
  multiline?: boolean;
  required?: boolean;
  hint?: string;
  className?: string;
}) {
  const id = useId();
  const Control = multiline ? Textarea : Input;
  return (
    <div className={className ?? "grid gap-1.5"}>
      <Label htmlFor={id}>{label}</Label>
      <Control
        id={id}
        type={multiline ? undefined : type}
        rows={multiline ? 3 : undefined}
        required={required}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {hint ? <p className="text-muted-foreground text-xs">{hint}</p> : null}
    </div>
  );
}
