import { render, toPlainText } from "@react-email/render";
import { Link, Markdown, Section, Text } from "react-email";

import { CMO_PRODUCT_NAME, EmailShell } from "../components/email-shell.js";
import { createEmailTranslator } from "../i18n/translate.js";
import { toSingleLineSubject } from "../subject-line.js";
import { DARK_CLASS, LIGHT_PALETTE, SPACE, TEXT } from "../theme/index.js";
import type { CusoReplyEmailProps, RenderedEmailWithText } from "../types.js";

const SCOPE = "cusoReply";
const PREVIEW_LENGTH = 140;

/**
 * Markdown with every `<` outside code written as `&lt;`, so raw HTML in an
 * answer (Cuso quoting a member's email, say) shows as text and never becomes
 * a tag, a link or a tracking image. Code keeps its `<`: Markdown escapes it
 * there already. One pass over the text, so no input can make it slow.
 */
function withoutRawHtml(markdown: string): string {
  let out = "";
  let index = 0;
  while (index < markdown.length) {
    const char = markdown[index];
    if (char === "`") {
      let run = 1;
      while (markdown[index + run] === "`") run += 1;
      const fence = "`".repeat(run);
      const close = markdown.indexOf(fence, index + run);
      if (close !== -1) {
        out += markdown.slice(index, close + run);
        index = close + run;
        continue;
      }
      out += fence;
      index += run;
      continue;
    }
    out += char === "<" ? "&lt;" : char;
    index += 1;
  }
  return out;
}

function replySubject(threadSubject: string, fallback: string): string {
  const subject = toSingleLineSubject(threadSubject);
  if (!subject) return `Re: ${fallback}`;
  return /^re:/i.test(subject) ? subject : `Re: ${subject}`;
}

/**
 * Cuso's answer to a member's email, as the reply in that thread. It is from
 * CMO.XYZ: nothing in it names or links Sokosumi.
 */
export async function renderCusoReplyEmail(
  props: CusoReplyEmailProps,
): Promise<RenderedEmailWithText> {
  const { locale: lang, t } = createEmailTranslator(props.locale);
  const product = CMO_PRODUCT_NAME;
  const answer =
    props.failure === undefined
      ? props.answer
      : t(`${SCOPE}.failure.${props.failure}`);
  const subject = replySubject(
    props.threadSubject,
    t(`${SCOPE}.subjectFallback`),
  );
  const footer = t(`${SCOPE}.footer`, { product });
  const preview = answer.replace(/\s+/g, " ").trim().slice(0, PREVIEW_LENGTH);

  const html = await render(
    <EmailShell
      brand="cmo"
      footer={footer}
      lang={lang}
      preview={preview}
      showTitle={false}
      title={subject}
    >
      {/* The answer inherits its colour, so dark mode recolours all of it. */}
      <Section
        className={DARK_CLASS.text}
        style={{ ...TEXT.body, color: LIGHT_PALETTE.textPrimary }}
      >
        <Markdown
          markdownCustomStyles={{
            link: { color: "inherit", textDecoration: "underline" },
            p: { margin: `0 0 ${SPACE.sm} 0` },
          }}
        >
          {withoutRawHtml(answer)}
        </Markdown>
      </Section>
      <Text style={{ ...TEXT.small, margin: `${SPACE.md} 0 0 0` }}>
        <Link
          className={DARK_CLASS.link}
          href={props.appUrl}
          style={{ color: LIGHT_PALETTE.link, textDecoration: "underline" }}
        >
          {t(`${SCOPE}.openInApp`, { product })}
        </Link>
      </Text>
    </EmailShell>,
  );

  return { subject, html, text: toPlainText(html) };
}
