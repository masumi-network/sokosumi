import type { Coworker, Vendor } from "@sokosumi/core-client";

/** A coworker's curated, pre-filled task offer (from the Core Coworker DTO). */
export type CoworkerOffer = NonNullable<
  NonNullable<Coworker["metadata"]>["offers"]
>[number];

/** A member's time away from the Company tab, `YYYY-MM-DD` both ends. */
export interface AwayStretch {
  from: string;
  to: string;
}

interface CoworkerProfile {
  llm?: string[];
  hosting?: string;
  capabilities?: string[];
  examples?: string[];
}

export interface CoworkerOption {
  id: string;
  slug: string;
  name: string;
  image: string;
  /**
   * Marketplace coworker by default. Owner personal assistant is
   * `sokoBot`. Workspace members are `user`. Unset is represented by
   * an empty selection, not an option.
   */
  kind?: "coworker" | "sokoBot" | "user";
  /** Present for sokoBot options without a claimed Soko Bot avatar. */
  avatarSeed?: string | null;
  description?: string;
  caption?: string;
  /** Marketplace coworkers only: whether it works in chat, Tasks, or both. */
  capabilities?: Coworker["capabilities"];
  vendor: Pick<Vendor, "id" | "name" | "slug" | "logos">;
  /** Sort/recommend weight — higher surfaces first. From `Coworker.priority`. */
  priority?: number;
  profile?: CoworkerProfile;
  /** Members only: their Company leave covering today. */
  away?: AwayStretch;
  /** Curated ready-to-run task offers shown in the New Task picker. */
  offers?: CoworkerOffer[];
}
