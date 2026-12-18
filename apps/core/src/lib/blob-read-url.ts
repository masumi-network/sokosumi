import { issueSignedToken, presignUrl } from "@vercel/blob";

/** A short-lived read capability for one object in the caller's private store. */
export async function privateBlobReadUrl(
  pathname: string,
  token: string,
  validMs: number,
): Promise<string> {
  const validUntil = Date.now() + validMs;
  const signedToken = await issueSignedToken({
    token,
    pathname,
    operations: ["get"],
    validUntil,
  });
  const { presignedUrl } = await presignUrl(signedToken, {
    operation: "get",
    pathname,
    access: "private",
    validUntil,
  });
  return presignedUrl;
}

type Delegation = Awaited<ReturnType<typeof issueSignedToken>>;

/** One store-wide read delegation per store token, shared by this process. */
const delegations = new Map<string, Promise<Delegation>>();

/**
 * Read delegations for a whole store live twice as long as the URLs signed
 * under them, so one issuance serves every page of a review session while
 * each URL still gets its full `validMs`.
 */
function storeReadDelegation(
  token: string,
  validMs: number,
): Promise<Delegation> {
  const cached = delegations.get(token);
  if (cached) {
    return cached.then((delegation) =>
      delegation.validUntil - Date.now() >= validMs
        ? delegation
        : issueStoreReadDelegation(token, validMs, cached),
    );
  }
  return issueStoreReadDelegation(token, validMs, undefined);
}

function issueStoreReadDelegation(
  token: string,
  validMs: number,
  stale: Promise<Delegation> | undefined,
): Promise<Delegation> {
  const current = delegations.get(token);
  // Another request already replaced the stale delegation.
  if (current && current !== stale) return current;
  const issued = issueSignedToken({
    token,
    pathname: "*",
    operations: ["get"],
    validUntil: Date.now() + 2 * validMs,
  });
  delegations.set(token, issued);
  issued.catch(() => {
    if (delegations.get(token) === issued) delegations.delete(token);
  });
  return issued;
}

/**
 * Short-lived read URLs for many objects of one private store, in order,
 * signed locally under one cached store-wide read delegation. Each URL's
 * signature covers its own pathname.
 */
export async function privateBlobReadUrls(
  pathnames: readonly string[],
  token: string,
  validMs: number,
): Promise<string[]> {
  if (pathnames.length === 0) return [];
  const delegation = await storeReadDelegation(token, validMs);
  const validUntil = Date.now() + validMs;
  return Promise.all(
    pathnames.map(async (pathname) => {
      const { presignedUrl } = await presignUrl(delegation, {
        operation: "get",
        pathname,
        access: "private",
        validUntil,
      });
      return presignedUrl;
    }),
  );
}
