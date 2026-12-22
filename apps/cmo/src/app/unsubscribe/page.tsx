import type { Metadata } from "next";

import { Logo } from "../../components/logo";
import { SubmitButton } from "../../components/submit-button";
import { AGENT_NAME } from "../../lib/agent";
import { turnRemindersOff, undoUnsubscribe } from "./actions";

/** Kept out of search; its token never leaves in a Referer header. */
export const metadata: Metadata = {
  title: "Email reminders | CMO.XYZ",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

type Param = string | string[] | undefined;

interface UnsubscribePageProps {
  searchParams: Promise<{
    token?: Param;
    off?: Param;
    failed?: Param;
    about?: Param;
  }>;
}

const first = (value: Param) => (Array.isArray(value) ? value[0] : value);

/**
 * Where a recovery email's "Turn these reminders off" lands
 * (docs/features/cmo-recovery-emails.md), signed in or not. Opening it
 * changes nothing, since mail scanners open links: one button turns them off,
 * then Undo turns them back on. The mail app's own unsubscribe goes to
 * Core's one-click POST instead. `about=posts` comes from the morning list of
 * posts to share, which the same choice turns off.
 */
export default async function UnsubscribePage({
  searchParams,
}: UnsubscribePageProps) {
  const params = await searchParams;
  const token = first(params.token);
  const off = first(params.off) === "1";
  const failed = first(params.failed) === "1";
  const about = first(params.about) === "posts" ? "posts" : undefined;

  let body: React.ReactNode;
  if (!token) {
    body = (
      <>
        <h1>This link did not work.</h1>
        <p className="lead">
          Turn the reminders off in Settings under Notifications.
        </p>
        <a className="button" href="/">
          Open CMO.XYZ
        </a>
      </>
    );
  } else if (off) {
    body = (
      <>
        <h1>You won't get these emails again.</h1>
        <p className="lead">
          {failed
            ? "Turning them back on did not work. Try again, or turn them on in Settings under Notifications."
            : about
              ? `${AGENT_NAME} stops emailing you reminders, the morning list included. You can turn them back on in Settings under Notifications.`
              : `${AGENT_NAME} stops reminding you about unfinished steps. You can turn them back on in Settings under Notifications.`}
        </p>
        <form action={undoUnsubscribe.bind(null, token, about)}>
          <SubmitButton className="button">Undo</SubmitButton>
        </form>
      </>
    );
  } else {
    body = (
      <>
        <h1>
          {about
            ? "Stop the morning list of posts?"
            : "Stop reminders about unfinished steps?"}
        </h1>
        <p className="lead">
          {failed
            ? "That did not work. Try again, or turn them off in Settings under Notifications."
            : about
              ? `${AGENT_NAME} emails you each morning the posts to share that day. This also stops his reminders about unfinished steps.`
              : `${AGENT_NAME} emails you when a step of hiring him waits, at most once a day.`}
        </p>
        <form action={turnRemindersOff.bind(null, token, about)}>
          <SubmitButton className="button">
            {about ? "Stop these emails" : "Turn these reminders off"}
          </SubmitButton>
        </form>
      </>
    );
  }

  return (
    <main className="hero">
      <div className="hero-copy">{body}</div>
      <Logo lockup="framed" className="hero-logo" />
    </main>
  );
}
