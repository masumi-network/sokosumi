"use client";

import type { ComponentProps } from "react";

import { LastUsedName } from "@/auth/components/last-used-badge";
import { Button } from "@/components/ui/button";

type ButtonProps = ComponentProps<typeof Button>;

interface SubmitButtonProps extends Omit<ButtonProps, "form"> {
  isSubmitting: boolean;
  label: string;
  /** Read after the label by screen readers, e.g. the last-used marker. */
  hint?: string | undefined;
}

export function SubmitButton({
  isSubmitting,
  label,
  hint,
  ...props
}: SubmitButtonProps) {
  return (
    <Button {...props} type="submit" variant="primary" loading={isSubmitting}>
      {label}
      {hint ? <LastUsedName label={hint} /> : null}
    </Button>
  );
}
