import type {
  InputEmailSchemaType,
  InputMonthSchemaType,
  InputSearchSchemaType,
  InputStringSchemaType,
  InputTelSchemaType,
  InputTextSchemaType,
  InputTimeSchemaType,
  InputUrlSchemaType,
  InputWeekSchemaType,
} from "@sokosumi/masumi/schemas";
import { InputType } from "@sokosumi/masumi/types";

import { Input } from "@/components/ui/input";

import type { JobInputComponentProps } from "./types";

const HTML_INPUT_TYPES = {
  [InputType.TEXT]: "text",
  [InputType.STRING]: "text",
  [InputType.TEL]: "tel",
  [InputType.EMAIL]: "email",
  [InputType.URL]: "url",
  [InputType.SEARCH]: "search",
  [InputType.TIME]: "time",
  [InputType.MONTH]: "month",
  [InputType.WEEK]: "week",
} as const;

type SimpleInputSchemaType =
  | InputTextSchemaType
  | InputStringSchemaType
  | InputTelSchemaType
  | InputEmailSchemaType
  | InputUrlSchemaType
  | InputSearchSchemaType
  | InputTimeSchemaType
  | InputMonthSchemaType
  | InputWeekSchemaType;

export function SimpleInput({
  id,
  field,
  jobInputSchema,
  controlProps,
}: JobInputComponentProps<
  keyof typeof HTML_INPUT_TYPES,
  SimpleInputSchemaType
>) {
  // Only TEXT shows its schema default while the field holds no string.
  const fallback =
    jobInputSchema.type === InputType.TEXT
      ? (jobInputSchema.data?.default ?? "")
      : "";

  return (
    <Input
      id={id}
      type={HTML_INPUT_TYPES[jobInputSchema.type]}
      placeholder={jobInputSchema.data?.placeholder ?? undefined}
      {...field}
      {...controlProps}
      value={typeof field.value === "string" ? field.value : fallback}
    />
  );
}
