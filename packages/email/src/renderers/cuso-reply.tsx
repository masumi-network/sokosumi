import { render, toPlainText } from "@react-email/render";
import { Markdown } from "react-email";

import { CmoLink, CmoReplyPanel, CmoText } from "../components/cmo-blocks.js";
import {
  CMO_PRODUCT_NAME,
  CmoShell,
  CUSO_AVATAR_URL,
} from "../components/cmo-shell.js";
import { createEmailTranslator } from "../i18n/translate.js";
import {
  CMO_LIGHT_PALETTE,
  CMO_RADIUS,
  CMO_TEXT,
  DARK_CLASS,
} from "../theme/index.js";
import type { CusoReplyEmailProps, RenderedReplyBody } from "../types.js";

const SCOPE = "cusoReply";
const PREVIEW_LENGTH = 140;

/**
 * Markdown with every `<` that could open a tag outside code written as
 * `&lt;`, so raw HTML in an answer (Cuso quoting a member's email, say) shows
 * as text and never becomes a tag, a link or a tracking image. Code spans and
 * fenced blocks keep their text: Markdown escapes it there already. One pass
 * over the text, so no input can make it slow.
 */
function withoutRawHtml(markdown: string): string {
  let out = "";
  let index = 0;
  while (index < markdown.length) {
    const char = markdown[index] ?? "";
    if (char === "`" || (char === "~" && markdown.startsWith("~~~", index))) {
      let run = 1;
      while (markdown[index + run] === char) run += 1;
      const fence = char.repeat(run);
      const close = markdown.indexOf(fence, index + run);
      const end = close === -1 ? index + run : close + run;
      out += markdown.slice(index, end);
      index = end;
      continue;
    }
    out +=
      char === "<" && /[A-Za-z/!?]/.test(markdown[index + 1] ?? "")
        ? "&lt;"
        : char;
    index += 1;
  }
  return out;
}

/**
 * Cuso's answer to a member's email, as the reply in that thread. It is from
 * CMO.XYZ: nothing in it names or links Sokosumi.
 */
export async function renderCusoReplyEmail(
  props: CusoReplyEmailProps,
): Promise<RenderedReplyBody> {
  const { locale: lang, rich, t } = createEmailTranslator(props.locale);
  const product = CMO_PRODUCT_NAME;
  const answer =
    props.failure === undefined
      ? props.answer
      : t(`${SCOPE}.failure.${props.failure}`);
  const preview = answer.replace(/\s+/g, " ").trim().slice(0, PREVIEW_LENGTH);

  const html = await render(
    // Compact: a thread of replies must not repeat the stage on every message.
    <CmoShell lang={lang} preview={preview} title={t(`${SCOPE}.title`)}>
      <table
        border={0}
        cellPadding="0"
        cellSpacing="0"
        role="presentation"
        width="100%"
      >
        <tbody>
          <tr>
            <td valign="top" width="48">
              <img
                alt="Cuso"
                className={DARK_CLASS.line}
                height="36"
                src={CUSO_AVATAR_URL}
                style={{
                  backgroundColor: CMO_LIGHT_PALETTE.avatar,
                  border: `1px solid ${CMO_LIGHT_PALETTE.line}`,
                  borderRadius: "50%",
                  boxSizing: "border-box",
                  display: "block",
                  padding: "4px",
                }}
                width="36"
              />
            </td>
            <td valign="top">
              <CmoText
                margin="0 0 6px"
                size="small"
                style={{ fontWeight: 600 }}
              >
                Cuso
              </CmoText>
              {/* The answer inherits its colour, so dark mode recolours all of it. */}
              <div
                className={`${DARK_CLASS.line} ${DARK_CLASS.text}`}
                style={{
                  ...CMO_TEXT.body,
                  border: `1px solid ${CMO_LIGHT_PALETTE.line}`,
                  borderRadius: CMO_RADIUS,
                  color: CMO_LIGHT_PALETTE.text,
                  padding: "14px 16px 6px",
                  wordBreak: "break-word",
                }}
              >
                <Markdown
                  markdownCustomStyles={{
                    link: { color: "inherit", textDecoration: "underline" },
                    p: { margin: "0 0 8px 0" },
                  }}
                >
                  {withoutRawHtml(answer)}
                </Markdown>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
      <CmoReplyPanel rich={rich} />
      <CmoLink
        href={props.appUrl}
        label={t(`${SCOPE}.openInApp`, { product })}
      />
    </CmoShell>,
  );

  return { html, text: toPlainText(html) };
}
