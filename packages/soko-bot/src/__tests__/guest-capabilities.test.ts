import { describe, expect, it } from "vitest";
import {
  isSokoBotGuestCapability,
  SOKO_BOT_CAPABILITIES,
  SOKO_BOT_GUEST_CAPABILITIES,
} from "../policy";

describe("what a guest turn on a personal bot may call", () => {
  it("is exactly this reviewed list, so a new tool is denied until it is added here", () => {
    expect([...SOKO_BOT_GUEST_CAPABILITIES].sort()).toEqual([
      "get_job_status",
      "get_task_status",
      "list_calendar_events",
      "list_chats",
      "list_tasks",
      "read_chat",
      "read_skill",
      "refresh_context",
      "update_plan",
    ]);
  });

  it("names only registered tools and denies everything else", () => {
    const all = new Set<string>(SOKO_BOT_CAPABILITIES);
    for (const name of SOKO_BOT_GUEST_CAPABILITIES)
      expect(all.has(name)).toBe(true);
    const denied = SOKO_BOT_CAPABILITIES.filter(
      (name) => !isSokoBotGuestCapability(name),
    );
    for (const name of [
      "read_memory",
      "read_file",
      "list_files",
      "workspace_import_file",
      "bash",
      "search_inbox",
      "find_integrations",
      "search_contacts",
      "upsert_contact",
      "post_chat",
      "read_extra_future_tool",
    ])
      expect(isSokoBotGuestCapability(name)).toBe(false);
    expect(denied.length).toBe(
      SOKO_BOT_CAPABILITIES.length - SOKO_BOT_GUEST_CAPABILITIES.length,
    );
  });
});
