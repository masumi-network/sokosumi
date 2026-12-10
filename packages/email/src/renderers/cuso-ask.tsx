import { render, toPlainText } from "@react-email/render";
import { Link, Section, Text } from "react-email";

import { CMO_PRODUCT_NAME, EmailShell } from "../components/email-shell.js";
import { createEmailTranslator } from "../i18n/translate.js";
import { toSingleLineSubject } from "../subject-line.js";
import { DARK_CLASS, LIGHT_PALETTE, SPACE, TEXT } from "../theme/index.js";
import type { CusoAskEmailProps, RenderedEmailWithText } from "../types.js";

const SCOPE = "cusoAsk";

const BODY_STYLE = {
  ...TEXT.body,
  color: LIGHT_PALETTE.textPrimary,
  margin: `0 0 ${SPACE.sm} 0`,
};

/**
 * A "Needs you" ask Cuso sends a member who turned his asks by email on
 * (SOKD-706). It starts an Email thread: a reply goes to Cuso like any email
 * to him. It is from CMO.XYZ: nothing in it names or links Sokosumi, and its
 * one link is the app page where the ask is done.
 */
export async function renderCusoAskEmail(
  props: CusoAskEmailProps,
): Promise<RenderedEmailWithText> {
  const { locale: lang, t } = createEmailTranslator(props.locale);
  const product = CMO_PRODUCT_NAME;
  const business = toSingleLineSubject(props.business);
  const key = `${SCOPE}.${props.kind}`;
  const params = {
    business,
    count: props.kind === "drafts" ? props.count : 0,
  };
  const subject = toSingleLineSubject(t(`${key}.subject`, params));
  const body = t(`${key}.body`, params);

  const html = await render(
    <EmailShell
      brand="cmo"
      footer={t("cusoReply.footer", { product })}
      lang={lang}
      preview={body}
      showTitle={false}
      title={subject}
    >
      <Section>
        <Text className={DARK_CLASS.text} style={BODY_STYLE}>
          {body}
        </Text>
      </Section>
      <Text style={{ ...TEXT.small, margin: `${SPACE.md} 0 0 0` }}>
        <Link
          className={DARK_CLASS.link}
          href={props.appUrl}
          style={{ color: LIGHT_PALETTE.link, textDecoration: "underline" }}
        >
          {t(`${SCOPE}.${props.kind}.link`)}
        </Link>
      </Text>
    </EmailShell>,
  );

  return { subject, html, text: toPlainText(html) };
}
