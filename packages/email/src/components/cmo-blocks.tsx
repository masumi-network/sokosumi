import type { CSSProperties, ReactNode } from "react";
import { Link, Text } from "react-email";

import type { RichFn } from "../renderers/notification-shared.js";
import {
  CMO_LIGHT_PALETTE,
  CMO_RADIUS,
  CMO_TEXT,
  DARK_CLASS,
} from "../theme/index.js";
import { CUSO_AVATAR_URL } from "./cmo-shell.js";

/** The pieces a CMO email's message is made of, under `CmoShell`. */

const P = CMO_LIGHT_PALETTE;
const LINE = `1px solid ${P.line}`;

/** Cuso's words in a chat message: a box with the outline every box has. */
export const CMO_BUBBLE_STYLE: CSSProperties = {
  ...CMO_TEXT.body,
  border: LINE,
  borderRadius: CMO_RADIUS,
  color: P.text,
  wordBreak: "break-word",
};

const FACE: CSSProperties = {
  border: LINE,
  borderRadius: "50%",
  boxSizing: "border-box",
  display: "block",
  height: "36px",
  width: "36px",
};

/**
 * One chat message: Cuso's face or a teammate's initial, the name, and the
 * words under it.
 */
export function CmoChatMessage({
  author,
  byCuso,
  children,
}: {
  author: string;
  byCuso: boolean;
  children: ReactNode;
}) {
  return (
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
            {byCuso ? (
              <img
                alt="Cuso"
                className={DARK_CLASS.line}
                height="36"
                src={CUSO_AVATAR_URL}
                style={{ ...FACE, backgroundColor: P.avatar, padding: "4px" }}
                width="36"
              />
            ) : (
              <div
                aria-hidden="true"
                className={`${DARK_CLASS.line} ${DARK_CLASS.panel} ${DARK_CLASS.text}`}
                data-skip-in-text="true"
                style={{
                  ...FACE,
                  backgroundColor: P.panel,
                  color: P.text,
                  fontSize: "13px",
                  fontWeight: 600,
                  lineHeight: "34px",
                  textAlign: "center",
                }}
              >
                {author.trim().charAt(0).toUpperCase()}
              </div>
            )}
          </td>
          <td valign="top">
            <CmoText margin="0 0 6px" size="small" style={{ fontWeight: 600 }}>
              {author}
            </CmoText>
            {children}
          </td>
        </tr>
      </tbody>
    </table>
  );
}

/** A decoration a screen reader and the text part both pass over. */
function Glyph({ children }: { children: string }) {
  return (
    <span aria-hidden="true" data-skip-in-text="true">
      {children}
    </span>
  );
}

interface CmoTextProps {
  children: ReactNode;
  margin?: string;
  muted?: boolean;
  size?: "body" | "small" | "micro";
  style?: CSSProperties;
}

export function CmoText({
  children,
  margin = "0 0 24px",
  muted = false,
  size = "body",
  style,
}: CmoTextProps) {
  return (
    <Text
      className={muted ? DARK_CLASS.textMuted : DARK_CLASS.text}
      style={{
        ...CMO_TEXT[size],
        color: muted ? P.textMuted : P.text,
        margin,
        ...style,
      }}
    >
      {children}
    </Text>
  );
}

/** A plain underlined link: the way on where nothing needs deciding. */
export function CmoLink({ href, label }: { href: string; label: string }) {
  return (
    <CmoText margin="0" size="small">
      <Link
        className={DARK_CLASS.link}
        href={href}
        style={{ color: P.ink, textDecoration: "underline" }}
      >
        {label}
      </Link>
    </CmoText>
  );
}

const SHADOW_CELL: CSSProperties = {
  backgroundColor: P.shadow,
  fontSize: 0,
  lineHeight: 0,
};
/** Card colour over a shadow strip, which is what offsets it from the button. */
const CUT = `3px solid ${P.surface}`;

/**
 * The one action of an email, on its 3px Iris shadow. The shadow is table
 * cells, not `box-shadow`, which Gmail and Outlook drop. The right strip
 * shares the button's row, so no height has to be guessed.
 */
