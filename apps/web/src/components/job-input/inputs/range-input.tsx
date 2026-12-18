import type { InputRangeSchemaType } from "@sokosumi/masumi/schemas";
import { InputType } from "@sokosumi/masumi/types";
import { useMemo, useState } from "react";

import { transformJobInputSchemaValidations } from "@/components/job-input/util";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";

import type { JobInputComponentProps } from "./types";

export function RangeInput({
  id,
  field,
  jobInputSchema,
  form,
  controlProps,
}: JobInputComponentProps<typeof InputType.RANGE, InputRangeSchemaType>) {
  const { defaultValue, min, max, step } = useMemo(() => {
    const { data } = jobInputSchema;
    const transformedValidations =
      transformJobInputSchemaValidations(jobInputSchema);
    return {
      defaultValue: data?.default,
      min: Number(transformedValidations.min ?? 0),
      max: Number(transformedValidations.max ?? 100),
      step: Number(transformedValidations.step ?? data?.step ?? 1),
    };
  }, [jobInputSchema]);

  const numberValue =
    typeof field.value === "number" ? field.value : Number(defaultValue ?? min);
  const sliderValue = [numberValue];

  const [draftValue, setDraftValue] = useState<string | null>(null);
  const [prevNumberValue, setPrevNumberValue] = useState(numberValue);

  if (prevNumberValue !== numberValue) {
    setPrevNumberValue(numberValue);
    if (
      draftValue !== null &&
      (draftValue.trim() === "" || Number(draftValue) !== numberValue)
    ) {
      setDraftValue(null);
    }
  }

  const isDisabled = form.formState.isSubmitting || Boolean(field.disabled);
  const ariaDescribedBy = controlProps?.["aria-describedby"];
  const ariaInvalid = controlProps?.["aria-invalid"];

  return (
    <div className="flex w-full flex-col gap-2">
      <Slider
        min={min}
        max={max}
        step={step}
        value={sliderValue}
        className="pt-2 pb-4"
        onValueChange={(vals) => {
          setDraftValue(null);
          field.onChange(vals[0]);
        }}
        disabled={isDisabled}
        aria-label={jobInputSchema.name}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
      />
      <Input
        id={id}
        type="number"
        value={draftValue ?? String(numberValue)}
        min={min}
        max={max}
        step={step}
        disabled={isDisabled}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        onChange={(e) => {
          const raw = e.target.value;
          setDraftValue(raw);
          if (raw.trim() === "") return;
          const next = Number(raw);
          if (Number.isNaN(next)) return;
          if (next >= min && next <= max) {
            field.onChange(next);
          }
        }}
        onBlur={() => {
          field.onBlur();
          if (draftValue === null) return;
          const trimmed = draftValue.trim();
          if (trimmed !== "") {
            const parsed = Number(trimmed);
            if (!Number.isNaN(parsed)) {
              const clamped = Math.max(min, Math.min(max, parsed));
              field.onChange(clamped);
            }
          }
          setDraftValue(null);
        }}
      />
    </div>
  );
}
