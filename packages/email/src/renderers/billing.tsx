import { cmoStage } from "../components/cmo-shell.js";
import { createEmailTranslator } from "../i18n/translate.js";
import { renderActionEmail } from "../templates/action-email.js";
import { renderCmoActionEmail } from "../templates/cmo-emails.js";
import type {
  BillingLowBalanceEmailProps,
  CmoMonthReadyEmailProps,
  CusoLowCreditsEmailProps,
  RenderedEmail,
} from "../types.js";
import {
  buildGreeting,
  footerNote,
  linkInstructions,
} from "./notification-shared.js";

const BILLING_SCOPE = "notifications.billing";

export function renderLowBalanceEmail({
  actionUrl,
  credits,
  locale,
  recipientName,
  settingsUrl,
}: BillingLowBalanceEmailProps): Promise<RenderedEmail> {
  const { locale: lang, rich, t } = createEmailTranslator(locale);
  const values = { credits: String(credits) };
  const body = t(`${BILLING_SCOPE}.lowBalance.body`, values);

  return renderActionEmail({
    actionLabel: t(`${BILLING_SCOPE}.lowBalance.button`),
    actionUrl,
    body,
    footer: footerNote(rich, `${BILLING_SCOPE}.footer`, settingsUrl),
    lang,
    greeting: buildGreeting(t, recipientName),
    linkInstructions: linkInstructions(t),
    preview: t(`${BILLING_SCOPE}.lowBalance.preview`, values),
    subject: t(`${BILLING_SCOPE}.lowBalance.subject`, values),
    title: t(`${BILLING_SCOPE}.lowBalance.title`),
  });
}

/** A Cuso's Project credits ran low: names him, what is left and his next grant. */
export function renderCusoLowCreditsEmail({
  actionUrl,
  businessName,
  credits,
  cusoName,
  locale,
  nextGrantAt,
  recipientName,
}: CusoLowCreditsEmailProps): Promise<RenderedEmail> {
  const { locale: lang, t } = createEmailTranslator(locale);
  const scope = `${BILLING_SCOPE}.cusoLowCredits`;
  const values = { businessName, credits: String(credits), cusoName };
  const facts = [{ label: t(`${scope}.creditsLeft`), value: String(credits) }];

  if (nextGrantAt) {
    facts.push({
      label: t(`${scope}.nextPlanCredits`),
      value: new Intl.DateTimeFormat(lang, {
        dateStyle: "long",
        timeZone: "UTC",
      }).format(nextGrantAt),
    });
  }

  return renderCmoActionEmail({
    actionLabel: t(`${scope}.button`),
    actionUrl,
    body: t(`${scope}.body`, values),
    facts,
    footer: t(`${scope}.footer`, values),
    lang,
    greeting: buildGreeting(t, recipientName),
    linkInstructions: linkInstructions(t),
    preview: t(`${scope}.preview`, values),
    stage: cmoStage(t, "needsYou"),
    subject: t(`${scope}.subject`, values),
    title: t(`${scope}.title`),
  });
}

/** A Cuso finished generating the owner's month of posts: links straight to CMO Calendar. */
export function renderCmoMonthReadyEmail({
  actionUrl,
  businessName,
  cusoName,
  locale,
  readyCount,
  recipientName,
}: CmoMonthReadyEmailProps): Promise<RenderedEmail> {
  const { locale: lang, t } = createEmailTranslator(locale);
  const scope = `${BILLING_SCOPE}.cmoMonthReady`;
  const values = {
    businessName,
    cusoName,
    readyCount: String(readyCount),
  };

  return renderCmoActionEmail({
    actionLabel: t(`${scope}.button`),
    actionUrl,
    body: t(`${scope}.body`, values),
    footer: t(`${scope}.footer`, values),
    lang,
    greeting: buildGreeting(t, recipientName),
    linkInstructions: linkInstructions(t),
    preview: t(`${scope}.preview`, values),
    stage: cmoStage(t, "monthReady"),
    subject: t(`${scope}.subject`, values),
    title: t(`${scope}.title`),
  });
}
