import { InputType } from "@sokosumi/masumi/types";
import { render } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, it } from "vitest";

import { SimpleInput } from "./simple-input";

function renderInput(type: string, value?: string) {
  const props = {
    id: "field",
    field: { name: "field", value, onChange() {}, onBlur() {}, ref() {} },
    jobInputSchema: { id: "field", type, data: { default: "preset" } },
  } as unknown as ComponentProps<typeof SimpleInput>;
  return render(<SimpleInput {...props} />).container.querySelector("input");
}

describe("SimpleInput", () => {
  it("shows the schema default for TEXT only", () => {
    expect(renderInput(InputType.TEXT)).toHaveValue("preset");
    expect(renderInput(InputType.TEXT, "typed")).toHaveValue("typed");
    expect(renderInput(InputType.STRING)).toHaveValue("");
  });

  it.each([
    [InputType.STRING, "text"],
    [InputType.TEL, "tel"],
    [InputType.EMAIL, "email"],
    [InputType.URL, "url"],
    [InputType.SEARCH, "search"],
    [InputType.TIME, "time"],
    [InputType.MONTH, "month"],
    [InputType.WEEK, "week"],
  ])("renders %s as a %s input", (type, htmlType) => {
    expect(renderInput(type)).toHaveAttribute("type", htmlType);
  });
});
