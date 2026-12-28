import { cmoStage } from "../components/cmo-shell.js";
import { createEmailTranslator } from "../i18n/translate.js";
import { renderCmoActionEmail } from "../templates/cmo-emails.js";
import type { CmoSiteBuilderEmailProps, RenderedEmail } from "../types.js";
import { buildGreeting, linkInstructions } from "./notification-shared.js";

const SCOPE = "cmo.siteBuilder";

/** Tells who builds an owner's site that approved wording changes wait on a page; the changes themselves stay on that page. */
export function renderCmoSiteBuilderEmail({
  actionUrl,
  businessName,
  changeCount,
  locale,
  ownerName,
  recipientName,
}: CmoSiteBuilderEmailProps): Promise<RenderedEmail> {
  const { locale: lang, t } = createEmailTranslator(locale);
  const one = changeCount === 1;
  const values = {
    businessName,
    changeCount: String(changeCount),
    ownerName: ownerName?.trim() || t(`${SCOPE}.ownerFallback`),
  };

  return renderCmoActionEmail({
    actionLabel: t(`${SCOPE}.button`),
    actionUrl,
    body: t(`${SCOPE}.${one ? "bodyOne" : "body"}`, values),
    footer: t(`${SCOPE}.footer`, values),
    lang,
    greeting: buildGreeting(t, recipientName),
    linkInstructions: linkInstructions(t),
    preview: t(`${SCOPE}.preview`, values),
    stage: cmoStage(t, "siteChanges"),
    subject: t(`${SCOPE}.${one ? "subjectOne" : "subject"}`, values),
    title: t(`${SCOPE}.title`, values),
  });
}
