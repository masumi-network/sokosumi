"use client";

import "./onboarding.css";
import type { CmoBrandMedia, CmoOverview } from "@sokosumi/core-client";
import { ArrowRight, Loader2 } from "lucide-react";
import {
  type ReactNode,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";
import { useTimeout } from "../../hooks/effects/use-timeout";
import { AGENT_NAME } from "../../lib/agent";
import {
  BRAND_SECTIONS,
  type BrandBrain,
  type BrandProfile,
  type BrandSection,
  type BrandSectionKey,
  brandProfile,
  EVIDENCE_LABELS,
  fixPending,
  sourceHost,
} from "../../lib/brand-sections";
import { channelLabel, isSocialProvider } from "../../lib/calendar";
import { channelKey } from "../../lib/channels";
import type { CusoMessage } from "../../lib/chat-messages";
import { joinNames } from "../../lib/names";
import { CompetitorCards, SiteGallery, siteFinds } from "../brand-media";
import {
  Accounts,
  AskForm,
  CustomerWords,
  clip,
  firstSentence,
  hostOf,
  Offers,
  RivalFacts,
  SectionEditor,
  Voice,
  voiceDetail,
} from "../brand-profile";
import { BusinessMark } from "../business-mark";
import { MarketingToday } from "../marketing-today";
import { SubmitButton } from "../submit-button";
import type { SkipSubscription, StartTopUp } from "../top-up";
import {
  BrandLook,
  type BrandVisual,
  FontNames,
  hasLook,
  Swatches,
} from "./brand-look";
import { CusoScene } from "./cuso-scene";
import { MarketMap } from "./market-map";
import { type Answer, QuestionCard, useAnswers } from "./questions";
import { Refusal } from "./refusal";
import { SidePanel, Tile } from "./tiles";

/** Insights "What I noticed" lists, at most. */
const MAX_INSIGHTS = 3;

/** Longest one-line value or detail a tile shows. */
const CLIP = 72;

const short = (text: string) => clip(text, CLIP);

interface TileData {
  id: string;
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  /** The profile section behind it, with its findings and sources. */
  section?: BrandSectionKey;
  /** What the panel shows first, from the Brand Brain's own fields. */
  body?: ReactNode;
}

/**
 * What the owner reads while a correction waits. A whole strategy takes
 * Cuso 10 to 15 minutes and the fix follows it; a change is quick.
 */
export function fixWaitNote(
  overview: Pick<CmoOverview, "botStatus" | "work">,
): string {
  const work = overview.work;
  return overview.botStatus === "RUNNING" &&
    work?.kind === "strategy" &&
    work.status === "running" &&
    !work.change
    ? `${AGENT_NAME} is writing your strategy now. He makes this fix as soon as he is done, usually within 15 minutes, and updates the strategy to match.`
    : `${AGENT_NAME} will fix this and update your strategy.`;
}

/** Cuso wrote that he does not know yet: nothing to show the owner. */
export function saysUnknown(text: string): boolean {
  return /^(unknown|not (yet )?known|unclear|n\/a|tbd)[.!]?$/i.test(
    text.trim(),
  );
}

/** A section the owner corrected and Cuso rewrote, with a headline to show. */
function correctedSection(
  brain: BrandBrain,
  key: BrandSectionKey,
): (BrandSection & { headline: string }) | undefined {
  const section = brandProfile(brain)[key];
  return section?.fix?.fixed && section.headline
    ? { ...section, headline: section.headline }
    : undefined;
}

/**
 * Up to six tiles, in the order a founder reads their brand: what they sell,
 * who buys, how they sound, where marketing stands, who they compete with
 * and where they have profiles. Only those Cuso found data for.
 */
export function brandTiles(
  brain: BrandBrain,
  /** Saves an edit, with the section it corrects and optional originating tile id. */
  onSave: (
    brain: BrandBrain,
    section: BrandSectionKey,
    tileId?: string,
  ) => Promise<void>,
  media: CmoBrandMedia | null = null,
  visual: BrandVisual | null = null,
  /** The accounts the owner connected for posting: profiles too. */
  connected: CmoOverview["channels"] = [],
): TileData[] {
  const tiles: TileData[] = [];
  const offers = brain.offers ?? [];
  const offer = offers[0];
  const correctedOffer = correctedSection(brain, "offer");
  // The product's name, else how many offers there are; the detail says more.
  const sells =
    correctedOffer?.headline ??
    brain.products[0] ??
    (offers.length > 0
      ? `${offers.length} ${offers.length === 1 ? "offer" : "offers"}`
      : undefined);
  if (sells) {
    tiles.push({
      id: "sell",
      label: "What you sell",
      value: short(sells),
      detail: correctedOffer
        ? short(correctedOffer.answer)
        : offer
          ? short(
              // "Free" priced "Free, 250 credits per seat" reads once, not twice.
              `${offer.price.startsWith(offer.name) ? offer.price : `${offer.name}, ${offer.price}`}. ${offer.what}`,
            )
          : short(brain.products.slice(1).join(", ")),
      section: "offer",
      body: <Offers brain={brain} onSave={(next) => onSave(next, "offer")} />,
    });
  }
  // The owner's correction rewrites the section, not the reveal's buyers.
  const corrected = correctedSection(brain, "customers");
  const buyer = corrected ? undefined : brain.reveal?.buyers[0];
  const buys = corrected?.headline ?? buyer?.role ?? brain.audience[0];
  const quotes = brain.voiceOfCustomer ?? [];
  if (buys || quotes.length > 0) {
    tiles.push({
      id: "buy",
      label: "Who buys",
      value: short(buys ?? "Your buyers"),
      detail: corrected
        ? short(corrected.answer)
        : buyer
          ? short(`Wants: ${buyer.wants}`)
          : short(brain.audience.slice(1).join(", ")),
      section: "customers",
      body: quotes.length > 0 ? <CustomerWords quotes={quotes} /> : undefined,
    });
  }
  if (brain.voice.tone && !saysUnknown(brain.voice.tone)) {
    tiles.push({
      id: "voice",
      label: "Your voice",
      value: short(firstSentence(brain.voice.tone)),
      detail: short(voiceDetail(brain.voice)),
      section: "positioning",
      body: <Voice brain={brain} />,
    });
  }
  if (visual && hasLook(visual)) {
    tiles.push({
      id: "look",
      label: "Your look",
      value:
        visual.fonts.length > 0 ? (
          <>
            {visual.fonts.length === 1 ? "Font" : "Fonts"}:{" "}
            <FontNames fonts={visual.fonts} />
          </>
        ) : (
          `${visual.colors.length} brand colours`
        ),
      detail:
        visual.colors.length > 0 ? (
          <Swatches colors={visual.colors} />
        ) : undefined,
      body: <BrandLook visual={visual} />,
    });
  }
  const today = brain.marketingToday;
  if (today) {
    const names = (today.channels ?? []).map((channel) => {
      const key = channelKey(channel.name.toLowerCase().replace(/\s+/g, ""));
      return key ? channelLabel(key) : channel.name;
    });
    tiles.push({
      id: "marketing",
      label: "Marketing today",
      value:
        names.length === 0
          ? "Not much yet"
          : names.length > 3
            ? `${names.length} channels`
            : joinNames(names),
      detail: short(firstSentence(today.summary)),
      section: "marketing",
      body: <MarketingToday today={today} />,
    });
  }
  const rivals = [...brain.competitors, ...(brain.alternatives ?? [])];
  if (rivals.length > 0) {
    tiles.push({
      id: "competitors",
      label: "Competitors",
      value: `${rivals.length} compared`,
      detail: short(rivals.map((rival) => rival.name).join(", ")),
      section: "competition",
      body: (
        <>
          {brain.reveal?.map ? (
            <MarketMap map={brain.reveal.map} companies={rivals} />
          ) : null}
          {media && media.competitors.length > 0 ? (
            <CompetitorCards brain={brain} media={media} />
          ) : (
            <ul className="ob-list">
              {rivals.map((rival) => (
                <li key={rival.name}>
                  {rival.url ? (
                    <a href={rival.url} target="_blank" rel="noreferrer">
                      {rival.name}
                    </a>
                  ) : (
                    rival.name
                  )}
                  {rival.note ? ` · ${rival.note}` : ""}
                </li>
              ))}
            </ul>
          )}
          <RivalFacts competitors={brain.competitors} />
        </>
      ),
    });
  }
  // Research only finds profiles the site links to; an account the owner
  // connected is one too, even when the site never mentions it.
  const found = new Set(
    brain.channels.map(
      (channel) =>
        channelKey(channel.name.toLowerCase().replace(/\s+/g, "")) ??
        channel.name.toLowerCase(),
    ),
  );
  const posting = connected.filter(
    (account) => !found.has(account.provider.toLowerCase()),
  );
  const social = [...found].some(isSocialProvider) || posting.length > 0;
  if (brain.channels.length > 0 || posting.length > 0) {
    const names = [
      ...brain.channels.map((channel) => channel.name),
      ...posting.map((account) => channelLabel(account.provider.toLowerCase())),
    ];
    tiles.push({
      id: "profiles",
      label: "Profiles",
      value: `${names.length} ${names.length === 1 ? "profile" : "profiles"}`,
      detail: short(
        social
          ? names.join(", ")
          : `${names.join(", ")}. No social profile is linked on your site.`,
      ),
      body: (
        <>
          {posting.length > 0 ? (
            <p className="note">
              Connected for posting:{" "}
              {posting
                .map(
                  (account) =>
                    `${channelLabel(account.provider.toLowerCase())}${account.handle ? ` (${account.handle})` : ""}`,
                )
                .join(", ")}
              .
            </p>
          ) : null}
          {social ? null : (
            <p className="note">
              Your site links to no social profile, so I found none. Add yours
              below so I know where you already post.
            </p>
          )}
          <Accounts
            brain={brain}
            onSave={(next) => onSave(next, "marketing", "profiles")}
          />
        </>
      ),
    });
  }
  return tiles;
}

interface BrandStepProps {
  overview: CmoOverview;
  messages: CusoMessage[];
  /** Sends what is off to Cuso in the chat; used when there is no onFix. */
  onCorrect: (text: string) => Promise<void>;
  /**
   * Hiring: Cuso writes the plan while the founder reads, so a correction or
   * an edit is a fix on its section, which Core runs after his current turn
   * and fits the plan to. Core's refusal, or null.
   */
  onFix?: (section: BrandSectionKey, note: string) => Promise<string | null>;
  onSave: (brain: BrandBrain) => Promise<void>;
  /** Approves the Brand Brain and asks for the plan; a refusal comes back as text. Without it the step only shows the Brand Brain. */
  onApprove?: () => Promise<string | null>;
  /** Without it the open questions are not asked here. */
  onAnswer?: (
    questionId: string,
    answer: Answer,
    note?: string,
  ) => Promise<void>;
  /** Set when the founder opened this step again: leads on to where they were. */
  ahead?: { label: string; onClick: () => void };
  /** The top-up checkout; left out or null when this Cuso may not top up. */
  topUp?: StartTopUp | null;
  /** The plan checkout, set when Cuso is paused without a CMO plan. */
  subscribe?: StartTopUp | null;
  /** Continues without a subscription, for a tester Core allows it. */
  skip?: SkipSubscription | null;
  /** False in the app, whose page leads itself and shows Cuso in the sidebar. */
  withLead?: boolean;
}

interface PendingTileFix {
  section: BrandSectionKey;
  note: string;
  /** Snapshot of the section's fix before this submission (null when none existed). */
  priorAt: string | null;
  priorNote: string | null;
  priorFixed: boolean | null;
}

const PENDING_TILES_STORAGE_PREFIX = "cmo:brand-pending-fixes:";
const pendingTileListeners = new Set<() => void>();

function pendingTilesStorageKey(projectId: string): string {
  return `${PENDING_TILES_STORAGE_PREFIX}${projectId}`;
}

function subscribePendingTiles(listener: () => void): () => void {
  pendingTileListeners.add(listener);
  return () => {
    pendingTileListeners.delete(listener);
  };
}

function readPendingTilesRaw(projectId: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(pendingTilesStorageKey(projectId));
  } catch {
    return null;
  }
}

