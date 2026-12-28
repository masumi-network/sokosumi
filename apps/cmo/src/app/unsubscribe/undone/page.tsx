import type { Metadata } from "next";

import { Logo } from "../../../components/logo";
import { AGENT_NAME } from "../../../lib/agent";

/** Kept out of search. */
export const metadata: Metadata = {
  title: "Reminders on | CMO.XYZ",
  robots: { index: false, follow: false },
};

/** After the unsubscribe page's undo. */
export default function UnsubscribeUndonePage() {
  return (
    <main className="hero">
      <div className="hero-copy">
        <h1>Reminders are back on.</h1>
        <p className="lead">
          {AGENT_NAME} emails you when a step of hiring him waits, at most once
          a day.
        </p>
        <a className="button" href="/">
          Open CMO.XYZ
        </a>
      </div>
      <Logo lockup="framed" className="hero-logo" />
    </main>
  );
}
