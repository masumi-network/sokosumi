import { cmoStage } from "../components/cmo-shell.js";
import { createEmailTranslator } from "../i18n/translate.js";
import { renderCmoActionEmail } from "../templates/cmo-emails.js";
import type { CmoApprovalRequestEmailProps, RenderedEmail } from "../types.js";
import { buildGreeting, linkInstructions } from "./notification-shared.js";

const SCOPE = "cmo.approvalRequest";

/** The owner's own copy of an approval link their agent asked for. */
export function renderCmoApprovalRequestEmail({
  actionUrl,
  businessName,
  expiresInMinutes,
  item,
  locale,
  recipientName,
}: CmoApprovalRequestEmailProps): Promise<RenderedEmail> {
  const { locale: lang, t } = createEmailTranslator(locale);
  const values = {
    businessName,
    item: t(`${SCOPE}.item.${item}`),
    minutes: String(expiresInMinutes),
  };

  return renderCmoActionEmail({
    actionLabel: t(`${SCOPE}.button`),
    actionUrl,
    body: t(`${SCOPE}.body`, values),
    footer: t(`${SCOPE}.footer`),
    greeting: buildGreeting(t, recipientName),
    lang,
    linkInstructions: linkInstructions(t),
    preview: t(`${SCOPE}.preview`),
    stage: cmoStage(t, "needsYou"),
    subject: t(`${SCOPE}.subject`, values),
    title: t(`${SCOPE}.title`),
  });
}
