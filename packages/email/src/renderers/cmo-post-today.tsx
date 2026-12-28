import { Link } from "react-email";

import { cmoStage } from "../components/cmo-shell.js";
import { createEmailTranslator } from "../i18n/translate.js";
import { renderCmoActionEmail } from "../templates/cmo-emails.js";
import type { CmoPostTodayEmailProps, RenderedEmail } from "../types.js";
import { buildGreeting, linkInstructions } from "./notification-shared.js";

const SCOPE = "cmo.postToday";

/** The morning list for an owner who posts by hand: today's posts, each with its network and time. */
export function renderCmoPostTodayEmail({
  actionUrl,
  businessName,
  locale,
  posts,
  recipientName,
  unsubscribeUrl,
}: CmoPostTodayEmailProps): Promise<RenderedEmail> {
  const { locale: lang, t } = createEmailTranslator(locale);
  const one = posts.length === 1;
  const values = { businessName, count: String(posts.length) };

  return renderCmoActionEmail({
    actionLabel: t(`${SCOPE}.button`),
    actionUrl,
    body: t(`${SCOPE}.body`, values),
    facts: posts.map((post) => ({
      label: `${post.network} · ${post.time}`,
      value: post.title,
    })),
    footer: (
      <>
        {t(`${SCOPE}.footer`, values)}{" "}
        <Link href={unsubscribeUrl} style={{ color: "inherit" }}>
          {t(`${SCOPE}.offLink`)}
        </Link>
      </>
    ),
    lang,
    greeting: buildGreeting(t, recipientName),
    linkInstructions: linkInstructions(t),
    preview: t(`${SCOPE}.preview`, values),
    stage: cmoStage(t, "postToday"),
    subject: t(`${SCOPE}.${one ? "subjectOne" : "subject"}`, values),
    title: t(`${SCOPE}.${one ? "titleOne" : "title"}`, values),
  });
}
