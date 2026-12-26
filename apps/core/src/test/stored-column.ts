import prisma from "@/lib/db/prisma";

/**
 * What PostgreSQL itself holds in one column, read past Prisma's decoding,
 * which returns `null` for both SQL NULL and JSON null. `table` is
 * schema-qualified. Every value comes back as PostgreSQL's text form.
 */
export async function storedColumn(
  table: string,
  column: string,
  key: string,
  keyColumn = "id",
): Promise<string> {
  const rows = await prisma.$queryRawUnsafe<{ value: string | null }[]>(
    `SELECT "${column}"::text AS value FROM ${table} WHERE "${keyColumn}"::text = $1`,
    key,
  );
  if (rows.length !== 1) throw new Error(`${rows.length} rows in ${table}`);
  // A JSON null reads as the text "null"; SQL NULL has no text.
  return rows[0]?.value ?? "SQL NULL";
}
