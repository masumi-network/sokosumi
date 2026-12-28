import { render, toPlainText } from "@react-email/render";
import { Link } from "react-email";

import { CmoButton, CmoText } from "../components/cmo-blocks.js";
import { CmoShell } from "../components/cmo-shell.js";
import { createEmailTranslator } from "../i18n/translate.js";
import { toSingleLineSubject } from "../subject-line.js";
import type {
  CusoRecoveryEmailProps,
  RenderedEmailWithText,
} from "../types.js";

const SCOPE = "cusoRecovery";

/**
 * A recovery email (docs/features/cmo-recovery-emails.md): Cuso's own subject
 * and words to the founder who hired him, about a step of hiring that waits.
 * Core checked the words; this adds the one button to the step and the way
 * to turn the reminders off. It starts an Email thread, so a reply reaches
 * Cuso. Nothing in it names or links Sokosumi.
 */
/** The footer of every recovery email: the way to turn them off. */
export function RecoveryOffNote({
  href,
  t,
}: {
  href: string;
  t: (key: string) => string;
}) {
  return (
    <CmoText margin="24px 0 0" muted size="small">
      {t(`${SCOPE}.off`)}{" "}
      <Link href={href} style={{ color: "inherit" }}>
        {t(`${SCOPE}.offLink`)}
      </Link>
    </CmoText>
  );
}

export async function renderCusoRecoveryEmail(
  props: CusoRecoveryEmailProps,
): Promise<RenderedEmailWithText> {
  const { locale: lang, t } = createEmailTranslator(props.locale);
  const subject = toSingleLineSubject(props.subject);
  const paragraphs = props.body
    .trim()
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);

  const html = await render(
    <CmoShell lang={lang} preview={paragraphs[0] ?? subject} title={subject}>
      {paragraphs.map((paragraph, index) => (
        <CmoText
          key={`${index}-${paragraph.slice(0, 16)}`}
          margin={index === paragraphs.length - 1 ? "0 0 24px" : "0 0 16px"}
        >
          {paragraph.split("\n").map((line, lineIndex) => (
            <span key={`${lineIndex}-${line.slice(0, 16)}`}>
              {lineIndex > 0 ? <br /> : null}
              {line}
            </span>
          ))}
        </CmoText>
      ))}
      <CmoButton
        href={props.buttonUrl}
        label={t(`${SCOPE}.button.${props.stage}`)}
      />
      <RecoveryOffNote href={props.unsubscribeUrl} t={t} />
    </CmoShell>,
  );

  return { subject, html, text: toPlainText(html) };
}
