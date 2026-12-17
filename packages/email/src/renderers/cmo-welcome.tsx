import { render } from "@react-email/render";
import type { CSSProperties } from "react";

import { CMO_PRODUCT_NAME } from "../components/cmo-shell.js";
import { createEmailTranslator } from "../i18n/translate.js";
import type { LocalizedEmailProps, RenderedEmailWithText } from "../types.js";

const SCOPE = "cmoWelcome";
const CHAT_URL = "https://cal.com/patricktobler";
const CHAT_LABEL = "cal.com/patricktobler";
/** A JPG, not the site's WebP: Outlook on Windows does not show WebP. */
const PHOTO_URL = "https://www.cmo.xyz/assets/patrick-tobler.jpg";

const PARAGRAPH: CSSProperties = { margin: "0 0 14px" };

/**
 * Patrick's welcome to a person who signed up through CMO
 * (docs/features/cmo-recovery-emails.md). A personal note, not a CMO email:
 * no template, no button, one link, his photo under his name. It comes from
 * his own address, so a reply reaches him.
 */
export async function renderCmoWelcomeEmail(
  props: LocalizedEmailProps,
): Promise<RenderedEmailWithText> {
  const { locale: lang, t } = createEmailTranslator(props.locale);
  const subject = t(`${SCOPE}.subject`, { product: CMO_PRODUCT_NAME });
  const greeting = t(`${SCOPE}.greeting`);
  const intro = t(`${SCOPE}.intro`, { product: CMO_PRODUCT_NAME });
  const reply = t(`${SCOPE}.reply`);
  const chat = t(`${SCOPE}.chat`);
  const name = t(`${SCOPE}.name`);
  const company = t(`${SCOPE}.company`);

  const html = await render(
    <html lang={lang}>
      <head>
        <meta content="text/html; charset=UTF-8" httpEquiv="Content-Type" />
        <meta content="width=device-width, initial-scale=1" name="viewport" />
        <title>{subject}</title>
      </head>
      <body
        style={{
          margin: 0,
          padding: "24px",
          backgroundColor: "#ffffff",
          color: "#111111",
          fontFamily:
            "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif",
          fontSize: "15px",
          lineHeight: 1.55,
        }}
      >
        <div style={{ maxWidth: "560px" }}>
          <p style={PARAGRAPH}>{greeting}</p>
          <p style={PARAGRAPH}>{intro}</p>
          <p style={PARAGRAPH}>{reply}</p>
          <p style={PARAGRAPH}>
            {chat}{" "}
            <a href={CHAT_URL} style={{ color: "#111111" }}>
              {CHAT_LABEL}
            </a>
          </p>
          <p style={{ margin: 0 }}>{name}</p>
          <p style={{ margin: "0 0 10px" }}>{company}</p>
          <img
            alt={t(`${SCOPE}.photoAlt`)}
            height="56"
            src={PHOTO_URL}
            style={{
              border: 0,
              borderRadius: "50%",
              display: "block",
              height: "56px",
              width: "56px",
            }}
            width="56"
          />
        </div>
      </body>
    </html>,
  );

  // Written out, not derived from the HTML, so it reads like a typed email.
  const text = [
    greeting,
    intro,
    reply,
    `${chat} ${CHAT_URL}`,
    `${name}\n${company}`,
  ].join("\n\n");

  return { subject, html, text };
}