function writePendingTiles(
  projectId: string,
  entries: Record<string, PendingTileFix>,
): void {
  if (typeof window === "undefined") return;
  try {
    const key = pendingTilesStorageKey(projectId);
    if (Object.keys(entries).length === 0) {
      window.sessionStorage.removeItem(key);
    } else {
      window.sessionStorage.setItem(key, JSON.stringify(entries));
    }
  } catch {
    // Private browsing or disabled storage: in-memory state still tracks this session.
  }
  for (const listener of pendingTileListeners) listener();
}

function isPendingTileActive(
  entry: PendingTileFix,
  profile: BrandProfile,
): boolean {
  const fix = profile[entry.section]?.fix;
  if (!fix) return entry.priorAt === null;
  if (!fix.fixed) {
    if (fix.note.includes(entry.note)) return true;
    return (
      fix.at === entry.priorAt &&
      fix.note === entry.priorNote &&
      fix.fixed === entry.priorFixed
    );
  }
  return (
    fix.at === entry.priorAt &&
    fix.note === entry.priorNote &&
    fix.fixed === entry.priorFixed
  );
}

function parsePersistedPendingTiles(
  raw: string | null,
  profile: BrandProfile,
): Record<string, PendingTileFix> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const active: Record<string, PendingTileFix> = {};
    for (const [tileId, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object") continue;
      const candidate = value as Partial<PendingTileFix>;
      if (
        typeof candidate.section !== "string" ||
        !(candidate.section in BRAND_SECTIONS) ||
        typeof candidate.note !== "string" ||
        !candidate.note
      ) {
        continue;
      }
      const section = candidate.section as BrandSectionKey;
      const fix = profile[section]?.fix;
      // Only rehydrate associations whose note is still open on Core, so a
      // resolved fix never resurrects a badge on an old tile.
      if (fix && !fix.fixed && fix.note.includes(candidate.note)) {
        active[tileId] = {
          section,
          note: candidate.note,
          priorAt: null,
          priorNote: null,
          priorFixed: null,
        };
      }
    }
    return active;
  } catch {
    return {};
  }
}

