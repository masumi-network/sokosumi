import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import type { CusoProjectSummary } from "../harness/format.js";

export type CmoMcpStage =
  | "awaiting_subscription"
  | "researching"
  | "brand_brain_ready"
  | "planning"
  | "strategy_ready"
  | "producing"
  | "active";

export type WizardStep =
  | "auth"
  | "hire"
  | "research"
  | "brand"
  | "planning"
  | "strategy"
  | "subscribe"
  | "launch"
  | "done";

export interface OnboardingWorkStep {
  label: string;
  status: string;
}

export interface OnboardingOverview {
  projectId: string;
  businessName: string;
  websiteUrl?: string | null;
  stage: CmoMcpStage;
  onboardingStep?: string | null;
  learning?: string | null;
  activity?: { label?: string | null; summary?: string | null } | null;
  work?: {
    kind?: string | null;
    change?: string | null;
    status?: string | null;
    sectionsSaved?: number | null;
    sectionsTotal?: number | null;
    recentSteps?: OnboardingWorkStep[];
  } | null;
  brandBrainConfirmed?: boolean;
  hasStrategy?: boolean;
  hasApprovedStrategy?: boolean;
  viewerCanApprove?: boolean;
  presenterSet?: boolean;
  subscriptionActive?: boolean;
  billing?: {
    tier?: string | null;
    interval?: string | null;
    status?: string | null;
    availableCredits?: number | null;
    hasTesterCredits?: boolean;
  } | null;
  production?: {
    state?: string | null;
    done?: number;
    total?: number;
    floor?: { promised: number; made: number } | null;
  } | null;
  activeChannels?: Array<{
    id: string;
    provider: string;
    handle?: string | null;
    displayName?: string | null;
  }>;
  waitingDraftCount?: number;
  nextAction?: string;
}

export interface BrandQuestion {
  id: string;
  question: string;
  section?: string | null;
  answer?: "yes" | "no" | "unsure" | null;
  note?: string | null;
}

export interface BrandBrainPayload {
  summary?: string | null;
  audience?: string[];
  voice?: {
    tone?: string | null;
    examples?: string[];
  } | null;
  products?: Array<{ name?: string; summary?: string }>;
  offers?: Array<{ name?: string; summary?: string }>;
  reveal?: {
    positioning?: string | null;
    headline?: string | null;
  } | null;
  questions?: BrandQuestion[];
}

export interface BrandBrainStatusResponse {
  projectId: string;
  businessName: string;
  websiteUrl?: string | null;
  confirmedAt?: string | null;
  brandBrain?: BrandBrainPayload | null;
}

export interface StrategyQuestion {
  id: string;
  question: string;
  answer?: "yes" | "no" | "unsure" | null;
  note?: string | null;
}

export interface StrategyPlanPayload {
  thesis?: string | null;
  summary?: string | null;
  goal?: string | null;
  northStar?: string | null;
  who?: {
    summary?: string | null;
    role?: string | null;
    pain?: string | null;
    trigger?: string | null;
    objections?: string[];
    segments?: string[];
  } | null;
  topicMix?: Array<{ topic: string; share: number }>;
  offer?: {
    headline?: string | null;
    summary?: string | null;
    path?: string[];
    siteFixes?: string[];
  } | null;
  funnel?: Array<{
    stage: string;
    goal?: string | null;
    target?: string | null;
    outcome?: string | null;
    channels?: string[];
  }>;
  channels?: Array<{
    channel: string;
    role?: string | null;
    tier?: string | null;
    cadence?: string | null;
    reason?: string | null;
    skipped?: boolean;
  }>;
  skippedChannels?: Array<{
    channel: string;
    reason?: string | null;
  }>;
  examples?: Array<{
    channel?: string | null;
    format?: string | null;
    hook?: string | null;
    title?: string | null;
  }>;
  tracking?: Array<{
    metric?: string | null;
    label?: string | null;
    target?: string | null;
    how?: string | null;
  }>;
  ads?: {
    monthlyBudget?: number | null;
    currency?: string | null;
    summary?: string | null;
  } | null;
  questions?: StrategyQuestion[];
  calendar?: Array<{
    id: string;
    channel?: string | null;
    title?: string | null;
    topic?: string | null;
    format?: string | null;
  }>;
  manualChannels?: string[];
  dismissedChannels?: string[];
}

export interface StrategyStatusResponse {
  projectId: string;
  businessName: string;
  viewerCanApprove?: boolean;
  strategyShort?: { planned: number; promised: number } | null;
  strategyCalendarIncomplete?: boolean;
  currentVersion?: {
    id: string;
    createdAt: string;
    approvedAt: string | null;
  } | null;
  strategy?: StrategyPlanPayload | null;
  approvedStrategyId?: string | null;
}

export interface ChannelsStatusResponse {
  projectId: string;
  businessName: string;
  channels?: Array<{
    id: string;
    provider: string;
    status: string;
    externalHandle?: string | null;
    displayName?: string | null;
  }>;
  manualChannels?: string[];
  dismissedChannels?: string[];
  presenterSet?: boolean;
  tiktokEnabled?: boolean;
}

export interface PlanCatalogEntry {
  tier: string;
  name: string;
  interval: "month" | "year";
  monthlyCredits?: number;
  credits?: number;
  priceAmount?: number;
  priceUsd?: number;
  currency?: string;
}

