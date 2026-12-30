import type { CusoRecoveryStage } from "@sokosumi/utils";
export interface RenderedEmail {
  html: string;
  subject: string;
}

export interface LocalizedEmailProps {
  locale?: string;
}

export interface VerificationEmailProps extends LocalizedEmailProps {
  name: string;
  verificationLink: string;
}

export interface ResetPasswordEmailProps extends LocalizedEmailProps {
  name: string;
  resetLink: string;
}

export interface EmailChangeRequestedEmailProps extends LocalizedEmailProps {
  name: string;
  /** Where the reader asks for a password reset. */
  resetLink: string;
}

/** A product that signs people in through Sokosumi and mails under its own name. */
type EmailBrand = "cmo";

export interface EmailCodeEmailProps extends LocalizedEmailProps {
  code: string;
  expiresInMinutes: number;
  /** The product the code was asked for from, when it is not Sokosumi. */
  brand?: EmailBrand | undefined;
}

export interface OrganizationInvitationEmailProps extends LocalizedEmailProps {
  invitationLink: string;
  invitorUsername: string;
  organizationName: string;
}

export interface ChatRoomInvitationEmailProps extends LocalizedEmailProps {
  invitationLink: string;
  invitorUsername: string;
  organizationName: string;
  channelName: string;
}

export interface DataRoomInvitationEmailProps extends LocalizedEmailProps {
  invitationLink: string;
  invitorUsername: string;
  roomName: string;
}

export interface DataRoomCodeEmailProps extends LocalizedEmailProps {
  code: string;
  expiresInMinutes: number;
  roomName: string;
}

export interface DataRoomFirstVisitEmailProps extends LocalizedEmailProps {
  activityLink: string;
  roomName: string;
  /** Name and email, as the owner should read them. */
  visitor: string;
}

export interface JobFailureNotificationEmailProps extends LocalizedEmailProps {
  agentBlockchainIdentifier: string;
  agentId: string;
  agentName: string;
  agentStatus: null | string;
  isPreprodJob?: boolean;
  jobBlockchainIdentifier: null | string;
  jobId: string;
  network: string;
  onChainStatus: null | string;
  result: null | string;
  resultHash: null | string;
}

/** Same destination the in-app notification opens. Name optional. */
interface NotificationEmailProps extends LocalizedEmailProps {
  actionUrl: string;
  recipientName?: null | string;
  /** Notification settings page, linked from the footer note. */
  settingsUrl?: null | string;
}

interface QuotedChatMessage {
  messagePreview?: null | string;
}

export interface ChatMentionEmailProps
  extends NotificationEmailProps,
    QuotedChatMessage {
  authorName?: null | string;
  roomName?: null | string;
}

export interface ChatDirectMessageEmailProps
  extends NotificationEmailProps,
    QuotedChatMessage {
  authorName?: null | string;
}

/** Catalog keys for task attention; unknown keys must not reach the catalogs. */
export type TaskAttentionReason =
  | "approvalRequired"
  | "assigned"
  | "authenticationRequired"
  | "inputRequired"
  | "outOfCredits"
  | "participantAdded";

interface TaskEmailProps extends NotificationEmailProps {
  /** Whoever the task is waiting on the reader for, or who finished it. */
  coworkerName?: null | string;
  projectName?: null | string;
  taskName?: null | string;
}

/** A task that stopped for the reader, the moment it stopped. */
export interface TaskAttentionEmailProps extends TaskEmailProps {
  reason: TaskAttentionReason;
}

/** Catalog keys for task updates, plus `updated` as the fallback for unknown keys. */
export type TaskUpdateReason =
  | "failed"
  | "canceled"
  | "seoMonitorWorse"
  | "seoMonitorClicksDrop"
  | "updated";

/** A task changed without asking anything of the reader. */
export interface TaskUpdateEmailProps extends TaskEmailProps {
  reason: TaskUpdateReason;
  /** `seoMonitorWorse`: the host the monitor checks, and what got worse since the Run before. */
  site?: null | string;
  newFailures?: null | number;
  drops?: null | number;
  lostCitations?: null | number;
  /** `seoMonitorClicksDrop`: Search Console clicks in the earlier and in the current period. */
  clicksFrom?: null | number;
  clicksTo?: null | number;
}

