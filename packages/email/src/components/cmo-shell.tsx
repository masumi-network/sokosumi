import type { ReactNode } from "react";
import {
  Body,
  Container,
  Head,
  Heading,
  Html,
  Link,
  Preview,
  Section,
  Text,
} from "react-email";

import type { TranslateFn } from "../renderers/notification-shared.js";
import {
  CMO_FONT_STACK,
  CMO_FONT_URL,
  CMO_LIGHT_PALETTE,
  CMO_RADIUS,
  CMO_TEXT,
  cmoDarkModeCss,
  DARK_CLASS,
} from "../theme/index.js";

export const CMO_PRODUCT_NAME = "CMO.XYZ";

/**
 * Mail clients load pictures by address, so these point at the CMO app's
 * public files. PNGs: Gmail and Outlook drop SVG.
 * `scripts/build-cmo-email-assets.mjs` draws them.
 */
const CMO_APP_URL = "https://app.cmo.xyz";
const LOGO_BLACK_URL = `${CMO_APP_URL}/email/logo-stacked-black.png`;
const LOGO_WHITE_URL = `${CMO_APP_URL}/email/logo-stacked-white.png`;
const POSE_URL = {
  friendly: `${CMO_APP_URL}/email/cuso-friendly-stage.png`,
  pointing: `${CMO_APP_URL}/email/cuso-pointing-stage.png`,
  done: `${CMO_APP_URL}/email/cuso-done-stage.png`,
} as const;

/** Cuso's face, the avatar beside his words. */
export const CUSO_AVATAR_URL = `${CMO_APP_URL}/cuso/face-512.png`;

/**
 * Why an email came, and what Cuso does about it. The dot is green where the
 * email is for the reader and yellow where it needs them.
 */
const STAGES = {
  yourCode: { tone: "forYou", pose: "friendly" },
  needsYou: { tone: "needsYou", pose: "pointing" },
  monthReady: { tone: "forYou", pose: "done" },
  newFromCuso: { tone: "forYou", pose: "friendly" },
  siteChanges: { tone: "forYou", pose: "pointing" },
  postToday: { tone: "needsYou", pose: "pointing" },
} as const;

export type CmoStage = (typeof STAGES)[keyof typeof STAGES] & { pill: string };

/** The stage for one of those reasons, its pill in the reader's language. */
export function cmoStage(t: TranslateFn, kind: keyof typeof STAGES): CmoStage {
  return { pill: t(`cmo.pill.${kind}`), ...STAGES[kind] };
}

const P = CMO_LIGHT_PALETTE;
const LINE = `1px solid ${P.line}`;

const RESPONSIVE_CSS = `@media only screen and (max-width: 600px) {
  .sk-outer > tbody > tr > td { padding: 16px 12px !important; }
  .sk-pad > tbody > tr > td { padding-left: 20px !important; padding-right: 20px !important; }
  h1.${DARK_CLASS.heading} { font-size: 26px !important; line-height: 32px !important; }
  .sk-button-table { width: 100% !important; }
  .sk-pose { width: 200px !important; }
  .sk-fact { padding: 14px 16px !important; }
}`;

/**
 * Outlook on Windows falls back to Times when a web font leads the stack, so
 * it is told the faces outright. React writes no comments, hence the string.
 */
const OUTLOOK_CSS =
  '<!--[if mso]><style>h1 { font-family: "Arial Black", Arial, sans-serif !important; } body, td, p, a, li, div { font-family: Arial, sans-serif !important; }</style><![endif]-->';

export interface CmoShellProps {
  children: ReactNode;
  /** Why the reader got it. The company line follows on its own. */
  footer?: ReactNode;
  /** The one Dela headline. A reply in a mail thread has none. */
  heading?: string;
  /** Resolved email locale, announced to screen readers. */
  lang: string;
  preview: string;
  /** Left out, the email is compact: a thread does not repeat the band. */
  stage?: CmoStage;
  /** The document title. */
  title: string;
}

function Lockup({ className, src }: { className?: string; src: string }) {
  return (
    <img
      alt={CMO_PRODUCT_NAME}
      className={className}
      height="46"
      src={src}
      style={{ border: 0, display: "block" }}
      width="121"
    />
  );
}

