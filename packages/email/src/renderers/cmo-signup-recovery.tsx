import { render, toPlainText } from "@react-email/render";
import { Link } from "react-email";

import { CmoButton, CmoText } from "../components/cmo-blocks.js";
import { CMO_PRODUCT_NAME, CmoShell } from "../components/cmo-shell.js";
import { createEmailTranslator } from "../i18n/translate.js";
import type {
  CmoSignupRecoveryEmailProps,
  RenderedEmailWithText,
} from "../types.js";

const SCOPE = "cmoSignupRecovery";
const NUMBER_KEYS = { 1: "first", 2: "second" } as const;

/**
 * Recovery email A (docs/features/cmo-recovery-emails.md): a person signed up
 * for CMO and never hired Cuso. There is no Cuso to write it yet, so it is
 * fixed text from no-reply, with one button to the hire form and the way to
 * turn the reminders off. Nothing in it names or links Sokosumi.
 */
export async function renderCmoSignupRecoveryEmail(
  props: CmoSignupRecoveryEmailProps,
): Promise<RenderedEmailWithText> {
  const { locale: lang, t } = createEmailTranslator(props.locale);
  const key = `${SCOPE}.${NUMBER_KEYS[props.number]}`;
  const subject = t(`${key}.subject`);
  const body = t(`${key}.body`, { product: CMO_PRODUCT_NAME });

  const html = await render(
    <CmoShell lang={lang} preview={body} title={subject}>
      <CmoText margin="0 0 24px">{body}</CmoText>
      <CmoButton href={props.buttonUrl} label={t(`${key}.button`)} />
      <CmoText margin="24px 0 0" muted size="small">
        {t("cusoRecovery.off")}{" "}
        <Link href={props.unsubscribeUrl} style={{ color: "inherit" }}>
          {t("cusoRecovery.offLink")}
        </Link>
      </CmoText>
    </CmoShell>,
  );

  return { subject, html, text: toPlainText(html) };
}
