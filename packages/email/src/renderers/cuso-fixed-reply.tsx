import { render, toPlainText } from "@react-email/render";
import { Link, Section, Text } from "react-email";

import { CMO_PRODUCT_NAME, EmailShell } from "../components/email-shell.js";
import { createEmailTranslator } from "../i18n/translate.js";
import { DARK_CLASS, LIGHT_PALETTE, SPACE, TEXT } from "../theme/index.js";
import type {
  CusoFixedReplyEmailProps,
  RenderedEmailWithText,
} from "../types.js";
import { replySubject } from "./cuso-reply.js";

const SCOPE = "cusoFixedReply";

const BODY_STYLE = {
  ...TEXT.body,
  color: LIGHT_PALETTE.textPrimary,
  margin: `0 0 ${SPACE.sm} 0`,
};

/**
 * A reply Core sends without Cuso's turn (SOKD-704): "which business?", or
 * why it did not act on the email and where to go instead. It is from
 * CMO.XYZ: nothing in it names or links Sokosumi, and its one link is the app.
 */
export async function renderCusoFixedReplyEmail(
  props: CusoFixedReplyEmailProps,
): Promise<RenderedEmailWithText> {
  const { locale: lang, t } = createEmailTranslator(props.locale);
  const product = CMO_PRODUCT_NAME;
  const subject = replySubject(
    props.threadSubject,
    t("cusoReply.subjectFallback"),
  );
  const body = t(`${SCOPE}.${props.kind}.body`, { product });
  const businesses = props.kind === "chooseBusiness" ? props.businesses : [];
  const after =
    props.kind === "chooseBusiness" ? t(`${SCOPE}.chooseBusiness.after`) : null;

  const html = await render(
    <EmailShell
      brand="cmo"
      footer={t(`${SCOPE}.footer`, { product })}
      lang={lang}
      preview={body}
      showTitle={false}
      title={subject}
    >
      <Section>
        <Text className={DARK_CLASS.text} style={BODY_STYLE}>
          {body}
        </Text>
        {businesses.map((business, index) => (
          <Text
            className={DARK_CLASS.text}
            key={business}
            style={{ ...BODY_STYLE, margin: 0 }}
          >
            {`${index + 1}. ${business}`}
          </Text>
        ))}
        {after ? (
          <Text
            className={DARK_CLASS.text}
            style={{ ...BODY_STYLE, margin: `${SPACE.sm} 0 0 0` }}
          >
            {after}
          </Text>
        ) : null}
      </Section>
      <Text style={{ ...TEXT.small, margin: `${SPACE.md} 0 0 0` }}>
        <Link
          className={DARK_CLASS.link}
          href={props.appUrl}
          style={{ color: LIGHT_PALETTE.link, textDecoration: "underline" }}
        >
          {t(`${SCOPE}.${props.kind}.link`, { product })}
        </Link>
      </Text>
    </EmailShell>,
  );

  return { subject, html, text: toPlainText(html) };
}
