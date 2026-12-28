import {
  type MarketingStrategyPlan,
  SOKO_BOT_TOOL_INPUT_SCHEMAS,
} from "@sokosumi/soko-bot";
import { markCalendarCursor } from "@/lib/soko-bot/persisted-value";
import { SokoBotRuntimeValidationError } from "../soko-bot-runtime.service";
import {
  bytes,
  CMO_CALENDAR_RESPONSE_CAP_BYTES,
  calendarIdsDigest,
  compareCodeUnits,
  compressIndexRanges,
  contentDigest,
  expandIndexRanges,
  formatCalendarCursor,
  packWholeIdsWithinBytes,
  parseCalendarCursor,
  sliceJsonChunkWithinBytes,
} from "./cmo-calendar-pagination";

/** Per-field UTF-8 byte cap for echoed `ids` / `remainingIds` lists. */
const CALENDAR_ID_LIST_MAX_BYTES = 3_600;
/** Match `cmoReadCalendarInputSchema.ids` max item count. */
const CALENDAR_MAX_IDS = 40;

/** Minimum UTF-8 chunk budget guaranteed on chunked responses so every chunk advances. */
const CALENDAR_MIN_CHUNK_BYTES = 1_024;
/** Keep `pieces` below `sanitizePersistedValue`'s 100-item collection limit. */
const CALENDAR_MAX_PIECES_PER_PAGE = 95;
/** Days a calendar read may span. */
const MAX_CALENDAR_DAYS = 31;
const DAY_MS = 86_400_000;

function normalizeCalendarFields(
  fields: readonly string[] | undefined,
): string[] | undefined {
  if (!fields || fields.length === 0) return undefined;
  return [...new Set(fields)];
}

function projectCalendarEntry(
  entry: MarketingStrategyPlan["calendar"][number],
  fields: readonly string[] | undefined,
): Record<string, unknown> {
  if (!fields || fields.length === 0) {
    // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
    return entry as unknown as Record<string, unknown>;
  }
  // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
  const source = entry as unknown as Record<string, unknown>;
  const picked: Record<string, unknown> = { id: entry.id };
  for (const field of fields) {
    if (field in source && source[field] !== undefined) {
      picked[field] = source[field];
    }
  }
  return picked;
}

function isoDay(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
}

function same(left: string | undefined, right: string): boolean {
  return (left ?? "").trim().toLowerCase() === right.trim().toLowerCase();
}

export type CmoReadPlan = {
  versionId: string | null;
  plan: MarketingStrategyPlan | null;
  approved: boolean;
  approvedAtMs: number | null;
};

