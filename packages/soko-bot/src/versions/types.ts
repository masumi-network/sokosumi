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
   * Core classifies failed tool calls into a general failure class with one
   * safe recovery hint, delivered to the model as a fresh note after the tool
   * error (experiment E5). Omitted: plain error messages only, as before.
   */
  typedToolErrors?: true;
  /**
   * E8 deterministic stall detector inside the runner loop: flags repeated
   * identical successful calls, alternating A-B loops, and no-progress status
   * polling with one corrective note and ends cleanly on a second fire.
   * Omitted on all live and control versions.
   */
  stallDetector?: true;
  /**
   * E11 (test versions only): a foreground chat turn the owner asked for
   * themselves never runs below the provider's default reasoning effort
   * (medium), even when Jev reads it as SIMPLE or NORMAL. Background runs,
   * wakes, schedules and other Core-started turns keep low.
   */
  effortFloor?: true;
  /**
   * `send_message`: the bot reaches anyone through send_message and
   * list_recipients, and has no post_chat, open_direct_chat or ask_coworker.
   * Omitted: the reverse, as every version before v35 was written.
   */
  messaging?: "send_message";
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