/** What Cuso learned, as the founder's brand: a promise, six tiles, a side panel. */
export function BrandStep({
  overview,
  messages,
  onCorrect,
  onFix,
  onSave,
  onApprove,
  onAnswer,
  ahead,
  topUp = null,
  subscribe = null,
  skip = null,
  withLead = true,
}: BrandStepProps) {
  const brain = overview.brandBrain as BrandBrain;
  const profile = brandProfile(brain);
  const site = hostOf(overview.websiteUrl);
  const [open, setOpen] = useState<string | null>(null);
  // Tiles without a dedicated BrandSectionKey (Your look, Profiles) queue fixes
  // under "marketing"; associate each note with its originating tile across
  // drawer toggles and page refreshes, and retire it as soon as it resolves.
  const [pendingState, setPendingState] = useState<{
    projectId: string;
    entries: Record<string, PendingTileFix>;
  }>(() => ({ projectId: overview.projectId, entries: {} }));
  const persistedRaw = useSyncExternalStore(
    subscribePendingTiles,
    () => readPendingTilesRaw(overview.projectId),
    () => null,
  );
  const optimisticSource =
    pendingState.projectId === overview.projectId ? pendingState.entries : {};
  const activeOptimistic: Record<string, PendingTileFix> = {};
  let pendingChanged = pendingState.projectId !== overview.projectId;
  for (const [tileId, entry] of Object.entries(optimisticSource)) {
    if (isPendingTileActive(entry, profile)) {
      activeOptimistic[tileId] = entry;
    } else {
      pendingChanged = true;
    }
  }
  if (pendingChanged) {
    setPendingState({
      projectId: overview.projectId,
      entries: activeOptimistic,
    });
  }
  const activePendingTiles: Record<string, PendingTileFix> = {
    ...parsePersistedPendingTiles(persistedRaw, profile),
    ...activeOptimistic,
  };
  const [sent, setSent] = useState<{
    text: string;
    /** Cuso's last message when it was sent; a new one is his answer. */
    after: string | null;
  } | null>(null);
  const [approving, startApproving] = useTransition();
  const [refusal, setRefusal] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const lastWord = [...messages].reverse().find((message) => message.fromCuso);
  // A correction is applied once Cuso answers after it; until then the
  // founder sees what they asked for and that he is on it.
  const answered =
    sent !== null && lastWord !== undefined && lastWord.id !== sent.after;
  // A turn that ended without a reply, or never answered, must not lock the
  // founder in: after a grace period the change counts as not done.
  // Each send is a new object, so a new send starts fresh.
  const [staleSent, setStaleSent] = useState<typeof sent>(null);
  const stale = sent !== null && staleSent === sent;
  const idle = overview.botStatus !== "RUNNING";
  useTimeout(
    () => setStaleSent(sent),
    sent !== null && !answered ? (idle ? 30_000 : 240_000) : null,
    sent,
  );
  // With onFix the overview says when a fix runs; the chat's reply never has to.
  const fixing = onFix
    ? overview.botStatus === "RUNNING" && overview.work?.change === "fix"
    : sent !== null && !answered && !stale;
  // Right after research Cuso is still wrapping up his turn for a few seconds.
  // The plan he starts next runs for minutes and never holds the founder.
  const finishing =
    !fixing &&
    !stale &&
    overview.botStatus === "RUNNING" &&
    overview.work?.kind !== "strategy";

  function recordPendingTile(
    tileId: string,
    targetSection: BrandSectionKey,
    note: string,
  ) {
    const existing = profile[targetSection]?.fix;
    const next: Record<string, PendingTileFix> = {
      ...activePendingTiles,
      [tileId]: {
        section: targetSection,
        note,
        priorAt: existing?.at ?? null,
        priorNote: existing?.note ?? null,
        priorFixed: existing?.fixed ?? null,
      },
    };
    setPendingState({ projectId: overview.projectId, entries: next });
    writePendingTiles(overview.projectId, next);
  }

  function hasPendingTileFix(tileId: string): boolean {
    return Boolean(activePendingTiles[tileId]);
  }

  /** A correction in the founder's words, about one section when it has one. */
  async function correct(tile: TileData, text: string): Promise<string | null> {
    // Tiles without a dedicated section (Your look, Profiles) queue under marketing.
    const targetSection: BrandSectionKey = tile.section ?? "marketing";
    if (onFix) {
      const refused = await onFix(targetSection, text);
      setRefusal(refused);
      if (!refused) recordPendingTile(tile.id, targetSection, text);
      return refused;
    }
    await ask(text);
    return null;
  }

  /** An edit is saved at once; Cuso brings the summary and the plan in line. */
  async function edit(
    next: BrandBrain,
    section: BrandSectionKey,
    tileId?: string,
  ) {
    await onSave(next);
    if (onFix) {
      const note = `I edited the ${BRAND_SECTIONS[section].title} section myself. Keep my words, and bring the summary and the strategy in line with it.`;
      const refused = await onFix(section, note);
      setRefusal(refused);
      if (!refused && tileId) recordPendingTile(tileId, section, note);
    }
  }

  async function ask(text: string) {
    setSent({ text, after: lastWord?.id ?? null });
    try {
      await onCorrect(text);
    } catch (error) {
      setSent(null);
      throw error;
    }
  }

  const tiles = brandTiles(
    brain,
    edit,
    overview.brandMedia,
    overview.brandVisual,
    overview.channels,
  );
  const claimedFallbackSections = new Set<BrandSectionKey>(
    tiles
      .filter((tile) => !tile.section && hasPendingTileFix(tile.id))
      .flatMap((tile) => {
        const entry = activePendingTiles[tile.id];
        return entry ? [entry.section] : [];
      }),
  );
  const orphanMarketingFix =
    fixPending(profile.marketing) &&
    !tiles.some((tile) => tile.section === "marketing") &&
    !claimedFallbackSections.has("marketing");
  const orphanMarketingOwner =
    tiles.find((tile) => tile.id === "profiles")?.id ??
    tiles.find((tile) => tile.id === "look")?.id ??
    null;
  const tilePending = (tile: TileData): boolean => {
    if (hasPendingTileFix(tile.id)) return true;
    if (!tile.section) {
      return orphanMarketingFix && tile.id === orphanMarketingOwner;
    }
    return (
      fixPending(profile[tile.section]) &&
      !claimedFallbackSections.has(tile.section)
    );
  };
  const shown = tiles.find((tile) => tile.id === open);
  const section = shown?.section ? profile[shown.section] : undefined;
  const waiting = Boolean(onFix && shown && tilePending(shown));

  const [shownQuestions, answer] = useAnswers(
    brain.questions ?? [],
    onAnswer ?? (async () => {}),
  );
  const questions = onAnswer ? shownQuestions : [];
  const left = questions.filter((question) => !question.answer);
  const openQuestion = questions.findIndex((question) => !question.answer);
  const current = questions[openQuestion];
  // A no waits for Cuso to rewrite its section; opened again after the plan,
  // the founder sends him to fix it instead of moving on.
  const corrections = questions.filter(
    (question) => question.answer === "no" && question.corrected === false,
  ).length;
  const lead = corrections > 0 ? undefined : ahead;
  const insights = brain.reveal?.insights ?? [];
  const busy = approving || fixing || finishing;

  return (
    <section className="ob-brand">
      {withLead ? (
        <div className="ob-lead">
          <CusoScene
            scene="brand"
            now={fixing ? "Updating your Brand Brain" : null}
          />
          <h1 className="ob-h1">Here's {site} as I see it.</h1>
          <p className="muted">Tap any line to see the source or fix it.</p>
        </div>
      ) : null}
      {refusal ? (
        <Refusal
          text={refusal}
          topUp={topUp}
          subscribe={subscribe}
          skip={skip}
        />
      ) : null}

      <div className="ob-brand-panel">
        <div className="ob-brand-main">
          <div className="ob-hero-row">
            <PromiseCard
              overview={overview}
              brain={brain}
              site={site}
              onSave={(next) => edit(next, "positioning")}
            />
          </div>

          {left.length > 0 ? (
            <div className="card ob-left">
              <p>
                {left.length} {left.length === 1 ? "question" : "questions"}{" "}
                left
              </p>
              <button
                type="button"
                className="button button-ghost button-small"
                onClick={() => setAsking(!asking)}
              >
                {asking ? "Hide them" : "Answer them"}
              </button>
            </div>
          ) : null}
          {asking && current ? (
            <QuestionCard
              key={current.id}
              topic={BRAND_SECTIONS[current.section].title}
              question={current}
              index={openQuestion}
              answered={questions.map((question) => Boolean(question.answer))}
              onAnswer={(value, note) => answer(current.id, value, note)}
            />
          ) : null}

          <div className="ob-tiles">
            {tiles.map((tile) => {
              const pending = tilePending(tile);
              return (
                <Tile
                  key={tile.id}
                  label={tile.label}
                  value={tile.value}
                  detail={tile.detail}
                  pending={pending}
                  source={
                    pending
                      ? `Your fix is waiting for ${AGENT_NAME}`
                      : `Source: ${sourceHost(tileSource(tile, profile, overview.websiteUrl))}`
                  }
                  open={open === tile.id}
                  onToggle={() => setOpen(open === tile.id ? null : tile.id)}
                />
              );
            })}
          </div>

          {insights.length > 0 ? (
            <details className="ob-fold ob-noticed">
              <summary>
                <h2>What I noticed</h2>
                <span className="ob-small num">
                  {Math.min(insights.length, MAX_INSIGHTS)}
                </span>
              </summary>
              <ol>
                {insights.slice(0, MAX_INSIGHTS).map((insight) => (
                  <li key={insight.title}>
                    <b>{insight.title}</b>
                    <span>{insight.detail}</span>
                  </li>
                ))}
              </ol>
            </details>
          ) : null}

          {overview.brandMedia && siteFinds(overview.brandMedia) > 0 ? (
            <details className="ob-fold ob-found">
              <summary>
                <h2>What I found on your site</h2>
                <span className="ob-small num">
                  {siteFinds(overview.brandMedia)}
                </span>
              </summary>
              <SiteGallery media={overview.brandMedia} />
            </details>
          ) : null}
        </div>

        {shown ? (
          <SidePanel
            title={shown.label}
            onClose={() => setOpen(null)}
            source={`Source: ${sourceHost(tileSource(shown, profile, overview.websiteUrl))}`}
            sourceUrl={tileSource(shown, profile, overview.websiteUrl)}
          >
            <TileDetail
              key={shown.id}
              section={section}
              body={shown.body}
              onSave={
                shown.section
                  ? async (next) => {
                      if (!shown.section) return;
                      const changed = {
                        ...brain,
                        profile: { ...profile, [shown.section]: next },
                      };
                      if (onFix) return edit(changed, shown.section);
                      await onSave(changed);
                      // The summary comes from Cuso, so he brings it in line.
                      await ask(
                        `I corrected the ${BRAND_SECTIONS[shown.section].title} research in my Brand Brain. Update the summary to match it.`,
                      );
                    }
                  : undefined
              }
            />
            <div className="ob-ask-field">
              <label htmlFor="ob-tell">Tell {AGENT_NAME} what's off</label>
              <AskForm
                key={shown.id}
                inputId="ob-tell"
                cta="Send"
                placeholder="Say what to fix"
                sentNote={
                  // The note below already says how long it waits.
                  fixWaitNote(overview).startsWith(`${AGENT_NAME} is writing`)
                    ? "Sent."
                    : undefined
                }
                onAsk={(text) => correct(shown, text)}
              />
            </div>
            {waiting ? (
              <p className="note" aria-live="polite">
                {fixing
                  ? `${AGENT_NAME} is fixing this now.`
                  : fixWaitNote(overview)}
              </p>
            ) : null}
            {sent && answered && lastWord ? (
              <p className="note" aria-live="polite">
                {AGENT_NAME}: {lastWord.content}
              </p>
            ) : null}
          </SidePanel>
        ) : null}
      </div>
      <div className="ob-bar">
        {lead ? (
          <button type="button" className="button" onClick={lead.onClick}>
            Continue to {lead.label}
            <ArrowRight size={16} aria-hidden="true" />
          </button>
        ) : onApprove ? (
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() =>
              startApproving(async () => {
                try {
                  setRefusal(await onApprove());
                } catch {
                  setRefusal("That didn't go through. Try again in a moment.");
                }
              })
            }
          >
            {approving ? (
              "Starting…"
            ) : fixing || finishing ? (
              <>
                <Loader2 size={16} className="spin" aria-hidden="true" />
                {fixing ? `${AGENT_NAME} is updating` : "Finishing up"}
              </>
            ) : (
              <>
                Looks like us
                <ArrowRight size={16} aria-hidden="true" />
              </>
            )}
          </button>
        ) : null}
        {fixing ? (
          <p className="ob-small muted">
            Updating your Brand Brain. About half a minute.
          </p>
        ) : stale && !answered ? (
          <p className="ob-small muted">
            That change didn't come through. Ask again, or approve this version.
          </p>
        ) : null}
      </div>
    </section>
  );
}

