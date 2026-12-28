import { render, toPlainText } from "@react-email/render";

import { CmoButton, CmoText } from "../components/cmo-blocks.js";
import { CmoShell, cmoStage } from "../components/cmo-shell.js";
import { createEmailTranslator } from "../i18n/translate.js";
import { toSingleLineSubject } from "../subject-line.js";
import type { CusoAskEmailProps, RenderedEmailWithText } from "../types.js";

const SCOPE = "cusoAsk";

/**
 * A "Needs you" ask Cuso sends a member who turned his asks by email on
 * (SOKD-706). It starts an Email thread: a reply goes to Cuso like any email
 * to him. It is from CMO.XYZ: nothing in it names or links Sokosumi, and its
 * one link is the app page where the ask is done (the footer's cmo.xyz aside).
 */
export async function renderCusoAskEmail(
  props: CusoAskEmailProps,
): Promise<RenderedEmailWithText> {
  const { locale: lang, t } = createEmailTranslator(props.locale);
  const business = toSingleLineSubject(props.business);
  const key = `${SCOPE}.${props.kind}`;
  const params = {
    business,
    count: props.kind === "drafts" ? props.count : 0,
  };
  const subject = toSingleLineSubject(t(`${key}.subject`, params));
  const body = t(`${key}.body`, params);

  const html = await render(
    <CmoShell
      heading={subject}
      lang={lang}
      preview={body}
      stage={cmoStage(t, "needsYou")}
      title={subject}
    >
      <CmoText>{body}</CmoText>
      <CmoButton href={props.appUrl} label={t(`${key}.link`)} />
      <CmoText margin="24px 0 0" muted size="small">
        {t(`${SCOPE}.changes`)}
      </CmoText>
    </CmoShell>,
  );

  return { subject, html, text: toPlainText(html) };
}
