import { z } from "zod";

export const tableColumnTypeSchema = z.enum([
  "text",
  "long_text",
  "number",
  "date",
  "checkbox",
  "url",
  "email",
  "single_select",
  "multiple_select",
  "last_updated",
]);
export const tableValueSchema = z.union([
  z.string().max(20000),
  z.number().finite(),
  z.boolean(),
  z.array(z.string().max(200)).max(100),
  z.null(),
]);
export const tableValuesSchema = z.record(z.uuid(), tableValueSchema);
export const tableEvidenceSchema = z.record(
  z.uuid(),
  z
    .array(
      z.object({
        url: z
          .url()
          .max(2000)
          .refine(
            (value) => /^https?:\/\//.test(value),
            "Use an HTTP or HTTPS source URL",
          ),
        note: z.string().max(2000).optional(),
      }),
    )
    .max(20),
);
/** Bounds, in pixels, of a column's display width in the table view. */
export const TABLE_COLUMN_WIDTH = { min: 80, max: 800 } as const;
export const tableColumnInputSchema = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1).max(100),
  description: z.string().max(2000).default(""),
  type: tableColumnTypeSchema,
  options: z.array(z.string().trim().min(1).max(200)).max(100).default([]),
  /** Presentational and shared by everyone on the table; omitted keeps the stored value, null resets it. */
  width: z
    .int()
    .min(TABLE_COLUMN_WIDTH.min)
    .max(TABLE_COLUMN_WIDTH.max)
    .nullable()
    .optional(),
  /** Presentational: wrap long values instead of clipping them to one line. */
  wrap: z.boolean().nullable().optional(),
});
/**
 * A default that counts up: the first value, whose ending digits rise by one
 * for each new row while the text before them repeats ("INV-0001").
 */
export const tableCountDefaultSchema = z.object({
  countFrom: z
    .string()
    .max(200)
    .regex(/^(?:.*\D)?\d{1,9}$/),
});
export const tableColumnDefaultSchema = z.union([
  tableValueSchema,
  tableCountDefaultSchema,
]);
/**
 * A column as people write it: adds the value a new row starts with when it
 * leaves the column out. Omitted keeps the stored default, null clears it.
 * Soko Bot writes use `tableColumnInputSchema`, so they never change it.
 */
export const tableColumnWithDefaultInputSchema = tableColumnInputSchema.extend({
  defaultValue: tableColumnDefaultSchema.optional(),
});
export const tableFilterSchema = z.object({
  columnId: z.uuid(),
  operator: z.enum([
    "equals",
    "not_equals",
    "contains",
    "starts_with",
    "gt",
    "lt",
    "empty",
  ]),
  value: tableValueSchema.optional(),
});
export const tableViewDefinitionSchema = z.object({
  filters: z.array(tableFilterSchema).max(10).default([]),
  sort: z
    .object({ columnId: z.uuid(), direction: z.enum(["asc", "desc"]) })
    .nullable()
    .default(null),
  visibleColumnIds: z.array(z.uuid()).max(100).default([]),
});
export const tableInsertRowSchema = z.object({
  id: z.uuid().optional(),
  values: tableValuesSchema,
  evidence: tableEvidenceSchema.default({}),
});
export const createDataTableSchema = z.object({
  key: z.string().min(1).max(200),
  title: z.string().trim().min(1).max(160),
  description: z.string().max(4000).default(""),
  projectId: z.uuid().nullable().optional(),
  columns: z.array(tableColumnInputSchema).min(1).max(100),
  rows: z.array(tableInsertRowSchema).max(100).default([]),
});
export const tableQuerySchema = tableViewDefinitionSchema.extend({
  cursor: z.uuid().optional(),
  limit: z.int().min(1).max(100).default(50),
  archived: z.boolean().default(false),
  rowIds: z.array(z.uuid()).max(100).optional(),
});
export const tableBatchSchema = z
  .object({
    key: z.string().min(1).max(200),
    taskId: z.string().optional(),
    insert: z.array(tableInsertRowSchema).max(100).default([]),
    patch: z
      .array(
        z.object({
          id: z.uuid(),
          version: z.int().positive(),
          values: tableValuesSchema.default({}),
          evidence: tableEvidenceSchema.default({}),
          archived: z.boolean().optional(),
          /** Moves the row directly after this row; null moves it to the top. */
          afterRowId: z.uuid().nullable().optional(),
        }),
      )
      .max(100)
      .default([]),
  })
  .refine(
    (value) =>
      value.insert.length + value.patch.length > 0 &&
      value.insert.length + value.patch.length <= 100,
    "A batch must contain 1–100 rows",
  );
export const tableMutationSchema = z.object({
  key: z.string().min(1).max(200),
  version: z.int().positive(),
  title: z.string().trim().min(1).max(160).optional(),
  description: z.string().max(4000).optional(),
  archived: z.boolean().optional(),
  columns: z.array(tableColumnInputSchema).min(1).max(100).optional(),
});

export const createDataTableWithDefaultsSchema = createDataTableSchema.extend({
  columns: z.array(tableColumnWithDefaultInputSchema).min(1).max(100),
});
export const tableMutationWithDefaultsSchema = tableMutationSchema.extend({
  columns: z
    .array(tableColumnWithDefaultInputSchema)
    .min(1)
    .max(100)
    .optional(),
});
