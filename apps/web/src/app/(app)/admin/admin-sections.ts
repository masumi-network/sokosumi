import {
  Activity,
  Award,
  Bot,
  BotMessageSquare,
  BrainCircuit,
  Building,
  Building2,
  CheckCheck,
  Clapperboard,
  Coins,
  FlaskConical,
  Inbox,
  LifeBuoy,
  ListTodo,
  type LucideIcon,
  MessagesSquare,
  Palette,
  PenLine,
  Receipt,
  Store,
  Ticket,
  TrendingUp,
  Users,
  WalletCards,
} from "lucide-react";

/** Operator-facing groups on the `/admin` overview hub. */
export type AdminSectionGroup =
  | "accounts"
  | "billing"
  | "catalog"
  | "operations"
  | "reference";

export interface AdminSection {
  /** Stable key used for the React key and i18n lookups. */
  key: string;
  href: string;
  Icon: LucideIcon;
  group: AdminSectionGroup;
}

/**
 * Display order of admin groups on the overview hub. Sections are rendered
 * under these headings in this order.
 */
export const ADMIN_SECTION_GROUPS: AdminSectionGroup[] = [
  "accounts",
  "billing",
  "catalog",
  "operations",
  "reference",
];

/**
 * Single source of truth for the admin tools surfaced on the `/admin` overview
 * hub. Add a new admin tool here (plus its `App.Admin.Overview.Sections.<key>`
 * translations) to have it appear on the hub. If you introduce a new
 * `AdminSectionGroup` value, also append it to `ADMIN_SECTION_GROUPS` or the
 * section will not render.
 */
export const ADMIN_SECTIONS: AdminSection[] = [
  {
    key: "users",
    href: "/admin/users",
    Icon: Users,
    group: "accounts",
  },
  {
    key: "organizations",
    href: "/admin/organizations",
    Icon: Building,
    group: "accounts",
  },
  {
    key: "invoices",
    href: "/admin/invoices",
    Icon: Coins,
    group: "billing",
  },
  {
    key: "freeCredits",
    href: "/admin/free-credits",
    Icon: LifeBuoy,
    group: "billing",
  },
  {
    key: "enterpriseContracts",
    href: "/admin/enterprise-contracts",
    Icon: Building2,
    group: "billing",
  },
  {
    key: "agents",
    href: "/admin/agents",
    Icon: Bot,
    group: "catalog",
  },
  {
    key: "coworkers",
    href: "/admin/coworkers",
    Icon: BotMessageSquare,
    group: "catalog",
  },
  {
    key: "vendors",
    href: "/admin/vendors",
    Icon: Store,
    group: "catalog",
  },
  {
    key: "seoAlerts",
    href: "/admin/seo-alerts",
    Icon: Activity,
    group: "operations",
  },
  {
    key: "seoImpact",
    href: "/admin/seo-impact",
    Icon: TrendingUp,
    group: "operations",
  },
  {
    key: "tasks",
    href: "/admin/tasks",
    Icon: ListTodo,
    group: "operations",
  },
  {
    key: "matchedChannels",
    href: "/admin/matched-channels",
    Icon: MessagesSquare,
    group: "operations",
  },
  {
    key: "mailboxes",
    href: "/admin/mailboxes",
    Icon: Inbox,
    group: "operations",
  },
  {
    key: "x402Payments",
    href: "/admin/x402-payments",
    Icon: WalletCards,
    group: "operations",
  },
  {
    key: "sokoBots",
    href: "/admin/soko-bots",
    Icon: BrainCircuit,
    group: "operations",
  },
  {
    key: "evals",
    href: "/admin/evals",
    Icon: FlaskConical,
    group: "operations",
  },
  {
    key: "adEvals",
    href: "/admin/ad-evals",
    Icon: FlaskConical,
    group: "operations",
  },
  {
    key: "cmoReview",
    href: "/admin/cmo-review",
    Icon: CheckCheck,
    group: "operations",
  },
  {
    key: "cmoSpend",
    href: "/admin/cmo-spend",
    Icon: Receipt,
    group: "operations",
  },
  {
    key: "cmoWaitlist",
    href: "/admin/cmo-waitlist",
    Icon: Ticket,
    group: "operations",
  },
  {
    key: "cmoVideoFormats",
    href: "/admin/cmo-video-formats",
    Icon: Clapperboard,
    group: "operations",
  },
  {
    key: "writingSkills",
    href: "/admin/writing-skills",
    Icon: PenLine,
    group: "operations",
  },
  {
    key: "badgeCampaigns",
    href: "/admin/badge-campaigns",
    Icon: Award,
    group: "operations",
  },
  {
    key: "designSystem",
    href: "/admin/design-system",
    Icon: Palette,
    group: "reference",
  },
];

export function getVisibleAdminSections(
  hasAdEvalsAccess: boolean,
): AdminSection[] {
  return ADMIN_SECTIONS.filter(
    (section) => section.key !== "adEvals" || hasAdEvalsAccess,
  );
}