export async function readCmoCalendar(
  input: unknown,
  now: Date,
  loadPlan: (versionId?: string) => Promise<CmoReadPlan>,
): Promise<unknown> {
  const query = SOKO_BOT_TOOL_INPUT_SCHEMAS.read_calendar.parse(input);
  if (query.cursor && query.ids) {
    throw new SokoBotRuntimeValidationError(
      "cursor cannot be combined with ids; pass { cursor } alone for cursor reads, or omit cursor and pass ids/remainingIds/offset.",
    );
  }
  const parsedCursor = query.cursor ? parseCalendarCursor(query.cursor) : null;
  const parsedChunkCursor =
    parsedCursor && "kind" in parsedCursor && parsedCursor.kind === "chunk"
      ? parsedCursor
      : null;
  const parsedIdsCursor =
    parsedCursor && "kind" in parsedCursor && parsedCursor.kind === "ids"
      ? parsedCursor
      : null;
  const parsedRangeCursor =
    parsedCursor && !("kind" in parsedCursor) ? parsedCursor : null;
  const requestedFields = normalizeCalendarFields(query.fields);
  if (parsedCursor) {
    const cursorFrom = "from" in parsedCursor ? parsedCursor.from : undefined;
    const cursorTo = "to" in parsedCursor ? parsedCursor.to : undefined;
    if (
      query.versionId &&
      parsedCursor.versionId.toLowerCase() !== query.versionId.toLowerCase()
    ) {
      throw new SokoBotRuntimeValidationError(
        "cursor belongs to a different strategy version than versionId.",
      );
    }
    if (query.from !== undefined && query.from !== cursorFrom) {
      throw new SokoBotRuntimeValidationError(
        "cursor does not match the requested from date; omit from or pass the same range.",
      );
    }
    if (query.to !== undefined && query.to !== cursorTo) {
      throw new SokoBotRuntimeValidationError(
        "cursor does not match the requested to date; omit to or pass the same range.",
      );
    }
    if (
      query.network !== undefined &&
      (!parsedCursor.network || !same(parsedCursor.network, query.network))
    ) {
      throw new SokoBotRuntimeValidationError(
        "cursor does not match the requested network filter.",
      );
    }
    if (
      query.pillar !== undefined &&
      (!parsedCursor.pillar || !same(parsedCursor.pillar, query.pillar))
    ) {
      throw new SokoBotRuntimeValidationError(
        "cursor does not match the requested pillar filter.",
      );
    }
    if (
      query.status !== undefined &&
      (!parsedCursor.status || !same(parsedCursor.status, query.status))
    ) {
      throw new SokoBotRuntimeValidationError(
        "cursor does not match the requested status filter.",
      );
    }
    if (
      requestedFields !== undefined &&
      JSON.stringify(requestedFields) !==
        JSON.stringify(parsedCursor.fields ?? [])
    ) {
      throw new SokoBotRuntimeValidationError(
        "cursor does not match the requested fields projection.",
      );
    }
    if (query.offset !== undefined && !parsedChunkCursor) {
      throw new SokoBotRuntimeValidationError(
        "offset cannot be combined with a page cursor; pass { cursor } alone to continue.",
      );
    }
    if (
      parsedChunkCursor &&
      query.offset !== undefined &&
      query.offset !== parsedChunkCursor.offset
    ) {
      throw new SokoBotRuntimeValidationError(
        "cursor does not match the requested offset.",
      );
    }
  }
  const effectiveVersionId = query.versionId ?? parsedCursor?.versionId;
  const requestedIds = query.ids ? [...new Set(query.ids)] : null;
  const hasRangeScope =
    !requestedIds &&
    !parsedIdsCursor &&
    (!parsedChunkCursor ||
      (parsedChunkCursor.from !== undefined &&
        parsedChunkCursor.to !== undefined));
  const from = parsedRangeCursor
    ? parsedRangeCursor.from
    : parsedChunkCursor?.from !== undefined
      ? parsedChunkCursor.from
      : hasRangeScope
        ? (query.from ?? isoDay(now))
        : undefined;
  const to = parsedRangeCursor
    ? parsedRangeCursor.to
    : parsedChunkCursor?.to !== undefined
      ? parsedChunkCursor.to
      : hasRangeScope && from !== undefined
        ? (query.to ?? isoDay(new Date(Date.parse(from) + 6 * DAY_MS)))
        : undefined;
  const effectiveNetwork = parsedCursor?.network ?? query.network;
  const effectivePillar = parsedCursor?.pillar ?? query.pillar;
  const effectiveStatus = parsedCursor?.status ?? query.status;
  const effectiveFields = parsedCursor?.fields ?? requestedFields;
  const effectiveOffset = parsedChunkCursor?.offset ?? query.offset;
  if (
    hasRangeScope &&
    from !== undefined &&
    to !== undefined &&
    (to < from || daysBetween(from, to) > MAX_CALENDAR_DAYS)
  )
    throw new SokoBotRuntimeValidationError(
      `Read at most ${MAX_CALENDAR_DAYS} days at once, with to on or after from.`,
    );
  const {
    versionId: resolvedVersionId,
    plan,
    approved,
    approvedAtMs,
  } = await loadPlan(effectiveVersionId);
  if (!plan) return { pieces: [], note: "There is no strategy yet." };
  // Tag every entry with its 0-based occurrence among equal IDs (in
  // plan.calendar order, which matches sorted-by-id tie-break order), then
  // assign immutable sortedIndex positions in sortedByIdCalendar. Because
  // (versionId, approvedAtMs, idsDigest) pins sortedByIdCalendar's index
  // mapping while staying invariant to live SocialPost reschedules and
  // unrelated moves, exact-ID selections compress to compact [start, count]
  // index ranges that fit comfortably in every cursor.
  const seenById = new Map<string, number>();
  const indexedCalendar = plan.calendar.map((entry, planIndex) => {
    const occurrence = seenById.get(entry.id) ?? 0;
    seenById.set(entry.id, occurrence + 1);
    return { entry, planIndex, occurrence };
  });
  const sortedByIdCalendar = [...indexedCalendar]
    .sort(
      (left, right) =>
        compareCodeUnits(left.entry.id, right.entry.id) ||
        left.planIndex - right.planIndex,
    )
    .map((item, sortedIndex) => ({ ...item, sortedIndex }));
  const idsDigest = calendarIdsDigest(
    sortedByIdCalendar.map(({ entry }) => entry),
  );
  if (
    parsedCursor &&
    (parsedCursor.approvedAtMs !== approvedAtMs ||
      parsedCursor.idsDigest !== idsDigest)
  ) {
    throw new SokoBotRuntimeValidationError(
      "The strategy calendar changed; call read_calendar again without cursor to restart.",
    );
  }
  type CalendarItem = (typeof sortedByIdCalendar)[number];
  const matchesFilters = ({ entry }: CalendarItem) =>
    (!effectiveNetwork || same(entry.channel, effectiveNetwork)) &&
    (!effectivePillar || same(entry.pillar, effectivePillar)) &&
    (!effectiveStatus || same(entry.status, effectiveStatus));

  const lookupKeyBySortedIndex = new Map<number, string>();
  const lookupKeyOf = (item: CalendarItem) =>
    lookupKeyBySortedIndex.get(item.sortedIndex) ??
    item.entry.socialPostId ??
    item.entry.id;

  let selectedUnfilteredIndices: number[] | null = null;
  let chunkRemainingUnfilteredIndices: number[] | null = null;
  let matching: CalendarItem[];
  let pageMatching: CalendarItem[];
  if (parsedChunkCursor) {
    const targetItem = sortedByIdCalendar.find(
      ({ entry, occurrence }) =>
        entry.id === parsedChunkCursor.targetId &&
        occurrence === parsedChunkCursor.targetOccurrence,
    );
    if (
      !targetItem ||
      !matchesFilters(targetItem) ||
      (from !== undefined &&
        to !== undefined &&
        (targetItem.entry.date < from || targetItem.entry.date > to))
    ) {
      throw new SokoBotRuntimeValidationError(
        "The strategy calendar changed; call read_calendar again without cursor to restart.",
      );
    }
    const projectedTarget = projectCalendarEntry(
      targetItem.entry,
      effectiveFields,
    );
    if (
      contentDigest(JSON.stringify(projectedTarget)) !==
      parsedChunkCursor.targetDigest
    ) {
      throw new SokoBotRuntimeValidationError(
        "The strategy calendar changed; call read_calendar again without cursor to restart.",
      );
    }
    if (from !== undefined && to !== undefined) {
      matching = sortedByIdCalendar.filter(
        (item) =>
          item.entry.date >= from &&
          item.entry.date <= to &&
          matchesFilters(item),
      );
      const afterTarget = matching.filter(({ entry, occurrence }) => {
        const cmp = compareCodeUnits(entry.id, targetItem.entry.id);
        return cmp > 0 || (cmp === 0 && occurrence > targetItem.occurrence);
      });
      pageMatching = [targetItem, ...afterTarget];
    } else if (parsedChunkCursor.ranges) {
      const expanded = expandIndexRanges(
        parsedChunkCursor.ranges,
        sortedByIdCalendar.length,
      );
      if (expanded.includes(targetItem.sortedIndex)) {
        throw new SokoBotRuntimeValidationError(
          "Invalid read_calendar cursor: pass the nextCursor returned by a previous cursor read.",
        );
      }
      chunkRemainingUnfilteredIndices = expanded;
      const afterTarget = expanded
        .map((idx) => sortedByIdCalendar[idx]!)
        .filter(matchesFilters);
      pageMatching = [targetItem, ...afterTarget];
      matching = pageMatching;
    } else {
      chunkRemainingUnfilteredIndices = [];
      matching = [targetItem];
      pageMatching = [targetItem];
    }
  } else if (requestedIds) {
    const selectedIndices: number[] = [];
    for (const requestedKey of requestedIds) {
      for (const item of sortedByIdCalendar) {
        if (lookupKeyBySortedIndex.has(item.sortedIndex)) continue;
        if (
          item.entry.id === requestedKey ||
          item.entry.socialPostId === requestedKey
        ) {
          lookupKeyBySortedIndex.set(item.sortedIndex, requestedKey);
          selectedIndices.push(item.sortedIndex);
        }
      }
    }
    selectedUnfilteredIndices = selectedIndices;
    matching = selectedIndices
      .map((idx) => sortedByIdCalendar[idx]!)
      .filter(matchesFilters);
    pageMatching = matching;
  } else if (parsedIdsCursor) {
    const selectedIndices = expandIndexRanges(
      parsedIdsCursor.ranges,
      sortedByIdCalendar.length,
    );
    selectedUnfilteredIndices = selectedIndices;
    matching = selectedIndices
      .map((idx) => sortedByIdCalendar[idx]!)
      .filter(matchesFilters);
    pageMatching = matching;
  } else {
    matching = sortedByIdCalendar.filter(
      (item) =>
        from !== undefined &&
        to !== undefined &&
        item.entry.date >= from &&
        item.entry.date <= to &&
        matchesFilters(item),
    );
    pageMatching = parsedRangeCursor
      ? matching.filter(({ entry, occurrence }) => {
          const cmp = compareCodeUnits(entry.id, parsedRangeCursor.afterId);
          return (
            cmp > 0 ||
            (cmp === 0 && occurrence > parsedRangeCursor.afterOccurrence)
          );
        })
      : matching;
  }

  const remainingUnfilteredAfter = (
    boundary: CalendarItem,
  ): [number, number][] => {
    if (hasRangeScope) return [];
    if (chunkRemainingUnfilteredIndices !== null) {
      return compressIndexRanges(chunkRemainingUnfilteredIndices);
    }
    if (!selectedUnfilteredIndices) return [];
    const pos = selectedUnfilteredIndices.indexOf(boundary.sortedIndex);
    if (pos < 0) return [];
    return compressIndexRanges(selectedUnfilteredIndices.slice(pos + 1));
  };

  const pageProjected = pageMatching.map(({ entry }) =>
    projectCalendarEntry(entry, effectiveFields),
  );
  const rangeCursorForBoundary = (boundary: CalendarItem) => {
    if (
      !hasRangeScope ||
      !resolvedVersionId ||
      from === undefined ||
      to === undefined
    ) {
      return null;
    }
    return formatCalendarCursor({
      v: 1,
      versionId: resolvedVersionId,
      approvedAtMs,
      idsDigest,
      afterId: boundary.entry.id,
      afterOccurrence: boundary.occurrence,
      from,
      to,
      ...(effectiveNetwork ? { network: effectiveNetwork } : {}),
      ...(effectivePillar ? { pillar: effectivePillar } : {}),
      ...(effectiveStatus ? { status: effectiveStatus } : {}),
      ...(effectiveFields ? { fields: effectiveFields } : {}),
    });
  };
  const buildIdsContinuation = (
    boundary: CalendarItem,
    keptKeysSet: ReadonlySet<string>,
    remainingItems: readonly CalendarItem[],
    maxRemainingIdsBytes: number,
  ): {
    nextCursor: string | null;
    boundedRemaining: { kept: string[]; omitted: number };
  } => {
    if (hasRangeScope || remainingItems.length === 0) {
      return {
        nextCursor: null,
        boundedRemaining: { kept: [], omitted: 0 },
      };
    }
    const remainingRanges = remainingUnfilteredAfter(boundary);
    const nextCursor =
      resolvedVersionId && remainingRanges.length > 0
        ? formatCalendarCursor({
            v: 1,
            kind: "ids",
            versionId: resolvedVersionId,
            approvedAtMs,
            idsDigest,
            ranges: remainingRanges,
            ...(effectiveNetwork ? { network: effectiveNetwork } : {}),
            ...(effectivePillar ? { pillar: effectivePillar } : {}),
            ...(effectiveStatus ? { status: effectiveStatus } : {}),
            ...(effectiveFields ? { fields: effectiveFields } : {}),
          })
        : null;
    const remainingDistinctKeys = [
      ...new Set(remainingItems.map((item) => lookupKeyOf(item))),
    ];
    const hasDuplicateBoundary = remainingItems.some((item) =>
      keptKeysSet.has(lookupKeyOf(item)),
    );
    if (hasDuplicateBoundary && nextCursor) {
      return {
        nextCursor,
        boundedRemaining: { kept: [], omitted: 0 },
      };
    }
    const capped = remainingDistinctKeys.slice(0, CALENDAR_MAX_IDS);
    const packed = packWholeIdsWithinBytes(capped, maxRemainingIdsBytes);
    return {
      nextCursor,
      boundedRemaining: {
        kept: packed.kept,
        omitted: remainingDistinctKeys.length - packed.kept.length,
      },
    };
  };
  const strategyMeta = {
    ...(resolvedVersionId ? { versionId: resolvedVersionId } : {}),
    month: plan.month,
    approved,
  };
  const echoIdsRaw = !hasRangeScope
    ? (requestedIds ?? [
        ...new Set(pageMatching.map((item) => lookupKeyOf(item))),
      ])
    : null;
  const buildScopeFields = (maxIdsBytes: number) => {
    if (!echoIdsRaw) {
      return { from: from!, to: to! };
    }
    const boundedIds = packWholeIdsWithinBytes(
      echoIdsRaw.slice(0, CALENDAR_MAX_IDS),
      maxIdsBytes,
    );
    const omitted = echoIdsRaw.length - boundedIds.kept.length;
    return {
      ids: boundedIds.kept,
      ...(omitted > 0 ? { idsMore: omitted } : {}),
    };
  };
  const scopeFields = buildScopeFields(CALENDAR_ID_LIST_MAX_BYTES);
  const buildStructuredResponse = (keptItems: Record<string, unknown>[]) => {
    const more = Math.max(0, pageProjected.length - keptItems.length);
    const keptMatchItems = pageMatching.slice(0, keptItems.length);
    const remainingMatchItems = pageMatching.slice(keptItems.length);
    const keptKeysSet = new Set(
      keptMatchItems.map((item) => lookupKeyOf(item)),
    );
    const lastKept =
      keptItems.length > 0 ? pageMatching[keptItems.length - 1] : undefined;
    const idsContinuation =
      !hasRangeScope && more > 0 && lastKept
        ? buildIdsContinuation(
            lastKept,
            keptKeysSet,
            remainingMatchItems,
            CALENDAR_ID_LIST_MAX_BYTES,
          )
        : {
            nextCursor: null,
            boundedRemaining: { kept: [] as string[], omitted: 0 },
          };
    const boundedRemaining = idsContinuation.boundedRemaining;
    const nextCursor =
      more > 0 && lastKept
        ? (idsContinuation.nextCursor ?? rangeCursorForBoundary(lastKept))
        : null;
    return {
      strategy: strategyMeta,
      ...scopeFields,
      pieces: keptItems,
      matched: matching.length,
      ...(more > 0
        ? {
            more,
            ...(nextCursor ? { nextCursor } : {}),
            ...(boundedRemaining.kept.length > 0
              ? { remainingIds: boundedRemaining.kept }
              : {}),
            ...(boundedRemaining.omitted > 0
              ? { remainingIdsMore: boundedRemaining.omitted }
              : {}),
            note: nextCursor
              ? `${more} more ${more === 1 ? "piece matches" : "pieces match"}: call read_calendar({ cursor: nextCursor }) to continue on this version, or read a narrower range (network, pillar or status).`
              : boundedRemaining.kept.length > 0
                ? `${more} more matched ${more === 1 ? "piece did" : "pieces did"} not fit in one read: call read_calendar with the listed remainingIds${resolvedVersionId ? ` and versionId: ${JSON.stringify(resolvedVersionId)}` : ""}${boundedRemaining.omitted > 0 ? ` (${boundedRemaining.omitted} additional matched ids omitted; narrow the request)` : ""} (or narrow with fields).`
                : `${more} more pieces match: read a narrower range, or narrow by network, pillar or status.`,
          }
        : {}),
      ...(matching.length === 0
        ? { note: "No piece matches: say so rather than guess." }
        : pageProjected.length === 0
          ? { note: "No more pieces match after this cursor." }
          : {}),
    };
  };
  if (pageProjected.length === 0) {
    return buildStructuredResponse([]);
  }
  if (effectiveOffset === undefined) {
    const items: Record<string, unknown>[] = [];
    let bestResponse: ReturnType<typeof buildStructuredResponse> | null = null;
    for (const entry of pageProjected) {
      if (items.length >= CALENDAR_MAX_PIECES_PER_PAGE) break;
      const candidateItems = [...items, entry];
      const candidateResponse = buildStructuredResponse(candidateItems);
      if (bytes(candidateResponse) > CMO_CALENDAR_RESPONSE_CAP_BYTES) break;
      items.push(entry);
      bestResponse = candidateResponse;
    }
    if (bestResponse) return markCalendarCursor(bestResponse);
  }
  const target = pageProjected[0]!;
  const fullTargetItem = pageMatching[0]!;
  const fullTarget = fullTargetItem.entry;
  const raw = JSON.stringify(target);
  const targetDigest = contentDigest(raw);
  const requestedOffset = effectiveOffset ?? 0;
  const start =
    requestedOffset > 0 &&
    requestedOffset < raw.length &&
    raw.charCodeAt(requestedOffset) >= 0xdc00 &&
    raw.charCodeAt(requestedOffset) <= 0xdfff
      ? requestedOffset - 1
      : Math.min(requestedOffset, raw.length);
  const remainingMatchItems = pageMatching.slice(1);
  const remainingPieces = remainingMatchItems.length;
  const remainingRangesForChunk =
    !hasRangeScope && remainingPieces > 0
      ? remainingUnfilteredAfter(fullTargetItem)
      : [];
  const versionArg = resolvedVersionId
    ? `versionId: ${JSON.stringify(resolvedVersionId)}, `
    : "";
  const fieldsArg = effectiveFields
    ? `, fields: ${JSON.stringify(effectiveFields)}`
    : "";
  const availableFields = Object.keys(fullTarget);

  const makeChunkCursor = (offset: number): string | null => {
    if (!resolvedVersionId) return null;
    return formatCalendarCursor({
      v: 1,
      kind: "chunk",
      versionId: resolvedVersionId,
      approvedAtMs,
      idsDigest,
      targetId: fullTarget.id,
      targetOccurrence: fullTargetItem.occurrence,
      targetDigest,
      offset,
      ...(hasRangeScope && from !== undefined && to !== undefined
        ? { from, to }
        : {}),
      ...(!hasRangeScope && remainingRangesForChunk.length > 0
        ? { ranges: remainingRangesForChunk }
        : {}),
      ...(effectiveNetwork ? { network: effectiveNetwork } : {}),
      ...(effectivePillar ? { pillar: effectivePillar } : {}),
      ...(effectiveStatus ? { status: effectiveStatus } : {}),
      ...(effectiveFields ? { fields: effectiveFields } : {}),
    });
  };

  const buildChunkEnvelope = (options: {
    idsCap: number;
    remainingIdsCap: number;
  }) => {
    const chunkScopeFields = buildScopeFields(options.idsCap);
    const idsCont =
      !hasRangeScope && remainingPieces > 0
        ? buildIdsContinuation(
            fullTargetItem,
            new Set([lookupKeyOf(fullTargetItem)]),
            remainingMatchItems,
            options.remainingIdsCap,
          )
        : {
            nextCursor: null,
            boundedRemaining: { kept: [] as string[], omitted: 0 },
          };
    const boundedRemaining = idsCont.boundedRemaining;
    const nextCursor =
      remainingPieces > 0
        ? (idsCont.nextCursor ?? rangeCursorForBoundary(fullTargetItem))
        : null;
    return (chunk: string, nextOffset: number | null) => {
      const nextChunkCursor =
        nextOffset !== null ? makeChunkCursor(nextOffset) : null;
      const continuationSuffix =
        remainingPieces > 0
          ? ` ${remainingPieces} more matched ${remainingPieces === 1 ? "piece remains" : "pieces remain"}${nextCursor ? " (call read_calendar({ cursor: nextCursor }) to continue)" : boundedRemaining.kept.length > 0 ? " (see remainingIds)" : ""}.`
          : "";
      return {
        strategy: strategyMeta,
        ...chunkScopeFields,
        pieces: [
          {
            id: fullTarget.id,
            partial: true,
            offset: start,
            nextOffset,
            ...(nextChunkCursor ? { nextCursor: nextChunkCursor } : {}),
            totalLength: raw.length,
            chunk,
            availableFields,
          },
        ],
        matched: matching.length,
        ...(remainingPieces > 0
          ? {
              more: remainingPieces,
              ...(nextCursor ? { nextCursor } : {}),
              ...(boundedRemaining.kept.length > 0
                ? { remainingIds: boundedRemaining.kept }
                : {}),
              ...(boundedRemaining.omitted > 0
                ? { remainingIdsMore: boundedRemaining.omitted }
                : {}),
            }
          : {}),
        note:
          nextOffset !== null
            ? nextChunkCursor
              ? `Entry ${fullTarget.id} exceeds the calendar read size cap: showing characters ${start}..${start + chunk.length} of ${raw.length}. Call read_calendar({ cursor: pieces[0].nextCursor }) (offset: ${nextOffset}) for the next portion, or pass fields to read specific fields.${continuationSuffix}`
              : `Entry ${fullTarget.id} exceeds the calendar read size cap: showing characters ${start}..${start + chunk.length} of ${raw.length}. Call read_calendar({ ${versionArg}ids: [${JSON.stringify(fullTarget.id)}]${fieldsArg}, offset: ${nextOffset} }) for the next portion, or pass fields to read specific fields.${continuationSuffix}`
            : remainingPieces > 0
              ? `Reached the end of entry ${fullTarget.id}. ${remainingPieces} more matched ${remainingPieces === 1 ? "piece remains" : "pieces remain"}${nextCursor ? " (call read_calendar({ cursor: nextCursor }) to continue)" : boundedRemaining.kept.length > 0 ? ` (call read_calendar with the listed remainingIds${resolvedVersionId ? ` and versionId: ${JSON.stringify(resolvedVersionId)}` : ""})` : ""}.`
              : `Reached the end of entry ${fullTarget.id}.`,
      };
    };
  };

  // Step down only optional echoed ids / remainingIds budgets (never dropping
  // cursors or ranges) so every chunk guarantees >= CALENDAR_MIN_CHUNK_BYTES
  // of non-empty progress strictly under CMO_CALENDAR_RESPONSE_CAP_BYTES.
  const envelopePresets = [
    {
      idsCap: CALENDAR_ID_LIST_MAX_BYTES,
      remainingIdsCap: CALENDAR_ID_LIST_MAX_BYTES,
    },
    { idsCap: 1_800, remainingIdsCap: 1_800 },
    { idsCap: 600, remainingIdsCap: 600 },
    { idsCap: 0, remainingIdsCap: 0 },
  ];
  let buildChunkResponse = buildChunkEnvelope(envelopePresets[0]!);
  let emptyEnvelopeBytes = bytes(buildChunkResponse("", raw.length));
  for (const preset of envelopePresets.slice(1)) {
    if (
      CMO_CALENDAR_RESPONSE_CAP_BYTES - emptyEnvelopeBytes >=
      CALENDAR_MIN_CHUNK_BYTES
    ) {
      break;
    }
    buildChunkResponse = buildChunkEnvelope(preset);
    emptyEnvelopeBytes = bytes(buildChunkResponse("", raw.length));
  }
  let chunkBudget = Math.max(
    0,
    CMO_CALENDAR_RESPONSE_CAP_BYTES - emptyEnvelopeBytes,
  );
  let chunk = sliceJsonChunkWithinBytes(raw, start, chunkBudget);
  let nextOffset =
    start + chunk.length < raw.length ? start + chunk.length : null;
  let response = buildChunkResponse(chunk, nextOffset);
  while (
    bytes(response) > CMO_CALENDAR_RESPONSE_CAP_BYTES &&
    chunk.length > 0
  ) {
    const excess = bytes(response) - CMO_CALENDAR_RESPONSE_CAP_BYTES;
    chunkBudget = Math.max(0, chunkBudget - excess - 16);
    chunk = sliceJsonChunkWithinBytes(raw, start, chunkBudget);
    nextOffset =
      start + chunk.length < raw.length ? start + chunk.length : null;
    response = buildChunkResponse(chunk, nextOffset);
  }
  markCalendarCursor(response.pieces[0]!);
  return markCalendarCursor(response);
}
