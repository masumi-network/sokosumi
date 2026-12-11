import type {
  CmoNewsletterImportResponse,
  CmoNewsletterState,
  CreateCmoNewsletterIssueRequest,
  NewsletterContent,
  PutCmoNewsletterRequest,
  SendCmoNewsletterIssueRequest,
  UpdateCmoNewsletterIssueRequest,
} from "@sokosumi/core-client";
import type { PageLeadText } from "./page-lead";

export type NewsletterConsent = "ASK" | "CONFIRMED";

export interface NewsletterMutationResult {
  state: CmoNewsletterState | null;
  error: string | null;
}

export interface NewsletterImportMutationResult {
  result: CmoNewsletterImportResponse["result"] | null;
  state: CmoNewsletterState | null;
  error: string | null;
}

export interface NewsletterTestSendResult {
  sentTo: string | null;
  error: string | null;
}

export interface NewsletterActions {
  loadNewsletter: () => Promise<CmoNewsletterState | null>;
  saveSettings: (
    input: PutCmoNewsletterRequest,
  ) => Promise<NewsletterMutationResult>;
  addSubscriber: (input: {
    email: string;
    name?: string | null;
    consent: NewsletterConsent;
  }) => Promise<NewsletterMutationResult>;
  importSubscribers: (input: {
    csv: string;
    consent: NewsletterConsent;
  }) => Promise<NewsletterImportMutationResult>;
  createIssue: (
    input: CreateCmoNewsletterIssueRequest,
  ) => Promise<NewsletterMutationResult>;
  updateIssue: (
    issueId: string,
    input: UpdateCmoNewsletterIssueRequest,
  ) => Promise<NewsletterMutationResult>;
  sendIssue: (
    issueId: string,
    input: SendCmoNewsletterIssueRequest,
  ) => Promise<NewsletterMutationResult>;
  sendTestIssue?: (issueId: string) => Promise<NewsletterTestSendResult>;
  cancelIssue: (
    issueId: string,
    revision: number,
  ) => Promise<NewsletterMutationResult>;
  setSendingDomain: (fromAddress: string) => Promise<NewsletterMutationResult>;
  verifySendingDomain: () => Promise<NewsletterMutationResult>;
}

/** Converts Core newsletter content blocks back into editable Markdown text. */
export function newsletterBlocksToMarkdown(blocks: NewsletterContent): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.type === "heading") {
      const prefix = block.level === 1 ? "# " : "## ";
      parts.push(`${prefix}${block.text}`);
    } else if (block.type === "text") {
      parts.push(block.text);
    } else if (block.type === "divider") {
      parts.push("---");
    } else if (block.type === "button") {
      parts.push(`[${block.label}](${block.url})`);
    } else if (block.type === "footer") {
      parts.push(block.text);
    }
  }
  return parts.join("\n\n").trim();
}

export function formatNewsletterRate(rate: number): string {
  return `${Math.round(Math.max(0, Math.min(1, rate)) * 100)}%`;
}

export function newsletterLead(data: CmoNewsletterState): PageLeadText {
  if (!data.newsletter) {
    return {
      kicker: "Newsletter",
      title: "Set up your newsletter.",
      line: "Add your sender details, bring your list, and send issues right from here.",
    };
  }
  const active = data.subscriberCounts.ACTIVE;
  const sent = data.issues.filter((issue) => issue.status === "SENT").length;
  const subLabel =
    active === 1
      ? "1 active subscriber"
      : `${active.toLocaleString("en-US")} active subscribers`;
  const sentLabel =
    sent === 0
      ? "No issues sent yet."
      : sent === 1
        ? "1 issue sent."
        : `${sent} issues sent.`;
  return {
    kicker: `Newsletter · ${data.newsletter.name}`,
    title: `${subLabel}.`,
    line: sentLabel,
  };
}