interface TileDetailProps {
  section: BrandSection | undefined;
  /** What the Brand Brain's own fields show, such as the offers or the voice. */
  body: ReactNode;
  /** Saves the owner's edit of the section; unset where it has none. */
  onSave: ((section: BrandSection) => Promise<void>) | undefined;
}

/** One short summary, the Brand Brain's own fields, then the findings in rows. */
function TileDetail({ section, body, onSave }: TileDetailProps) {
  const [editing, setEditing] = useState(false);
  if (editing && section && onSave) {
    return (
      <SectionEditor
        section={section}
        onCancel={() => setEditing(false)}
        onSave={async (next) => {
          await onSave(next);
          setEditing(false);
        }}
      />
    );
  }
  return (
    <>
      {section ? (
        <p className="ob-side-summary">
          {section.headline ?? clip(section.answer, 140)}
        </p>
      ) : null}
      {body}
      {section && section.findings.length > 0 ? (
        <ul className="ob-findings">
          {section.findings.map((finding) => (
            <li key={finding.point}>
              <span>{finding.point}</span>
              <span className="ob-tile-source">
                {EVIDENCE_LABELS[finding.evidence]}
                {finding.sourceUrl ? (
                  <>
                    {" · "}
                    <a
                      href={finding.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {sourceHost(finding.sourceUrl)}
                    </a>
                  </>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {section && onSave ? (
        <button
          type="button"
          className="button button-secondary button-small ob-edit"
          onClick={() => setEditing(true)}
        >
          Edit
        </button>
      ) : null}
    </>
  );
}

/** Where a tile's facts come from: its section's first sourced finding, else the site. */
export function tileSource(
  tile: TileData,
  profile: ReturnType<typeof brandProfile>,
  fallback: string,
): string {
  const section = tile.section ? profile[tile.section] : undefined;
  return (
    section?.findings?.find((finding) => finding.sourceUrl)?.sourceUrl ??
    fallback
  );
}

interface PromiseCardProps {
  overview: CmoOverview;
  brain: BrandBrain;
  site: string;
  onSave: (brain: BrandBrain) => Promise<void>;
}

/** The promise in one line, as Cuso read it, with the owner's edit. */
function PromiseCard({ overview, brain, site, onSave }: PromiseCardProps) {
  const reveal = brain.reveal;
  const statement = reveal?.positioning ?? firstSentence(brain.summary);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(statement);
  const [failed, setFailed] = useState(false);
  return (
    <div className="card ob-promise">
      <BusinessMark overview={overview} size={40} wide />
      <div className="ob-promise-head">
        <h2>Your promise, in one line</h2>
        {editing ? null : (
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={() => {
              setText(statement);
              setEditing(true);
            }}
          >
            Edit
          </button>
        )}
      </div>
      {editing ? (
        <form
          className="ob-promise-form"
          action={async () => {
            const next = text.trim();
            if (!next) return;
            setFailed(false);
            try {
              await onSave(
                reveal?.positioning
                  ? { ...brain, reveal: { ...reveal, positioning: next } }
                  : { ...brain, summary: next },
              );
              setEditing(false);
            } catch {
              setFailed(true);
            }
          }}
        >
          <textarea
            className="ob-textarea"
            rows={2}
            value={text}
            onChange={(event) => setText(event.target.value)}
            aria-label="Your promise, in one line"
          />
          <div className="ob-promise-actions">
            <SubmitButton className="button button-small">Save</SubmitButton>
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => setEditing(false)}
            >
              Cancel
            </button>
          </div>
          {failed ? (
            <p className="alert" role="alert">
              That didn't save. Try again.
            </p>
          ) : null}
        </form>
      ) : (
        <p className="ob-statement">{statement}</p>
      )}
      {/* Once the owner rewrote it, the line is theirs, not the site's. */}
      {brain.promiseByOwner ? null : (
        <p className="ob-tile-source">Source: {site}</p>
      )}
    </div>
  );
}
