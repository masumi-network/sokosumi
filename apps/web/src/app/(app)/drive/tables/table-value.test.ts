import { describe, expect, it } from "vitest";
import {
  lastUpdatedFormat,
  localeNumberText,
  parseLocaleNumber,
  parseTableInput,
  tableError,
  tableHistoryText,
  tableUrlLabel,
} from "./table-value";

describe("tableUrlLabel", () => {
  it("shows host and path without scheme, www or trailing slash", () => {
    expect(tableUrlLabel("https://www.linkedin.com/in/ada/")).toBe(
      "linkedin.com/in/ada",
    );
    expect(tableUrlLabel("https://example.com/")).toBe("example.com");
    expect(tableUrlLabel("not a url")).toBe("not a url");
  });
});

describe("typed grid input", () => {
  it("keeps unknown separate from false and zero", () => {
    expect(parseTableInput({ type: "checkbox", options: [] }, "")).toBeNull();
    expect(parseTableInput({ type: "checkbox", options: [] }, "false")).toBe(
      false,
    );
    expect(parseTableInput({ type: "number", options: [] }, "0")).toBe(0);
  });
  it("validates dates before CSV creation", () => {
    expect(() =>
      parseTableInput({ type: "date", options: [] }, "2025-02-30"),
    ).toThrow();
    expect(parseTableInput({ type: "date", options: [] }, "2024-02-29")).toBe(
      "2024-02-29",
    );
  });
  it("rejects executable URLs and undeclared select values", () => {
    expect(() =>
      parseTableInput({ type: "url", options: [] }, "javascript:alert(1)"),
    ).toThrow();
    expect(() =>
      parseTableInput({ type: "multiple_select", options: ["A"] }, "A; B"),
    ).toThrow();
  });
});

it("localizes typed validation and Core error categories", () => {
  const translate = (key: string) => `localized:${key}`;
  expect(tableError(new Error("Use YYYY-MM-DD"), translate)).toBe(
    "localized:errors.date",
  );
  expect(
    tableError(
      { error: "Conflict", message: "English server detail" },
      translate,
    ),
  ).toBe("localized:errors.conflict");
  expect(
    tableError(
      { error: "UnprocessableEntity", message: "English server detail" },
      translate,
    ),
  ).toBe("localized:errors.invalid");
});

describe("history text", () => {
  it("names a row move instead of printing its raw position", () => {
    const labels = {
      archived: "Archived",
      active: "Active",
      row: "Row",
      unknown: "Unknown",
      yes: "Yes",
      no: "No",
      position: "New position",
    };
    expect(tableHistoryText({ value: { afterRowId: null } }, labels)).toBe(
      "New position",
    );
    // An inserted row carries its position too; it is still a row.
    expect(
      tableHistoryText({ value: { values: {}, position: 3 } }, labels),
    ).toBe("Row");
    expect(tableHistoryText({ value: { archived: true } }, labels)).toBe(
      "Archived",
    );
  });
});

it("names the year of a Last updated time only outside this year", () => {
  const now = new Date("2026-10-21T12:00:00Z");
  expect(lastUpdatedFormat(new Date("2026-01-02T12:00:00Z"), now)).toBe(
    "dateTime",
  );
  expect(lastUpdatedFormat(new Date("2025-06-02T12:00:00Z"), now)).toBe(
    "dateTimeWithYear",
  );
});

describe("locale numbers", () => {
  it("writes a number with the locale's decimal mark and no grouping", () => {
    expect(localeNumberText(1250.5, "de")).toBe("1250,5");
    expect(localeNumberText(1250.5, "en")).toBe("1250.5");
  });

  it("reads a number typed the locale's way", () => {
    expect(parseLocaleNumber("1.300,25", "de")).toBe("1300.25");
    expect(parseLocaleNumber("1,300.25", "en")).toBe("1300.25");
    expect(parseLocaleNumber("1 300,25", "fr")).toBe("1300.25");
    expect(parseLocaleNumber("12,5", "es")).toBe("12.5");
  });
});
