import { CMO_PRODUCT_NAME, cmoStage } from "../components/cmo-shell.js";
import { createEmailTranslator } from "../i18n/translate.js";
import { renderActionEmail } from "../templates/action-email.js";
import { renderCmoCodeEmail } from "../templates/cmo-emails.js";
import { renderCodeEmail } from "../templates/code-email.js";
import type {
  ChatRoomInvitationEmailProps,
  EmailChangeRequestedEmailProps,
  EmailCodeEmailProps,
  OrganizationInvitationEmailProps,
  RenderedEmail,
  ResetPasswordEmailProps,
  VerificationEmailProps,
} from "../types.js";

type TranslateFn = ReturnType<typeof createEmailTranslator>["t"];

function formatGreeting(t: TranslateFn, key: string, name?: string): string {
  const trimmedName = name?.trim();

  if (trimmedName) {
    return t(key, { name: trimmedName });
  }

  return t(key, { name: "" }).trimEnd();
}

interface RenderAuthActionEmailOptions {
  actionUrl: string;
  actionLabel: string;
  body: string;
  footer: string;
  greeting?: string;
  lang: string;
  linkInstructions: string;
  subject: string;
  title: string;
}

function renderAuthActionEmail({
  actionUrl,
  actionLabel,
  body,
  footer,
  greeting,
  lang,
  linkInstructions,
  subject,
  title,
}: RenderAuthActionEmailOptions): Promise<RenderedEmail> {
  return renderActionEmail({
    actionLabel,
    actionUrl,
    body,
    footer,
    greeting: greeting ?? "",
    lang,
    linkInstructions,
    // Preheader is the body so the inbox list does not repeat the subject.
    preview: body,
    subject,
    title,
  });
}

export async function renderVerificationEmail({
  locale,
  name,
  verificationLink,
}: VerificationEmailProps): Promise<RenderedEmail> {
  const { locale: lang, t } = createEmailTranslator(locale);

  return renderAuthActionEmail({
    actionLabel: t("auth.verification.button"),
    body: t("auth.verification.message"),
    subject: t("auth.verification.subject"),
    title: t("auth.verification.title"),
    lang,
    actionUrl: verificationLink,
    footer: t("auth.verification.footer"),
    greeting: formatGreeting(t, "auth.verification.greeting", name),
    linkInstructions: t("auth.verification.linkInstructions"),
  });
}

export async function renderResetPasswordEmail({
  locale,
  name,
  resetLink,
}: ResetPasswordEmailProps): Promise<RenderedEmail> {
  const { locale: lang, t } = createEmailTranslator(locale);

  return renderAuthActionEmail({
    lang,
    actionUrl: resetLink,
    actionLabel: t("auth.resetPassword.button"),
    body: t("auth.resetPassword.message"),
    footer: t("auth.resetPassword.footer"),
    greeting: formatGreeting(t, "auth.resetPassword.greeting", name),
    linkInstructions: t("auth.resetPassword.linkInstructions"),
    subject: t("auth.resetPassword.subject"),
    title: t("auth.resetPassword.title"),
  });
}

export async function renderEmailChangeRequestedEmail({
  locale,
  name,
  resetLink,
}: EmailChangeRequestedEmailProps): Promise<RenderedEmail> {
  const { locale: lang, t } = createEmailTranslator(locale);

  return renderAuthActionEmail({
    lang,
    actionUrl: resetLink,
    actionLabel: t("auth.emailChangeRequested.button"),
    body: t("auth.emailChangeRequested.message"),
    footer: t("auth.emailChangeRequested.footer"),
    greeting: formatGreeting(t, "auth.emailChangeRequested.greeting", name),
    linkInstructions: t("auth.emailChangeRequested.linkInstructions"),
    subject: t("auth.emailChangeRequested.subject"),
    title: t("auth.emailChangeRequested.title"),
  });
}

export async function renderEmailCodeEmail({
  brand,
  code,
  expiresInMinutes,
  locale,
}: EmailCodeEmailProps): Promise<RenderedEmail> {
  const { locale: lang, t } = createEmailTranslator(locale);
  const product = brand === "cmo" ? CMO_PRODUCT_NAME : "Sokosumi";

  const email = {
    lang,
    body: t("auth.emailCode.message", { minutes: expiresInMinutes, product }),
    code,
    footer: t("auth.emailCode.footer"),
    greeting: t("auth.emailCode.greeting"),
    subject: t("auth.emailCode.subject", { code, product }),
    title: t("auth.emailCode.title", { product }),
  };

  return brand === "cmo"
    ? renderCmoCodeEmail({
        ...email,
        stage: cmoStage(t, "yourCode"),
      })
    : renderCodeEmail(email);
}

export async function renderOrganizationInvitationEmail({
  invitationLink,
  invitorUsername,
  locale,
  organizationName,
}: OrganizationInvitationEmailProps): Promise<RenderedEmail> {
  const { locale: lang, t } = createEmailTranslator(locale);

  return renderAuthActionEmail({
    lang,
    actionUrl: invitationLink,
    actionLabel: t("auth.invitation.button"),
    body: t("auth.invitation.message", { organizationName }),
    footer: t("auth.invitation.footer"),
    greeting: t("auth.invitation.greeting"),
    linkInstructions: t("auth.invitation.linkInstructions"),
    subject: t("auth.invitation.subject"),
    title: t("auth.invitation.title", { invitorUsername, organizationName }),
  });
}

export async function renderChatRoomInvitationEmail({
  channelName,
  invitationLink,
  invitorUsername,
  locale,
  organizationName,
}: ChatRoomInvitationEmailProps): Promise<RenderedEmail> {
  const { locale: lang, t } = createEmailTranslator(locale);

  return renderAuthActionEmail({
    lang,
    actionUrl: invitationLink,
    actionLabel: t("chat.invitation.button"),
    body: t("chat.invitation.message", {
      channelName,
      invitorUsername,
      organizationName,
    }),
    footer: t("chat.invitation.footer"),
    greeting: t("chat.invitation.greeting"),
    linkInstructions: t("chat.invitation.linkInstructions"),
    subject: t("chat.invitation.subject"),
    title: t("chat.invitation.title", { channelName, organizationName }),
  });
}