export function CmoButton({ href, label }: { href: string; label: string }) {
  return (
    <table
      border={0}
      cellPadding="0"
      cellSpacing="0"
      className="sk-button-table"
      role="presentation"
    >
      <tbody>
        <tr>
          <td
            align="center"
            className={DARK_CLASS.button}
            colSpan={2}
            style={{
              backgroundColor: P.surface,
              border: LINE,
              borderRadius: CMO_RADIUS,
              // Outlook drops a link's padding; only it reads this one.
              msoPaddingAlt: "11px 20px",
            }}
          >
            <Link
              className={DARK_CLASS.link}
              href={href}
              style={{
                ...CMO_TEXT.body,
                color: P.ink,
                display: "block",
                fontWeight: 700,
                lineHeight: "20px",
                padding: "11px 20px",
                textDecoration: "none",
              }}
            >
              {label} <Glyph>→</Glyph>
            </Link>
          </td>
          <td
            className={DARK_CLASS.cut}
            data-skip-in-text="true"
            style={{ ...SHADOW_CELL, borderTop: CUT }}
            width="3"
          >
            &nbsp;
          </td>
        </tr>
        <tr>
          <td
            className={DARK_CLASS.cut}
            height="3"
            data-skip-in-text="true"
            style={{ ...SHADOW_CELL, borderLeft: CUT, height: "3px" }}
            width="3"
          >
            &nbsp;
          </td>
          <td
            height="3"
            data-skip-in-text="true"
            style={{ ...SHADOW_CELL, height: "3px" }}
          >
            &nbsp;
          </td>
          <td
            height="3"
            data-skip-in-text="true"
            style={{
              ...SHADOW_CELL,
              borderRadius: "0 0 6px 0",
              height: "3px",
            }}
            width="3"
          >
            &nbsp;
          </td>
        </tr>
      </tbody>
    </table>
  );
}

/** The address behind the button, for a client that will not press it. */
export function CmoLinkFallback({
  instructions,
  url,
}: {
  instructions: string;
  url: string;
}) {
  return (
    <>
      <CmoText margin="32px 0 8px" muted size="micro">
        {instructions}
      </CmoText>
      <Text
        className={DARK_CLASS.panel}
        style={{
          ...CMO_TEXT.micro,
          backgroundColor: P.panel,
          borderRadius: CMO_RADIUS,
          margin: 0,
          padding: "10px 12px",
          wordBreak: "break-all",
        }}
      >
        <Link className={DARK_CLASS.link} href={url} style={{ color: P.ink }}>
          {url}
        </Link>
      </Text>
    </>
  );
}

export interface CmoFact {
  label: string;
  value: string;
}

/** An email's numbers in one lined box, one fact a cell. */
export function CmoFacts({ facts }: { facts: readonly CmoFact[] }) {
  return (
    <table
      border={0}
      cellPadding="0"
      cellSpacing="0"
      className={DARK_CLASS.line}
      role="presentation"
      style={{
        border: LINE,
        borderCollapse: "separate",
        borderRadius: CMO_RADIUS,
        margin: "0 0 32px",
      }}
      width="100%"
    >
      <tbody>
        <tr>
          {facts.map((fact, index) => (
            <td
              className={`sk-fact ${DARK_CLASS.rule}`}
              key={fact.label}
              style={{
                borderLeft: index > 0 ? `1px solid ${P.hairline}` : undefined,
                padding: "16px 20px",
              }}
              valign="top"
              width={`${Math.floor(100 / facts.length)}%`}
            >
              <CmoText
                margin="0 0 4px"
                muted
                size="micro"
                style={{ fontWeight: 500 }}
              >
                {fact.label}
              </CmoText>
              <Text
                className={DARK_CLASS.text}
                style={{
                  ...CMO_TEXT.fact,
                  color: P.text,
                  fontVariantNumeric: "tabular-nums",
                  margin: 0,
                }}
              >
                {fact.value}
              </Text>
            </td>
          ))}
        </tr>
      </tbody>
    </table>
  );
}

/**
 * Says that answering this email answers Cuso, or what else a reply does
 * when `children` says it.
 */
export function CmoReplyPanel({
  children,
  rich,
}: {
  children?: ReactNode;
  rich: RichFn;
}) {
  return (
    <table
      border={0}
      cellPadding="0"
      cellSpacing="0"
      className={DARK_CLASS.panel}
      role="presentation"
      style={{
        backgroundColor: P.panel,
        borderCollapse: "separate",
        borderRadius: CMO_RADIUS,
        margin: "24px 0 16px",
      }}
      width="100%"
    >
      <tbody>
        <tr>
          <td style={{ padding: "16px 0 16px 16px" }} valign="top" width="32">
            <CmoText margin="0" style={{ fontSize: "20px" }}>
              {/* U+FE0E keeps the arrow a letter, not an emoji. */}
              <Glyph>{"↩︎"}</Glyph>
            </CmoText>
          </td>
          <td style={{ padding: "16px 16px 16px 0" }} valign="top">
            <CmoText margin="0" style={{ lineHeight: "24px" }}>
              {children ??
                rich("cmo.replyPanel", {
                  b: (chunks: ReactNode) => <strong>{chunks}</strong>,
                })}
            </CmoText>
          </td>
        </tr>
      </tbody>
    </table>
  );
}
