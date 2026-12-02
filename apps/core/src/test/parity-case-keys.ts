export interface CaseInventory {
  fixture: string;
  parent: string[];
  keys: string[];
}

/** Merge case-at-a-time inventories across both layouts before deciding what disappeared. */
export function recordedCaseChanges(
  inventories: CaseInventory[],
  fixtures: ReadonlyMap<string, Uint8Array>,
) {
  const groups = new Map<string, CaseInventory>();
  for (const entry of inventories) {
    if (!fixtures.has(entry.fixture))
      throw new Error(`Unknown parity fixture: ${entry.fixture}`);
    const id = JSON.stringify([entry.fixture, entry.parent]);
    const group = groups.get(id) ?? { ...entry, keys: [] };
    group.keys = [...new Set([...group.keys, ...entry.keys])].filter(
      (key) => key !== "__recordedOnHead",
    );
    groups.set(id, group);
  }
  return [...groups.values()].map((group) => {
    let before = JSON.parse(
      new TextDecoder().decode(fixtures.get(group.fixture)!),
    );
    for (const key of group.parent) before = before?.[key];
    const oldKeys = Object.keys(before ?? {}).filter(
      (key) => key !== "__recordedOnHead",
    );
    return {
      ...group,
      added: group.keys.filter((key) => !oldKeys.includes(key)),
      removed: oldKeys.filter((key) => !group.keys.includes(key)),
    };
  });
}
