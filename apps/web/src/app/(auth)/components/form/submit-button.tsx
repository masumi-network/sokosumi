"use client";

import type { ComponentProps, ReactNode } from "react";

import { Button } from "@/components/ui/button";

type ButtonProps = ComponentProps<typeof Button>;

interface SubmitButtonProps extends Omit<ButtonProps, "form"> {
  isSubmitting: boolean;
  label: string;
  /** PROTOTYPE (last-used marker): replaces the label's rendering. */
  labelContent?: ReactNode;
}

export function SubmitButton({
  isSubmitting,
  label,
  labelContent,
  ...props
}: SubmitButtonProps) {
  return (
    <Button {...props} type="submit" variant="primary" loading={isSubmitting}>
      {labelContent ?? label}
    </Button>
  );
}
