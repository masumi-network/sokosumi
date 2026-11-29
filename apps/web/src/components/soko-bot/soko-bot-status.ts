import type { SokoBotStatus } from "@sokosumi/core-client";

import { STATUS_TONE_DOT_CLASS, type StatusTone } from "./status-badge";

/** A Soko Bot status's tone, wherever the status is drawn. */
export const SOKO_BOT_STATUS_TONE: Record<SokoBotStatus, StatusTone> = {
  IDLE: "neutral",
  RUNNING: "working",
  PAUSED: "warning",
  ERROR: "danger",
};

/**
 * The dot at a Soko Bot's face, everywhere the sidebar draws one. An idle bot
 * is online, as every AI member is (ADR-0003), so it takes presence's green:
 * a grey dot beside "Active just now" read as away. The rest take the
 * status's tone.
 */
export const SOKO_BOT_DOT_CLASS: Record<SokoBotStatus, string> = {
  IDLE: STATUS_TONE_DOT_CLASS.success,
  RUNNING: STATUS_TONE_DOT_CLASS[SOKO_BOT_STATUS_TONE.RUNNING],
  PAUSED: STATUS_TONE_DOT_CLASS[SOKO_BOT_STATUS_TONE.PAUSED],
  ERROR: STATUS_TONE_DOT_CLASS[SOKO_BOT_STATUS_TONE.ERROR],
};
