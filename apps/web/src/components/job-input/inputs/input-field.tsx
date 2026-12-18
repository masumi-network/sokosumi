import type { InputFieldSchemaType } from "@sokosumi/masumi/schemas";
import { InputType } from "@sokosumi/masumi/types";
import type { ComponentType } from "react";
import type { ControllerRenderProps, UseFormReturn } from "react-hook-form";

import type { JobInputsFormSchemaType } from "@/lib/job-input/form";

import { BooleanInput } from "./boolean-input";
import { CheckboxInput } from "./checkbox-input";
import { ColorInput } from "./color-input";
import { DateInput } from "./date-input";
import { DatetimeInput } from "./datetime-input";
import { FileInput } from "./file-input";
import { HiddenInput } from "./hidden-input";
import { MultiselectInput } from "./multiselect-input";
import { NoneInput } from "./none-input";
import { NumberInput } from "./number-input";
import { OptionInput } from "./option-input";
import { PasswordInput } from "./password-input";
import { RadioGroupInput } from "./radio-group-input";
import { RangeInput } from "./range-input";
import { SimpleInput } from "./simple-input";
import { TextareaInput } from "./textarea-input";
import type { JobInputComponentProps } from "./types";

type InputComponent = ComponentType<
  JobInputComponentProps<InputType, InputFieldSchemaType>
>;

const INPUT_COMPONENT_REGISTRY: Partial<Record<InputType, InputComponent>> = {
  [InputType.NONE]: NoneInput as InputComponent,
  [InputType.TEXT]: SimpleInput as InputComponent,
  [InputType.STRING]: SimpleInput as InputComponent,
  [InputType.TEL]: SimpleInput as InputComponent,
  [InputType.EMAIL]: SimpleInput as InputComponent,
  [InputType.URL]: SimpleInput as InputComponent,
  [InputType.SEARCH]: SimpleInput as InputComponent,
  [InputType.PASSWORD]: PasswordInput as InputComponent,
  [InputType.TEXTAREA]: TextareaInput as InputComponent,
  [InputType.COLOR]: ColorInput as InputComponent,
  [InputType.NUMBER]: NumberInput as InputComponent,
  [InputType.BOOLEAN]: BooleanInput as InputComponent,
  [InputType.CHECKBOX]: CheckboxInput as InputComponent,
  [InputType.OPTION]: OptionInput as InputComponent,
  [InputType.MULTISELECT]: MultiselectInput as InputComponent,
  [InputType.RADIO_GROUP]: RadioGroupInput as InputComponent,
  [InputType.FILE]: FileInput as InputComponent,
  [InputType.DATE]: DateInput as InputComponent,
  [InputType.DATETIME]: DatetimeInput as InputComponent,
  [InputType.TIME]: SimpleInput as InputComponent,
  [InputType.MONTH]: SimpleInput as InputComponent,
  [InputType.WEEK]: SimpleInput as InputComponent,
  [InputType.RANGE]: RangeInput as InputComponent,
  [InputType.HIDDEN]: HiddenInput as InputComponent,
};

interface InputFieldProps {
  id: string;
  jobInputSchema: InputFieldSchemaType;
  field: ControllerRenderProps<JobInputsFormSchemaType>;
  form: UseFormReturn<JobInputsFormSchemaType>;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}

export function InputField({
  id,
  field,
  jobInputSchema,
  form,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
}: InputFieldProps) {
  const { type } = jobInputSchema;

  const Component = INPUT_COMPONENT_REGISTRY[type];

  if (!Component) {
    return null;
  }

  return (
    <Component
      id={id}
      field={field}
      jobInputSchema={jobInputSchema}
      form={form}
      controlProps={{
        id,
        "aria-describedby": ariaDescribedBy,
        "aria-invalid": ariaInvalid,
      }}
    />
  );
}
