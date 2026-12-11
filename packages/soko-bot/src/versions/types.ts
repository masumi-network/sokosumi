import type { SokoBotCapability } from "../policy.js";

/**
 * A version is the complete, reviewable definition of how the assistant
 * behaves: model, system prompt, skills, and tool allowlist. Versions are
 * immutable once they have lab history — iterate by adding the next one.
 */
export interface SokoBotVersion {
  id: string;
  /**
   * Which product the bot is. Omitted means the personal assistant; `cmo` is
   * Cuso on cmo.xyz, with its own tools and rhythms.
   */
  profile?: "cmo";
  /**
   * Whose words the bot reads about itself and its tools. Omitted means Soko
   * Bot in Sokosumi; `cmo` is Cuso, whose owner never opens Sokosumi
   * (`cmo-texts.ts`).
   */
  texts?: "cmo";
  name: string;
  createdAt: string;
  summary: string;
  model: string;
  /**
   * A stronger model for the turns that need it: strategy, background runs,
   * orchestration and chat Jev reads as complex (`turn-model.ts` in Core).
   * Omit to run every turn on `model`.
   */
  strongModel?: string;
  /**
   * Run direct owner/member CHAT turns on `strongModel` instead of waiting for
   * Jev to classify them as complex (supported on both Soko Bot and CMO
   * versions that define `strongModel`). Routines, presets, background runs,
   * teammates on personal bots, and assistant hops stay unchanged.
   * Omitted on all live versions until measured.
   */
  strongOwnerChat?: true;
  /**
   * Run owner-request follow-up wakes (`event:*` Coworker/Job updates,
   * `watch:*` chat follow-ups) and owner-authored non-system schedules
   * (`schedule.systemKey === null`) on `strongModel` (or `wakeModel` when set)
   * instead of dropping back to `model`. Built-in system rhythms, mail syncs,
   * dreaming, stand-ups, and CMO production runs stay on `model`. Requires
   * `strongModel` or `wakeModel`. Omitted on all shipped versions until opted in.
   */
  strongOwnerFollowUps?: true;
  /**
   * Optional model for upgraded non-CHAT owner wakes (`event:*` and
   * `schedule:*`) when `strongOwnerFollowUps` is enabled (for example
   * `openai/gpt-6.1-terra` at half the list price of `gpt-6.2-sol`). Falls
   * back to `strongModel` (or `model`) when omitted. Chat turns stay on
   * `strongModel` / `model`. Omitted on all shipped versions until opted in.
   */
  wakeModel?: string;
  /**
   * Narrow `strongOwnerFollowUps` so routine non-CHAT wakes stay on `model`:
   * `event:*` wakes upgrade when an owner-originated delegation either
   * completed (`COMPLETED`) with a non-empty pending `followUp` plan or was
   * declined/failed (`DECLINED`/`FAILED`) so decline-option handling stays
   * grounded, while cancellations, `COMPLETED` notices without a `followUp`,
   * and non-terminal status pings stay on `model`. Owner schedules upgrade
   * only when Jev classifies the schedule prompt as `COMPLEX`. Requires
   * `strongOwnerFollowUps: true`. Omitted on all shipped versions until opted
   * in.
   */
  selectiveOwnerWakes?: true;
  /**
   * CMO only: run month post copywriting (`write_month_pieces`) and
   * month-review rewrite runs on `strongModel` (e.g. `openai/gpt-6.2-sol`)
   * at `reasoningEffort: "medium"`. Omitted on all frozen shipped versions
   * until opted in on a new version.
   */
  strongPostWriter?: true;
  /**
   * CMO only: dedicated model for `write_month_pieces` (piece point assignment
   * and chunk copywriting across all channels, for example
   * `deepseek/deepseek-v4.1-flash`), keeping owner chat, strategy, and
   * month-review rewrite turns on `strongModel`. Takes precedence over
   * `strongPostWriter` inside `write_month_pieces` when set.
   */
  postWriterModel?: string;
  systemPrompt: string;
  skills: readonly string[];
  /**
   * The system prompt carries an index of the skills and only those the turn
   * always needs in full (`skill-index.ts`); the bot reads the rest with
   * read_skill. Omitted: every skill in full on every turn, as before.
   */
  skillsOnDemand?: true;
  /**
   * Core runs update_plan on every runtime and keeps the plan for the whole
   * owner request (background runs, follow-up and watch wakes): the first
   * plan is the contract, and later turns of the request are shown it.
   * Omitted: update_plan is the sandbox's own turn-local list, as before.
   */
  planLoop?: true;
  /**
   * E8 deterministic stall detector inside the runner loop: flags repeated
   * identical successful calls, alternating A-B loops, and no-progress status
   * polling with one corrective note and ends cleanly on a second fire.
   * Omitted on all live and control versions.
   */
  stallDetector?: true;
  /**
   * Core classifies failed tool calls into a general failure class with one
   * safe recovery hint, delivered to the model as a fresh note after the tool
   * error (experiment E5). Omitted: plain error messages only, as before.
   */
  typedToolErrors?: true;
  /**
   * Before a foreground turn answers, Jev picks finish / continue / ask_owner
   * from Core's receipts, the plan (when any), and the draft; continue sends
   * the turn back once (experiment E3, standalone or combined with planLoop).
   * Omitted: only planLoop's deterministic done check runs, as before.
   */
  completionDecider?: true;
  /**
   * Keeps a small core set of tools loaded directly and defers the long tail
   * behind a compact system-prompt index plus stable `find_tool` and
   * `call_tool` meta-tools (permissions and receipts unchanged).
   * Omitted: every offered capability is sent with its full schema, as before.
   */
  deferredTools?: true;
  /**
   * Core attaches result cards automatically from committed write receipts at
   * turn end, so skills and tool descriptions drop the write-time
   * `preview_result` requirement (`preview_result` stays for showing an
   * existing item on request or a `project_selection` picker).
   * Omitted: model-driven `preview_result` calls and legacy fallback, as before.
   */
  autoResultCards?: true;
  /**
   * Tells the model to batch independent read/lookup calls in the same step
   * while keeping writes and external actions sequential, and explicitly sets
   * OpenAI `parallelToolCalls: true` (`R7-A` / `E16`). Omitted: unchanged.
   */
  parallelReads?: true;
  /**
   * Appends `DECLINE_OPTIONS_RULE` to the static system prompt and lets Core's
   * unattended-comment guard quote a Coworker's `FAILED` reason and point at
   * concrete owner options instead of a generic status-chase refusal (E13).
   * Omitted on all shipped versions until opted in.
   */
  declineOptions?: true;
  /**
   * Appends `DECLINE_OPTIONS_V2_RULE` to the static system prompt and enables
   * Core's failed-task decline quote guard with read-only-safe scheduling
   * guidance: offers options in one question on an event wake and never calls
   * `create_schedule` before the owner picks waiting. Omitted on frozen
   * versions (`v1..v41`, `cmo-v1..cmo-v30`).
   */
  declineOptionsV2?: true;
  /**
   * Appends `BUILD_ON_RESULT_RULE` to the static system prompt so delivered
   * Coworker, Agent, or teammate results flow straight into the owner's next
   * step with a short caveat when sources are missing (E12). Omitted on all
   * shipped versions until opted in.
   */
  buildOnResult?: true;
  /**
   * Appends `OWNER_CLOSEOUT_HYGIENE_RULE` to the static system prompt:
   * attributes human-written Task descriptions/notes instead of stating them
   * as verified progress, includes `nextRunAt` on schedule confirmations,
   * keeps direct links on multi-item bullets, puts the full brief in delegated
   * Task descriptions, and ends replies with explicit status and next steps.
   * Omitted on all shipped versions until opted in.
   */
  ownerCloseoutHygiene?: true;
  /**
   * Appends `LEAN_CLOSEOUT_AND_GROUNDING_RULE` to the static system prompt and
   * enables lean draft-approval closeouts, multi-post unconfirmed-account batch
   * guards, and strict source-grounding and fit-reasoning discipline without
   * forcing verbose filler on concise confirmations. Omitted on frozen versions
   * (`v1..v41`, `cmo-v1..cmo-v30`).
   */
  leanCloseoutAndGrounding?: true;
  /**
   * CMO only: appends concise chat guidance covering post-level statistics
   * checks + confirmation on review asks, and plain disclosure + clarification
   * on exploratory questions about unconnected channels (while keeping explicit
   * preview planning unblocked). Omitted: existing Cuso prompt unchanged.
   */
  cmoChatGuidance?: true;
  /**
   * CMO only: enables GTM-model / buyer-aware channel weighting across Brand
   * Brain classification, strategy generation, month copywriting, and the
   * `gtm-channel-fit` playbook (tiering channels into primary, supporting, and
   * syndicated while preserving full monthly post volumes). Omitted on all
   * registered shipped versions until opted in.
   */
  gtmChannelWeighting?: true;
  /**
   * CMO only (R11-A): uses CMO-aware Jev route and complexity criteria on
   * Cuso turns, and omits `trigger.route: "CLARIFY"` from model-visible
   * context on person-asked Cuso chat turns while keeping full classification
   * stored on `SokoBotTurn` for telemetry. Omitted: personal-assistant
   * classifier and full trigger fields, as before.
   */
  cmoRouting?: true;
  /**
   * Record structured Jev decision receipts (route, focus, completion) and
   * settled outcomes on `SokoBotRuntimeEvent` for offline replay and evals.
   * Omitted on live versions: no receipts recorded and behaviour is unchanged.
   */
  decisionReceipts?: true;
  /**
   * `send_message`: the bot reaches anyone through send_message and
   * list_recipients, and has no post_chat, open_direct_chat or ask_coworker.
   * Omitted: the reverse, as every version before v35 was written.
   */
  messaging?: "send_message";
  /**
   * Direct top-level owner CHAT turns (`parentTurnId === null`, never
   * background/teammate/delegated runs) may still edit, reschedule, or cancel
   * future unsent (`DRAFT`, `NEEDS_APPROVAL`, `SCHEDULED`) social posts in the
   * owner's Project after reading the web or SEO data (R11-B).
   * `publish_social_post`, ad spend, external sends, already-published or
   * publishing posts, and non-owner/background turns stay strictly
   * taint-blocked. Omitted: existing unapproved-draft-only ceiling holds.
   */
  taintedOwnerPostOps?: true;
  /**
   * CMO only: injects a deterministic weekly performance rollup into
   * `cmo-weekly-review` turns and a recent weekly experiment ledger into
   * `cmo-monthly-strategy` turns, and exposes the `weekly-adaptation`
   * playbook. Omitted on all live and frozen versions (`v1..v40`,
   * `cmo-v1..cmo-v29`), where behavior and DB queries stay byte-identical.
   */
  weeklyMetricsAdaptation?: true;
  /**
   * CMO only: enables CMO Trend Radar breakout pattern adaptation and exposes
   * the `trend-adaptation` playbook. Omitted on all live and frozen versions
   * (`v1..v40`, `cmo-v1..cmo-v29`), where behavior stays byte-identical.
   */
  trendRadar?: true;
  /**
   * CMO only: upgrades `cmo-launch-video` with dynamic multi-page Remotion
   * launch video craft and exposes the `viral-storytelling` writing playbook.
   * Omitted on all live and frozen versions (`v1..v40`, `cmo-v1..cmo-v29`),
   * where skill text, tool schemas, and behavior stay byte-identical.
   */
  launchVideoStorytelling?: true;
  /**
   * CMO only: enables the opt-in Marketing Council playbook (progressive-disclosure
   * advisor dossiers via `advisors` on skill reads) and a quiet 3-lens stress-test
   * on fresh monthly strategy runs. Omitted on all live and frozen versions
   * (`v1..v40`, `cmo-v1..cmo-v29`), where skill text, tool schemas, and behavior
   * stay byte-identical.
   */
  marketingCouncil?: true;
  /**
   * CMO only: enables `manage_trend_watchlist` in chat so Cuso can list, add,
   * and remove watched Trend Radar accounts when asked by the owner. Omitted
   * on all frozen versions (`cmo-v1..cmo-v30`).
   */
  trendWatchlistChat?: true;
  /**
   * CMO only (`cmo-v32+`): enables the non-contradictory editorial post-craft
   * writer guide, revised X/LinkedIn/Brand Voice writing skills, and
   * pre-fetched spontaneous daily industry news reactions. Omitted on frozen
   * versions (`cmo-v1..cmo-v31`).
   */
  editorialCraft?: true;
  /** Tool allowlist on top of the route ceiling; omit for all. */
  capabilities?: readonly SokoBotCapability[];
  /** AI Gateway regional inference pin; omit for global routing. */
  inferenceRegion?: "eu" | "us";
  /**
   * What an owner is told, in the bot's own chat, when an administrator moves
   * their bot onto this version. Plain words about what changes for them;
   * omit to fall back to `summary`.
   */
  releaseNote?: string;
  /**
   * CMO only: what a Cuso owner reads in the app's "Cuso got better" dialog
   * after an administrator moves their Cuso onto this version. One short,
   * plain line each, for a founder who is not a marketer.
   */
  whatsNew?: readonly string[];
}
