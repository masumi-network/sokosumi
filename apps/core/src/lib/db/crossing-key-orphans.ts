import { PrismaRaw } from "@sokosumi/database/client";
import { netTable, sharedTable } from "@sokosumi/database/sql-tables";

import { type Network, networksThatAreOn } from "@/lib/network";

import {
  NETWORK_TO_SHARED_KEYS,
  SHARED_TO_NETWORK_KEYS,
} from "./crossing-keys";
import type { DbClient } from "./prisma";

interface OrphanCount {
  network: Network;
  key: string;
  count: bigint;
}

const quoted = (column: string) =>
  PrismaRaw.raw(`"${column.replaceAll('"', '""')}"`);

/** A row whose key columns are all set and match no parent row. */
function countOrphans(
  label: PrismaRaw.Sql,
  childTable: PrismaRaw.Sql,
  [childColumn, ...matched]: readonly [string, ...string[]],
  parentTable: PrismaRaw.Sql,
  networkFilter = PrismaRaw.empty,
): PrismaRaw.Sql {
  const columns = [childColumn, ...matched].map(quoted);
  const parentColumns = [PrismaRaw.raw("id"), ...matched.map(quoted)];
  return PrismaRaw.sql`
    SELECT ${label}, count(*) AS count
    FROM ${childTable} c
    WHERE ${PrismaRaw.join(
      columns.map((column) => PrismaRaw.sql`c.${column} IS NOT NULL`),
      " AND ",
    )} ${networkFilter}
      AND NOT EXISTS (SELECT 1 FROM ${parentTable} p WHERE ${PrismaRaw.join(
        parentColumns.map(
          (parent, index) => PrismaRaw.sql`p.${parent} = c.${columns[index]}`,
        ),
        " AND ",
      )})
  `;
}

export function countCrossingKeyOrphans(db: DbClient): Promise<OrphanCount[]> {
  const queries = networksThatAreOn().flatMap((network) => [
    ...NETWORK_TO_SHARED_KEYS.map(([child, columns, parent]) =>
      countOrphans(
        PrismaRaw.sql`${network}::text AS network, ${`${child}.${columns[0]}`}::text AS key`,
        netTable(network, child),
        columns,
        sharedTable(parent),
      ),
    ),
    ...SHARED_TO_NETWORK_KEYS.filter(
      ([child, columns]) =>
        !(child === "taskEvent" && columns[0] === "transactionId") &&
        !(child === "soko_bot_delegation" && columns[0] === "jobId"),
    ).map(([child, columns, parent, , , , , routing]) => {
      const label = PrismaRaw.sql`${network}::text AS network, ${`${child}.${columns[0]}`}::text AS key`;
      // These shared rows belong to Mainnet, so Preprod has none to check.
      if (routing === "mainnet" && network === "preprod") {
        return PrismaRaw.sql`SELECT ${label}, 0::bigint AS count`;
      }
      const filter =
        routing === "tagged"
          ? PrismaRaw.sql`AND COALESCE(c.network, 'mainnet') = ${network}`
          : PrismaRaw.empty;
      return countOrphans(
        label,
        sharedTable(child),
        columns,
        netTable(network, parent),
        filter,
      );
    }),
  ]);
  return db.$queryRaw<OrphanCount[]>(
    PrismaRaw.sql`${PrismaRaw.join(queries, " UNION ALL ")} ORDER BY network, key`,
  );
}
