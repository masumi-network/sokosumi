import { render } from "@react-email/render";
import type { ReactNode } from "react";
import { Section, Text } from "react-email";

import {
  CmoButton,
  type CmoFact,
  CmoFacts,
  CmoLinkFallback,
  CmoText,
} from "../components/cmo-blocks.js";
import { CmoShell, type CmoStage } from "../components/cmo-shell.js";
import { toSingleLineSubject } from "../subject-line.js";
import {
  CMO_LIGHT_PALETTE,
  CMO_RADIUS,
  CMO_TEXT,
  DARK_CLASS,
} from "../theme/index.js";
import type { RenderedEmail } from "../types.js";

export interface CmoActionEmailProps {
  actionLabel: string;
  actionUrl: string;
  body: string;
  facts?: readonly CmoFact[];
  footer: ReactNode;
  greeting: string;
  lang: string;
  linkInstructions: string;
  preview: string;
  stage: CmoStage;
  subject: string;
  title: string;
}

/** A notice that sends the reader to one screen of the CMO app. */
export async function renderCmoActionEmail({
  actionLabel,
  actionUrl,
  body,
  facts,
  footer,
  greeting,
  lang,
  linkInstructions,
  preview,
  stage,
  subject,
  title,
}: CmoActionEmailProps): Promise<RenderedEmail> {
  const html = await render(
    <CmoShell
      footer={footer}
      heading={title}
      lang={lang}
      preview={preview}
      stage={stage}
      title={title}
    >
      <CmoText margin="0 0 8px">{greeting}</CmoText>
      <CmoText>{body}</CmoText>
      {facts ? <CmoFacts facts={facts} /> : null}
      <CmoButton href={actionUrl} label={actionLabel} />
      <CmoLinkFallback instructions={linkInstructions} url={actionUrl} />
    </CmoShell>,
  );

  return { html, subject: toSingleLineSubject(subject) };
}

export interface CmoCodeEmailProps {
  body: string;
  code: string;
  footer: string;
  greeting: string;
  lang: string;
  stage: CmoStage;
  subject: string;
  title: string;
}

/** A sign-in code asked for from CMO. No link, as for every code. */
export async function renderCmoCodeEmail({
  body,
  code,
  footer,
  greeting,
  lang,
  stage,
  subject,
  title,
}: CmoCodeEmailProps): Promise<RenderedEmail> {
  const html = await render(
    <CmoShell
      footer={footer}
      heading={title}
      lang={lang}
      preview={body}
      stage={stage}
      title={title}
    >
      <CmoText margin="0 0 8px">{greeting}</CmoText>
      <CmoText>{body}</CmoText>
      <Section
        className={`${DARK_CLASS.panel} ${DARK_CLASS.line}`}
        style={{
          backgroundColor: CMO_LIGHT_PALETTE.panel,
          border: `1px solid ${CMO_LIGHT_PALETTE.line}`,
          borderCollapse: "separate",
          borderRadius: CMO_RADIUS,
          padding: "20px 24px",
          textAlign: "center",
        }}
      >
        <Text
          className={DARK_CLASS.text}
          style={{
            ...CMO_TEXT.code,
            color: CMO_LIGHT_PALETTE.ink,
            margin: 0,
          }}
        >
          {code}
        </Text>
      </Section>
    </CmoShell>,
  );

  return { html, subject: toSingleLineSubject(subject) };
}
