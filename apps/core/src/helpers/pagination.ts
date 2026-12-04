import { LIMITS } from "@/config/constants";
import type { NetworkScope } from "@/lib/db/network-scope";

export interface CursorPaginationParams {
  cursor: string | undefined;
  take: number;
  skip: number | undefined;
}

export function parseCursorPagination(query: {
  cursor?: string;
  limit?: number;
}): CursorPaginationParams {
  const cursor = query.cursor;
  const take = query.limit ?? LIMITS.DEFAULT_PAGINATION_LIMIT;

  const skip = cursor ? 1 : undefined;

  return {
    cursor,
    take,
    skip,
  };
}

export function createPaginationMeta<
  T extends { id: string },
  Total extends number | null,
>(
  data: T[],
  count: Total,
  take: number,
  hasMore: boolean,
  cursor: string | undefined,
  encodeNextCursor?: (item: T) => string,
) {
  const last = data.at(-1);
  const nextCursor =
    hasMore && last
      ? encodeNextCursor
        ? encodeNextCursor(last)
        : last.id
      : null;

  return {
    cursor: cursor ?? null,
    limit: take,
    total: count,
    nextCursor,
  };
}

interface CursorPageRead<Row, Data, Total> {
  read: (take: number, cursor: string | undefined) => PromiseLike<Row[]>;
  count: () => PromiseLike<Total> | Total;
  mapPage: (rows: Row[], scope: NetworkScope) => PromiseLike<Data> | Data;
  encodeNextCursor?: (row: Row) => string;
}

/**
 * Select ordered rows without display relations or counts. Only the retained
 * rows reach the projection, and the independent total can finish alongside it.
 */
export async function readCursorPage<
  Row extends { id: string },
  Data,
  Total extends number | null,
>(
  scope: NetworkScope,
  query: { cursor?: string; limit?: number },
  { read, count, mapPage, encodeNextCursor }: CursorPageRead<Row, Data, Total>,
) {
  const { cursor, take } = parseCursorPagination(query);
  const selection = read(take + 1, cursor);
  const [{ rows, hasMore, data }, total] = await Promise.all([
    Promise.resolve(selection).then(async (selected) => {
      const rows = selected.slice(0, take);
      return {
        rows,
        hasMore: selected.length > take,
        data: await mapPage(rows, scope),
      };
    }),
    count(),
  ]);
  return {
    data,
    pagination: createPaginationMeta(
      rows,
      total,
      take,
      hasMore,
      cursor,
      encodeNextCursor,
    ),
  };
}

export async function hydrateCursorPage<Row extends { id: string }>(
  ids: string[],
  load: (ids: string[]) => PromiseLike<Row[]>,
): Promise<Row[]> {
  if (!ids.length) return [];
  const rows = await load(ids);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
}
