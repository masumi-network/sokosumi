import { cmoStage } from "../components/cmo-shell.js";
import { createEmailTranslator } from "../i18n/translate.js";
import { renderCmoActionEmail } from "../templates/cmo-emails.js";
import type { CmoChangesLiveEmailProps, RenderedEmail } from "../types.js";
import { buildGreeting, linkInstructions } from "./notification-shared.js";

const SCOPE = "cmo.changesLive";

/** Tells the member who sent approved changes to their site builder that the weekly audit found them on the site. */
export function renderCmoChangesLiveEmail({
  actionUrl,
  businessName,
  builderName,
  changeCount,
  locale,
  recipientName,
}: CmoChangesLiveEmailProps): Promise<RenderedEmail> {
  const { locale: lang, t } = createEmailTranslator(locale);
  const one = changeCount === 1;
  const values = {
    businessName,
    builderName: builderName?.trim() || t(`${SCOPE}.builderFallback`),
    changeCount: String(changeCount),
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
    title: t(`${SCOPE}.${one ? "titleOne" : "title"}`, values),
  });
}
