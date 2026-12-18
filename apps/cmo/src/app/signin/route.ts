import { getAuth, sokosumiSignInRedirect } from "../../lib/auth";
import { signInRetryStep } from "../../lib/sign-in-retry";

/**
 * Sign in from a link, such as a button on cmo.xyz or an email, and the
 * second try `/login` starts after a sign in lost its state.
 */
export async function GET(request: Request): Promise<Response> {
  return (
    signInRetryStep(request) ??
    sokosumiSignInRedirect(getAuth(), request, { createAccount: false })
  );
}
