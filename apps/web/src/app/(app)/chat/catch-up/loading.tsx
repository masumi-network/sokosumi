import { CatchUpPlaceholder } from "./components/catch-up-placeholder";

/**
 * Sync shell only — no cookies/`connection()` (Instant Nav). The overview's
 * own placeholder, in the view's column, so the card keeps its shape until
 * the overview answers.
 */
export default function ChatCatchUpLoading() {
  return (
    <div className="flex w-full min-w-0 flex-col gap-4 pb-4">
      <CatchUpPlaceholder />
    </div>
  );
}
