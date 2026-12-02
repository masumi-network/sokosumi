import type { ClientBase } from "pg";
import { SERVICEPLAN_VENDOR_ID } from "../../src/constants/vendor.js";
import { createSqlTables } from "../../src/sql-tables.js";

const vendors = [
  {
    id: SERVICEPLAN_VENDOR_ID,
    name: "Serviceplan",
    slug: "serviceplan",
    light: "/images/logos/serviceplan-logo.png",
    dark: "/images/logos/serviceplan-logo-white.png",
  },
  {
    id: "01960001-0001-7001-8001-000000000002",
    name: "utxo AG",
    slug: "utxo-ag",
    light: null,
    dark: null,
  },
  {
    id: "01960001-0001-7001-8001-000000000003",
    name: "Masumi",
    slug: "masumi",
    light: "/images/logos/masumi-logo-black.svg",
    dark: "/images/logos/masumi-logo-white.svg",
  },
];
const table = createSqlTables({
  shared: "shared",
  mainnet: "mainnet",
  preprod: "preprod",
  preprodOn: false,
}).sharedTable("vendor").text;

/** The supervisor owns this transaction, its verified destination, and commit/rollback. */
export async function seedSharedVendors(tx: Pick<ClientBase, "query">) {
  async function missingVendors() {
    const { rows } = await tx.query<{ id: string; slug: string }>(
      `SELECT id, slug FROM ${table} WHERE id = ANY($1::uuid[]) OR slug = ANY($2::text[]) ORDER BY id FOR SHARE`,
      [vendors.map((v) => v.id), vendors.map((v) => v.slug)],
    );
    for (const vendor of vendors) {
      if (rows.some((row) => row.slug === vendor.slug && row.id !== vendor.id))
        throw Error(vendor.slug);
    }
    return vendors.filter((v) => !rows.some((row) => row.id === v.id));
  }
  const missing = await missingVendors();
  if (!missing.length) return;
  await tx.query(
    `INSERT INTO ${table} (id, name, slug, "logoLight", "logoDark", "updatedAt")
     SELECT id, name, slug, light, dark, CURRENT_TIMESTAMP
     FROM jsonb_to_recordset($1::jsonb) AS v(id uuid, name text, slug text, light text, dark text)
     ORDER BY id ON CONFLICT DO NOTHING`,
    [JSON.stringify(missing)],
  );
  // Under READ COMMITTED this read sees the identity that won a concurrent unique check.
  const [unresolved] = await missingVendors();
  if (unresolved) throw Error(unresolved.slug);
}

type SeedAdmission =
  | {
      kind: "fresh";
      sharedTransaction: (write: typeof seedSharedVendors) => Promise<void>;
      seedPrices?: () => Promise<void>;
    }
  | { kind: "rebuild"; seedPrices?: () => Promise<void> };

/**
 * Only the verified supervisor supplies these operations. Omit the price capability
 * while Preprod is off or its initialization has no admission. The rebuild receipt
 * admits only prices. A moved or unverified destination supplies no admission.
 */
export async function seedBaselineReferences(admission: SeedAdmission | null) {
  const shared = admission?.kind === "fresh" ? "complete" : "skipped";
  if (admission?.kind === "fresh")
    await admission.sharedTransaction(seedSharedVendors);
  if (
    (admission?.kind !== "fresh" && admission?.kind !== "rebuild") ||
    !admission.seedPrices
  ) {
    return { shared, preprod: "deferred" } as const;
  }
  try {
    await admission.seedPrices();
  } catch (cause) {
    throw Object.assign(new Error("Preprod prices incomplete", { cause }), {
      shared,
      preprod: "incomplete" as const,
    });
  }
  return { shared, preprod: "complete" } as const;
}