export interface OnboardingStatusPayload {
  authenticated: boolean;
  projectId: string | null;
  businessName: string | null;
  websiteUrl: string | null;
  stage: CmoMcpStage | null;
  wizardStep: WizardStep;
  progress: {
    brandBrainConfirmed: boolean;
    hasStrategy: boolean;
    hasApprovedStrategy: boolean;
    subscriptionActive: boolean;
    hasTesterCredits: boolean;
    presenterSet: boolean;
    connectedChannels: string[];
  };
  nextAction: string;
}

export function hasActiveBilling(
  overview: Pick<OnboardingOverview, "subscriptionActive" | "billing">,
): boolean {
  return Boolean(
    overview.subscriptionActive ||
      overview.billing?.status === "active" ||
      overview.billing?.hasTesterCredits,
  );
}

/**
 * Pure server-driven state machine mapping `(authenticated, cusos, overview)`
 * onto the exact onboarding wizard step. Keeps zero local step state so
 * Ctrl+C, switching machines, or hopping between web & CLI always resumes cleanly.
 */
export function deriveWizardStep(input: {
  authenticated: boolean;
  cusos: readonly CusoProjectSummary[];
  overview: OnboardingOverview | null;
  launchAcknowledged?: boolean;
}): WizardStep {
  if (!input.authenticated) return "auth";
  if (!input.overview) {
    return input.cusos.length === 0 ? "hire" : "hire";
  }

  const { overview } = input;
  const paid = hasActiveBilling(overview);

  switch (overview.stage) {
    case "awaiting_subscription":
      return "subscribe";
    case "researching":
      return "research";
    case "brand_brain_ready":
      return "brand";
    case "planning":
      return "planning";
    case "strategy_ready":
      return "strategy";
    case "producing":
    case "active": {
      if (!paid) return "subscribe";
      const connectedCount = overview.activeChannels?.length ?? 0;
      if (connectedCount === 0 && !input.launchAcknowledged) {
        return "launch";
      }
      return "done";
    }
  }
}

export function buildOnboardingStatusPayload(input: {
  authenticated: boolean;
  cusos: readonly CusoProjectSummary[];
  overview: OnboardingOverview | null;
}): OnboardingStatusPayload {
  const wizardStep = deriveWizardStep(input);
  const overview = input.overview;

  const defaultNextAction: Record<WizardStep, string> = {
    auth: "Run `cmo init` in an interactive terminal or `cmo login` to sign in.",
    hire: "Run `cmo init <website-url>` to hire Cuso for your website.",
    research:
      "Cuso is researching your website. Run `cmo init` to watch progress.",
    brand: "Review your Brand Brain and confirm to build your 4-week strategy.",
    planning: "Cuso is writing your 4-week marketing strategy.",
    strategy: "Review your 6-slide Strategy Deck and approve it in `cmo init`.",
    subscribe:
      "Choose a CMO.XYZ plan and complete Polar checkout in `cmo init`.",
    launch:
      "Connect social channels (or skip for 2 sample posts) in `cmo init`.",
    done: "Onboarding complete. Run `cmo` to work with Cuso.",
  };

  return {
    authenticated: input.authenticated,
    projectId: overview?.projectId ?? null,
    businessName: overview?.businessName ?? null,
    websiteUrl: overview?.websiteUrl ?? null,
    stage: overview?.stage ?? null,
    wizardStep,
    progress: {
      brandBrainConfirmed: Boolean(overview?.brandBrainConfirmed),
      hasStrategy: Boolean(overview?.hasStrategy),
      hasApprovedStrategy: Boolean(overview?.hasApprovedStrategy),
      subscriptionActive: Boolean(overview?.subscriptionActive),
      hasTesterCredits: Boolean(overview?.billing?.hasTesterCredits),
      presenterSet: Boolean(overview?.presenterSet),
      connectedChannels: (overview?.activeChannels ?? []).map(
        (ch) => ch.provider,
      ),
    },
    nextAction: overview?.nextAction ?? defaultNextAction[wizardStep],
  };
}

export function stepNumberForWizardStep(step: WizardStep): number {
  switch (step) {
    case "auth":
    case "hire":
      return 0;
    case "research":
      return 1;
    case "brand":
      return 2;
    case "planning":
    case "strategy":
      return 3;
    case "subscribe":
      return 4;
    case "launch":
    case "done":
      return 5;
  }
}

const SUPPORTED_SELFIE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp"]);
const MAX_SELFIE_BYTES = 3 * 1024 * 1024;

export async function readSelfiePhotoBase64(
  rawPath: string,
  cwd: string,
): Promise<{ absolutePath: string; base64: string; bytes: number }> {
  const absolutePath = resolve(cwd, rawPath.trim());
  const ext = extname(absolutePath).toLowerCase();
  if (!SUPPORTED_SELFIE_EXTENSIONS.has(ext)) {
    throw new Error(
      "Unsupported photo format. Choose a JPEG (.jpg/.jpeg), PNG (.png), or WebP (.webp) file.",
    );
  }
  const buf = await readFile(absolutePath);
  if (buf.byteLength === 0) {
    throw new Error("Photo file is empty.");
  }
  if (buf.byteLength > MAX_SELFIE_BYTES) {
    throw new Error("Choose a photo under 3 MB.");
  }
  return {
    absolutePath,
    base64: buf.toString("base64"),
    bytes: buf.byteLength,
  };
}
