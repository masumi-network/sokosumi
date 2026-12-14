import { render, toPlainText } from "@react-email/render";
import type { ReactNode } from "react";

import {
  CMO_BUBBLE_STYLE,
  CmoChatMessage,
  CmoLink,
  CmoReplyPanel,
  CmoText,
} from "../components/cmo-blocks.js";
import { CmoShell, cmoStage } from "../components/cmo-shell.js";
import { createEmailTranslator } from "../i18n/translate.js";
import { toSingleLineSubject } from "../subject-line.js";
import { DARK_CLASS } from "../theme/index.js";
import type { CusoChatEmailProps, RenderedEmailWithText } from "../types.js";

const SCOPE = "cusoChat";

/**
 * A chat notification from a Cuso's shared room (SOKD-763's chat gap). It is
 * from CMO.XYZ: nothing in it names or links Sokosumi. Talking happens by
 * replying, so there is no button: the reply panel, then the chat as a plain
 * link. With the email channel off a reply reaches nobody, so only the link
 * is left.
 */
export async function renderCusoChatEmail(
  props: CusoChatEmailProps,
): Promise<RenderedEmailWithText> {
  const { locale: lang, rich, t } = createEmailTranslator(props.locale);
  const business = toSingleLineSubject(props.business);
  const latest = props.latest;
  const author = latest?.byCuso
    ? "Cuso"
    : toSingleLineSubject(latest?.authorName ?? "").trim() ||
      t("notifications.shared.fallbackAuthorName");
  const count =
    props.unreadCount != null && props.unreadCount > 1
      ? props.unreadCount
      : null;
  const kind = count !== null ? "many" : latest?.byCuso ? "cuso" : "member";
  const values = { author, business, count: count ?? 1 };
  const subject = toSingleLineSubject(t(`${SCOPE}.${kind}.subject`, values));
  const title = t(`${SCOPE}.${kind}.title`, values);
  const name = props.recipientName?.trim();
  const greeting = name
    ? t(`${SCOPE}.greeting`, { name })
    : t(`${SCOPE}.greetingWithoutName`);
  const preview = latest?.preview?.trim() || null;
  const intro = [
    greeting,
    t(`${SCOPE}.${kind}.body`, values),
    count !== null && preview ? t(`${SCOPE}.many.latest`) : null,
  ]
    .filter(Boolean)
    .join(" ");
  const bold = { b: (chunks: ReactNode) => <strong>{chunks}</strong> };
  const why = t(`${SCOPE}.why`, { business });

  const html = await render(
    <CmoShell
      footer={props.replies ? `${t(`${SCOPE}.replyNote`)} ${why}` : why}
      heading={title}
      lang={lang}
      preview={intro}
      stage={{
        ...cmoStage(t, "newFromCuso"),
        pill:
          count !== null
            ? t(`${SCOPE}.pill.many`, { count })
            : t(`${SCOPE}.pill.one`),
      }}
      title={subject}
    >
      <CmoText>{intro}</CmoText>
      {preview ? (
        <CmoChatMessage author={author} byCuso={latest?.byCuso === true}>
          {latest?.byCuso ? (
            <div
              className={`${DARK_CLASS.line} ${DARK_CLASS.text}`}
              style={{ ...CMO_BUBBLE_STYLE, padding: "14px 16px" }}
            >
              {preview}
            </div>
          ) : (
            <CmoText margin="0" muted>
              {preview}
            </CmoText>
          )}
        </CmoChatMessage>
      ) : null}
      {props.replies ? (
        <>
          <CmoReplyPanel rich={rich}>
            {latest && !latest.byCuso
              ? rich(`${SCOPE}.replyWithMember`, { ...bold, author })
              : undefined}
          </CmoReplyPanel>
          <CmoLink href={props.appUrl} label={t(`${SCOPE}.orOpenChat`)} />
        </>
      ) : (
        <CmoLink href={props.appUrl} label={t(`${SCOPE}.openChat`)} />
      )}
    </CmoShell>,
  );

  return { subject, html, text: toPlainText(html) };
}
