import { render, toPlainText } from "@react-email/render";

import {
  CmoButton,
  CmoLink,
  CmoReplyPanel,
  CmoText,
} from "../components/cmo-blocks.js";
import {
  CMO_PRODUCT_NAME,
  CmoShell,
  cmoStage,
} from "../components/cmo-shell.js";
import { createEmailTranslator } from "../i18n/translate.js";
import type { CusoFixedReplyEmailProps, RenderedReplyBody } from "../types.js";

const SCOPE = "cusoFixedReply";

/**
 * A reply Core sends without Cuso's turn (SOKD-704): "which business?", or
 * why it did not act on the email and where to go instead. It is from
 * CMO.XYZ: nothing in it names or links Sokosumi, and its one link is the app
 * (the footer's cmo.xyz aside).
 */
export async function renderCusoFixedReplyEmail(
  props: CusoFixedReplyEmailProps,
): Promise<RenderedReplyBody> {
  const { locale: lang, rich, t } = createEmailTranslator(props.locale);
  const product = CMO_PRODUCT_NAME;
  const body = t(`${SCOPE}.${props.kind}.body`, { product });
  const businesses = props.kind === "chooseBusiness" ? props.businesses : [];

  const link = t(`${SCOPE}.${props.kind}.link`, { product });

  const html = await render(
    <CmoShell
      lang={lang}
      preview={body}
      stage={cmoStage(t, "newFromCuso")}
      title={t("cusoReply.title")}
    >
      <CmoText margin={businesses.length > 0 ? "0 0 8px" : undefined}>
        {body}
      </CmoText>
      {businesses.map((business, index) => (
        <CmoText key={business} margin="0">
          {`${index + 1}. ${business}`}
        </CmoText>
      ))}
      {props.kind === "chooseBusiness" ? (
        // A number or a name is all he needs, so a reply is the way on.
        <>
          <CmoText margin="8px 0 0">
            {t(`${SCOPE}.chooseBusiness.after`)}
          </CmoText>
          <CmoReplyPanel rich={rich} />
          <CmoLink href={props.appUrl} label={link} />
        </>
      ) : (
        <CmoButton href={props.appUrl} label={link} />
      )}
    </CmoShell>,
  );

  return { html, text: toPlainText(html) };
}
