import { CHAT_RESULT_PREVIEW_LIMIT } from "@sokosumi/soko-bot";
import {
  type ChatResultSnapshot,
  chatResultSnapshotSchema,
} from "@/schemas/chat-result-preview.schema";

export const RESULT_SNAPSHOTS_KEY = "result_preview_snapshots";

/** A Preprod turn's message says so, so a rebuild of Preprod can remove it. */
export function preprodTag(turn: { network: string | null }) {
  return turn.network === "preprod" ? { network: "preprod" as const } : {};
}
export function readChatResultSnapshots(value: unknown): ChatResultSnapshot[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, CHAT_RESULT_PREVIEW_LIMIT).flatMap((item) => {
    const parsed = chatResultSnapshotSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

/** A message row's recorded snapshots; metadata that is not an object has none. */
export function readMessageResultSnapshots(
  metadata: unknown,
): ChatResultSnapshot[] {
  return readChatResultSnapshots(
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)[RESULT_SNAPSHOTS_KEY]
      : null,
  );
}

/** The Soko Bot turn that posted a message (`soko_bot.turn_id`), if any. */
export function readMessageSourceTurnId(metadata: unknown): string | null {
  const bot =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>).soko_bot
      : null;
  const turnId =
    bot && typeof bot === "object" && !Array.isArray(bot)
      ? (bot as Record<string, unknown>).turn_id
      : null;
  return typeof turnId === "string" ? turnId : null;
}

export function chatResultDescriptors(value: unknown) {
  return readChatResultSnapshots(value).map(({ data }) => ({
    id: data.id,
    capturedAt: data.capturedAt,
  }));
}

/** Prepared tool calls and message metadata must expose the same bounded collection. */
export function readPreparedResultSnapshots(
  results: unknown[],
): ChatResultSnapshot[] {
  const seen = new Set<string>();
  const snapshots: ChatResultSnapshot[] = [];
  for (const result of results.slice(0, 24)) {
    const parsed = chatResultSnapshotSchema.safeParse(result);
    if (!parsed.success) continue;
    const ref = parsed.data.reference;
    const key =
      ref.kind === "project_selection"
        ? `${ref.kind}:${[...ref.projectIds].sort().join(",")}`
        : `${ref.kind}:${ref.id}:${"projectId" in ref ? ref.projectId : ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    snapshots.push(parsed.data);
    if (snapshots.length === CHAT_RESULT_PREVIEW_LIMIT) break;
  }
  return snapshots;
}