export interface ProjectUpdateEmailProps extends NotificationEmailProps {
  projectName?: null | string;
  outcome: "closed" | "closeFailed";
}

/** A Mailbox thread a teammate assigned to the reader. Names nothing of the mail. */
export interface MailboxAssignedEmailProps extends NotificationEmailProps {
  assignedBy?: null | string;
  mailboxName?: null | string;
}

/** A task that finished. */
export interface TaskCompletedEmailProps extends TaskEmailProps {
  seoResult?: boolean;
}

/**
 * Unread messages wait in a room the reader is in.
 *
 * One unread message is shown the way a mention is: who wrote, and what they
 * wrote. Several are counted instead, because no one of them speaks for the
 * rest. `unreadCount` is how many the email stands for at the moment it is
 * handed to the sender, so an email that is rescheduled is rendered again.
 */
export interface ChatRoomMessageEmailProps extends NotificationEmailProps {
  authorName?: null | string;
  messagePreview?: null | string;
  roomName?: null | string;
  unreadCount?: null | number;
}

type AccessRequestKind = "coworker" | "vendor";

/** Someone asked for access to a workspace the reader manages. */
export interface AccessRequestEmailProps extends NotificationEmailProps {
  request: AccessRequestKind;
  requesterName?: null | string;
}

/**
 * How many rows a chat reminder speaks for, when it speaks for more than the
 * one it was written from.
 *
 * The reminder is one per room per day, so it can stand for several unread
 * rows. One of them is shown the way the event email showed it: who wrote,
 * and what they wrote. Several are counted instead, because no one of them
 * speaks for the rest.
 */
interface ChatFollowUpCount {
  unreadCount?: null | number;
}

/** The reminders, a day after the emails above went unread. */
export interface ChatMentionFollowUpEmailProps
  extends ChatMentionEmailProps,
    ChatFollowUpCount {}

export interface ChatDirectMessageFollowUpEmailProps
  extends ChatDirectMessageEmailProps,
    ChatFollowUpCount {}

export interface TaskFollowUpEmailProps extends TaskEmailProps {
  reason?: null | TaskAttentionReason;
}

/** A wallet that ran low. Stripe has no email for Sokosumi credits. */
export interface BillingLowBalanceEmailProps extends NotificationEmailProps {
  credits: number;
}

/**
 * A Cuso's Project credits ran low (SOKD-246); the action opens CMO. No
 * settings link: CMO has no switch for this email.
 */
export interface CusoLowCreditsEmailProps
  extends Omit<NotificationEmailProps, "settingsUrl"> {
  businessName: string;
  credits: number;
  cusoName: string;
  /** When his plan grants its next month; null when none is coming. */
  nextGrantAt: Date | null;
}

/** A Cuso finished generating the owner's month of posts; the action opens CMO Calendar. */
export interface CmoMonthReadyEmailProps {
  actionUrl: string;
  businessName: string;
  cusoName: string;
  locale: string;
  readyCount: number;
  recipientName?: null | string;
}

/** An owner approved changes to their site's wording; the action opens the page that lists them for who builds the site. */
export interface CmoSiteBuilderEmailProps {
  actionUrl: string;
  businessName: string;
  changeCount: number;
  locale: string;
  ownerName?: null | string;
  recipientName?: null | string;
}

/** An agent asked for something only a person may approve; the action opens the approval page. */
export interface CmoApprovalRequestEmailProps {
  actionUrl: string;
  businessName: string;
  expiresInMinutes: number;
  item:
    | "apply_ad_tuning"
    | "approve_draft"
    | "approve_strategy"
    | "resume_ad_campaign"
    | "send_newsletter_issue";
  locale: string;
  recipientName?: null | string;
}

/** The morning list for an owner who posts by hand; the action opens Today. */
export interface CmoPostTodayEmailProps {
  actionUrl: string;
  businessName: string;
  locale: string;
  /** Today's posts in time order: network name, local time and title. */
  posts: readonly { network: string; time: string; title: string }[];
  recipientName?: null | string;
  /** The page that turns these morning emails off. */
  unsubscribeUrl: string;
}

/** The weekly audit found approved changes on the site; the action opens the owner's SEO page. */
export interface CmoChangesLiveEmailProps {
  actionUrl: string;
  businessName: string;
  builderName?: null | string;
  changeCount: number;
  locale: string;
  recipientName?: null | string;
}

