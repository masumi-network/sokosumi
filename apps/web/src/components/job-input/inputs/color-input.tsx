import type { InputColorSchemaType } from "@sokosumi/masumi/schemas";
import { InputType } from "@sokosumi/masumi/types";

import { ColorPicker } from "@/components/ui/color-picker";

import type { JobInputComponentProps } from "./types";

export function ColorInput({
  id,
  field,
  jobInputSchema,
  controlProps,
}: JobInputComponentProps<typeof InputType.COLOR, InputColorSchemaType>) {
  const { data } = jobInputSchema;
  const defaultColor = data?.default ?? "#000000";

  return (
    <ColorPicker
      id={id}
      value={typeof field.value === "string" ? field.value : defaultColor}
      onChange={(c) => field.onChange(c)}
      disabled={field.disabled}
      aria-describedby={controlProps?.["aria-describedby"]}
      aria-invalid={
        controlProps?.["aria-invalid"] === true ||
        controlProps?.["aria-invalid"] === "true"
      }
      className="w-full"
    />
  );
}
