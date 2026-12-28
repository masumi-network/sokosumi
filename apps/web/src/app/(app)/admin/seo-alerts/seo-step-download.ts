// Keep large evidence batches as Blob parts. Never save a prefix as a complete file.
export async function downloadStep(read: (offset: number) => Promise<string>) {
  const first = await read(0);
  const snapshot = JSON.parse(first);
  const type = "application/json";
  if (snapshot.nextOffset === undefined) {
    if (
      snapshot.totalRecords !== undefined &&
      (snapshot.offset !== 0 ||
        !Array.isArray(snapshot.records) ||
        snapshot.records.length + (snapshot.omittedRecords ?? 0) !==
          snapshot.totalRecords)
    )
      throw new Error("Incomplete recording");
    return { file: new Blob([first], { type }), partial: snapshot.partial };
  }
  const { offset, ...metadata } = snapshot;
  delete metadata.records;
  delete metadata.nextOffset;
  metadata.partial = snapshot.batchPartial ?? snapshot.partial;
  delete metadata.batchPartial;
  const total = metadata.totalRecords;
  if (offset !== 0 || !Number.isSafeInteger(total) || !metadata.snapshotId)
    throw new Error("Invalid recording");
  const parts: BlobPart[] = [];
  let count = 0;
  let cursor = 0;
  let batch = snapshot;
  for (;;) {
    if (
      batch.snapshotId !== metadata.snapshotId ||
      batch.index !== metadata.index ||
      batch.totalRecords !== total ||
      batch.offset !== cursor ||
      !Array.isArray(batch.records)
    )
      throw new Error("Mismatched recording");
    if (batch.records.length) {
      if (count) parts.push(",");
      parts.push(new Blob([JSON.stringify(batch.records).slice(1, -1)]));
      count += batch.records.length;
    }
    if (cursor) {
      metadata.partial ||= batch.batchPartial ?? batch.partial;
      metadata.omittedRecords =
        (metadata.omittedRecords ?? 0) + (batch.omittedRecords ?? 0);
      if (batch.unavailable)
        (metadata.unavailable ??= []).push(...batch.unavailable);
      for (const [key, value] of Object.entries(batch.exclusions ?? {})) {
        if (
          typeof value === "number" &&
          ["restricted", "unavailable", "size"].includes(key)
        ) {
          metadata.exclusions ??= {};
          metadata.exclusions[key] = (metadata.exclusions[key] ?? 0) + value;
        }
      }
    }
    const previous = cursor;
    cursor += batch.records.length + (batch.omittedRecords ?? 0);
    if (cursor <= previous || cursor > total)
      throw new Error("Invalid record count");
    if (batch.nextOffset === undefined) break;
    if (batch.nextOffset !== cursor || cursor >= total)
      throw new Error("Invalid continuation");
    batch = JSON.parse(await read(cursor));
  }
  if (cursor !== total) throw new Error("Incomplete recording");
  const file = new Blob(
    [JSON.stringify(metadata).slice(0, -1), ',"records":[', ...parts, "]}"],
    { type },
  );
  return { file, partial: metadata.partial };
}