/** Payment failures stay in-app; Stripe already mailed those. */
export type BillingFollowUpReason = "lowBalance";

export interface BillingFollowUpEmailProps extends NotificationEmailProps {
  /** What was left when the balance ran low; only that reason reads it. */
  credits?: null | number;
  reason?: null | BillingFollowUpReason;
}

/** A reply of Cuso's that did not finish; the CMO chat shows the same words. */
export type CusoReplyFailure = "cancelled" | "failed" | "usageLimit";

/** Cuso's answer to a member's email, sent back in the same thread (SOKD-703). */
export type CusoReplyEmailProps = LocalizedEmailProps & {
  /** Where "Open in CMO.XYZ" leads: the Cuso's chat in the CMO app. */
  appUrl: string;
} & (
    | {
        /** Cuso's answer as Markdown, already without links into Sokosumi. */
        answer: string;
        failure?: undefined;
      }
    | { answer?: undefined; failure: CusoReplyFailure }
  );

/**
 * A reply Core sends without Cuso's turn (SOKD-704): which business an email
 * is about, or why Cuso did not act on it (ADR 0093 decisions 4, 5 and 7).
 */
export type CusoFixedReplyKind =
  | "chooseBusiness"
  | "inviteOnly"
  | "noCuso"
  | "unknownSender"
  | "unverifiedMail";

export type CusoFixedReplyEmailProps = LocalizedEmailProps & {
  /** The CMO app, the reply's one link. */
  appUrl: string;
} & (
    | {
        kind: "chooseBusiness";
        /** The member's businesses as the answer may name them, in order. */
        businesses: string[];
      }
    | { kind: Exclude<CusoFixedReplyKind, "chooseBusiness"> }
  );

/**
 * A "Needs you" ask Cuso emails a member who opted in (SOKD-706): his
 * strategy waits for approval, or posts he made wait for their OK.
 */
export type CusoAskEmailProps = LocalizedEmailProps & {
  /** The CMO page where the ask is done, the email's one link. */
  appUrl: string;
  /** The business's name, so a member with several Cusos knows which. */
  business: string;
} & ({ kind: "strategy" } | { kind: "drafts"; count: number });

/** Recovery email A: signed up for CMO, never hired (fixed text). */
export interface CmoSignupRecoveryEmailProps extends LocalizedEmailProps {
  /** The 1st (2 hours after sign-up) or the 2nd (3 days). */
  number: 1 | 2;
  /** The hire form in CMO, with its UTM tags. */
  buttonUrl: string;
  /** The page that turns the reminders off. */
  unsubscribeUrl: string;
}

/** A recovery email Cuso wrote (docs/features/cmo-recovery-emails.md). */
export interface CusoRecoveryEmailProps extends LocalizedEmailProps {
  /** Cuso's subject and body, checked by Core. */
  subject: string;
  body: string;
  /** The step that waits: Brand Brain (b), strategy (c), checkout (d), accounts (e) or CMO unopened (f). */
  stage: CusoRecoveryStage;
  /** The one button: that Cuso's step in CMO, with its UTM tags. */
  buttonUrl: string;
  /** The page that turns the reminders off. */
  unsubscribeUrl: string;
}

/**
 * A chat notification from a Cuso's shared room, as CMO sends it: one
 * message, or several unread with the latest shown.
 */
export interface CusoChatEmailProps extends LocalizedEmailProps {
  /** The Cuso's chat in the CMO app. */
  appUrl: string;
  /** The business's name, so a member with several Cusos knows which. */
  business: string;
  /** The newest message, or null when it was deleted and the room is counted. */
  latest: {
    authorName: null | string;
    byCuso: boolean;
    preview: null | string;
  } | null;
  recipientName?: null | string;
  /** A reply reaches Cuso: from his address, with the email channel on. */
  replies: boolean;
  /** Unread messages the email stands for; absent or one is one message. */
  unreadCount?: null | number;
}

/** An email has a text part beside its HTML. */
export interface RenderedEmailWithText extends RenderedEmail {
  text: string;
}

/** A reply's body: Resend writes its subject from the thread (ADR 0094). */
export interface RenderedReplyBody {
  html: string;
  text: string;
}