function Stage({ pill, pose, tone }: CmoStage) {
  return (
    <Section
      className={`${DARK_CLASS.stage} sk-pad`}
      style={{
        backgroundColor: P.stage,
        borderBottom: LINE,
        borderTop: LINE,
        padding: "16px 32px 0",
      }}
    >
      <table border={0} cellPadding="0" cellSpacing="0" role="presentation">
        <tbody>
          <tr>
            <td
              className={DARK_CLASS.pill}
              style={{
                ...CMO_TEXT.small,
                backgroundColor: P.pillFill,
                borderRadius: CMO_RADIUS,
                color: P.pillText,
                fontWeight: 600,
                padding: "5px 10px",
              }}
            >
              <span
                className={DARK_CLASS.dot}
                data-skip-in-text="true"
                style={{
                  backgroundColor:
                    tone === "needsYou" ? P.dotNeedsYou : P.dotForYou,
                  border: `1px solid ${P.pillText}`,
                  borderRadius: "50%",
                  display: "inline-block",
                  fontSize: 0,
                  height: "8px",
                  lineHeight: "8px",
                  marginRight: "8px",
                  verticalAlign: "middle",
                  width: "8px",
                }}
              >
                &nbsp;
              </span>
              {pill}
            </td>
          </tr>
        </tbody>
      </table>
      {/* Cuso and his light pool are one picture, so the band can clip it. */}
      <img
        alt=""
        className="sk-pose"
        src={POSE_URL[pose]}
        style={{
          border: 0,
          display: "block",
          height: "auto",
          margin: "0 auto",
          maxWidth: "100%",
        }}
        width="260"
      />
    </Section>
  );
}

/**
 * The frame of every email CMO sends: the stacked lockup, Cuso on his stage,
 * one headline, the message, and who sent it. Nothing in it is Sokosumi's.
 */
export function CmoShell({
  children,
  footer,
  heading,
  lang,
  preview,
  stage,
  title,
}: CmoShellProps) {
  const footerStyle = { ...CMO_TEXT.micro, color: P.textMuted };

  return (
    <Html lang={lang}>
      <Head>
        <meta content="width=device-width, initial-scale=1" name="viewport" />
        <meta content="light dark" name="color-scheme" />
        <meta content="light dark" name="supported-color-schemes" />
        <title>{title}</title>
        <link href={CMO_FONT_URL} rel="stylesheet" />
        <style
          dangerouslySetInnerHTML={{
            __html: `${cmoDarkModeCss()}\n${RESPONSIVE_CSS}`,
          }}
        />
      </Head>
      <Preview useTitleTag={false}>{preview}</Preview>
      <Body
        className={DARK_CLASS.page}
        lang={lang}
        style={{
          backgroundColor: P.pageBackground,
          color: P.text,
          fontFamily: CMO_FONT_STACK,
          margin: 0,
          padding: 0,
          WebkitFontSmoothing: "antialiased",
        }}
      >
        <div dangerouslySetInnerHTML={{ __html: OUTLOOK_CSS }} />
        <Section
          className={`${DARK_CLASS.page} sk-outer`}
          style={{
            backgroundColor: P.pageBackground,
            padding: "32px 16px",
          }}
        >
          <Container
            className={DARK_CLASS.card}
            style={{
              backgroundColor: P.surface,
              border: LINE,
              borderRadius: CMO_RADIUS,
              margin: "0 auto",
              maxWidth: "600px",
              overflow: "hidden",
              width: "100%",
            }}
          >
            <Section className="sk-pad" style={{ padding: "24px 32px" }}>
              <Lockup className={DARK_CLASS.logoLight} src={LOGO_BLACK_URL} />
              {/* Shown by the dark rules only; Outlook never draws it. */}
              <div
                className={DARK_CLASS.logoDark}
                style={{
                  display: "none",
                  maxHeight: 0,
                  overflow: "hidden",
                  // @ts-expect-error Outlook's own property.
                  msoHide: "all",
                }}
              >
                <Lockup src={LOGO_WHITE_URL} />
              </div>
            </Section>
            {stage ? <Stage {...stage} /> : null}
            <Section
              className="sk-pad"
              style={{ padding: stage ? "32px" : "0 32px 32px" }}
            >
              {heading ? (
                <Heading
                  as="h1"
                  className={DARK_CLASS.heading}
                  style={{
                    ...CMO_TEXT.heading,
                    color: P.ink,
                    margin: "0 0 16px",
                    padding: 0,
                  }}
                >
                  {heading}
                </Heading>
              ) : null}
              {children}
            </Section>
            <Section
              className={`${DARK_CLASS.rule} sk-pad`}
              style={{
                borderTop: `1px solid ${P.hairline}`,
                padding: "20px 32px 24px",
              }}
            >
              {footer ? (
                <Text
                  className={DARK_CLASS.textMuted}
                  style={{ ...footerStyle, margin: "0 0 8px" }}
                >
                  {footer}
                </Text>
              ) : null}
              <Text
                className={DARK_CLASS.textMuted}
                style={{ ...footerStyle, margin: 0 }}
              >
                <Link
                  className={DARK_CLASS.link}
                  href="https://cmo.xyz"
                  style={{ color: P.ink, fontWeight: 600 }}
                >
                  cmo.xyz
                </Link>
                {" · Sumico, Inc."}
              </Text>
            </Section>
          </Container>
        </Section>
      </Body>
    </Html>
  );
}
