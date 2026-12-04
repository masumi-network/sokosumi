import { LIMITS } from "@/config/constants";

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

type PageRead<Result> = (
  take: number,
  cursor: string | undefined,
) => PromiseLike<Result>;

type CursorPageRead<Row, Data, Total> = {
  mapPage: (rows: Row[]) => PromiseLike<Data> | Data;
  encodeNextCursor?: (row: Row) => string;
} & (
  | { read: PageRead<Row[]>; count: () => PromiseLike<Total> }
  | { readWithTotal: PageRead<readonly [Row[], Total]> }
);

/**
 * Select ordered rows without display relations or counts. Only the retained
 * rows reach the projection, and the independent total can finish alongside it.
 */
export async function readCursorPage<
  Row extends { id: string },
  Data,
  Total extends number | null,
>(
  query: { cursor?: string; limit?: number },
  options: CursorPageRead<Row, Data, Total>,
) {
  const { cursor, take } = parseCursorPagination(query);
  async function project(selected: Row[]) {
    const rows = selected.slice(0, take);
    return {
      rows,
      hasMore: selected.length > take,
      data: await options.mapPage(rows),
    };
  }
  const [{ rows, hasMore, data }, total] =
    "readWithTotal" in options
      ? await options
          .readWithTotal(take + 1, cursor)
          .then(
            async ([selected, count]) =>
              [await project(selected), count] as const,
          )
      : await Promise.all([
          Promise.resolve(options.read(take + 1, cursor)).then(project),
          options.count(),
        ]);
  return {
    data,
    pagination: createPaginationMeta(
      rows,
      total,
      take,
      hasMore,
      cursor,
      options.encodeNextCursor,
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
