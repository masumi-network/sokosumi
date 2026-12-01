import type { NextRequest } from "next/server";

import {
  listAwayOn,
  readerToday,
} from "@/app/tasks/utils/task-assignee-options";

import { respondToBackgroundChatRead } from "../background-read";

/**
 * A member's Company leave covering today, for a Direct's header: dates
 * only, as the Calendar shows them to the reader. Null when not away.
 */
export async function GET(request: NextRequest) {
  const userId = request.nextUrl.searchParams.get("userId") ?? "";
  return respondToBackgroundChatRead("Away unavailable", async () => ({
    data: (await listAwayOn(await readerToday())).get(userId) ?? null,
  }));
}
