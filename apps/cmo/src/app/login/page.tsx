import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { SignInProblem } from "../../components/sign-in-problem";
import { getAuth } from "../../lib/auth";
import {
  CMO_SIGN_IN_ERROR,
  SIGN_IN_STATE_ERRORS,
} from "../../lib/sign-in-errors";
import { SIGN_IN_RETRY_PATH, signInWasRetried } from "../../lib/sign-in-retry";
import { signIn } from "../actions";

/** Kept out of search. */
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

interface LoginPageProps {
  searchParams: Promise<{
    error?: string | string[];
    retried?: string | string[];
  }>;
}

/**
 * Where a failed sign in lands. Without an error there is nothing to say, so
 * it goes straight on to Sokosumi's Log in. A sign in that lost its state is
 * started again once before the page says so: the person is usually signed in
 * to Sokosumi by then, and the second try brings them straight in.
 */
export default async function LoginPage({ searchParams }: LoginPageProps) {
  // Read the request first: it marks the page dynamic before getAuth reads
  // secrets that a build does not have.
  const requestHeaders = await headers();
  const session = await getAuth().api.getSession({ headers: requestHeaders });
  const { error: raw, retried } = await searchParams;
  const error = Array.isArray(raw) ? raw[0] : raw;
  // Home sends a session Core refuses here; sending it home again would loop.
  if (session && error !== CMO_SIGN_IN_ERROR.signedOut) redirect("/");
  if (!error) redirect("/signin");
  if (
    SIGN_IN_STATE_ERRORS.has(error) &&
    retried === undefined &&
    !signInWasRetried(requestHeaders)
  ) {
    redirect(SIGN_IN_RETRY_PATH);
  }
  return <SignInProblem error={error} signIn={signIn} />;
}
