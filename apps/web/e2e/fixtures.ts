import { randomUUID } from "node:crypto";

import { test as base, expect, type Page } from "@playwright/test";

import { rejectNonEssentialCookies } from "./sign-up.ts";

// Load the Node seed and local Blob stand-in at runtime so Web's ES2017 compiler skips Core/database sources.
const seedModule = "../../../scripts/agent-db/seed-auth-fixtures.mjs";
const localBlobModule = "../../core/src/lib/evals/local-blob.ts";

const LOCAL_BLOB_CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, PUT, OPTIONS",
  "access-control-allow-headers": "*",
};

/**
 * When EVAL_LOCAL_BLOB_DIR is set, answers browser requests to the evals'
 * stand-in Blob host from disk so direct uploads and reads work without a real
 * Vercel Blob store. No-op when unset.
 */
async function installLocalBlobRoute(page: Page) {
  if (!process.env.EVAL_LOCAL_BLOB_DIR) return;
  const {
    BlobAccessError,
    BlobError,
    LOCAL_BLOB_HOST,
    readLocalBlob,
    writeLocalBlob,
  } = await import(localBlobModule);
  await page.route(`https://${LOCAL_BLOB_HOST}/**`, async (route) => {
    const request = route.request();
    const method = request.method();
    if (method === "OPTIONS") {
      await route.fulfill({ status: 204, headers: LOCAL_BLOB_CORS_HEADERS });
      return;
    }
    if (method === "PUT") {
      try {
        const headers = request.headers();
        const stored = await writeLocalBlob(
          request.url(),
          new Uint8Array(request.postDataBuffer() ?? []),
          headers["x-content-type"] ?? headers["content-type"] ?? null,
        );
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: LOCAL_BLOB_CORS_HEADERS,
          body: JSON.stringify(stored),
        });
      } catch (error) {
        if (!(error instanceof BlobError)) throw error;
        await route.fulfill({
          status: error instanceof BlobAccessError ? 403 : 400,
          contentType: "application/json",
          headers: LOCAL_BLOB_CORS_HEADERS,
          body: JSON.stringify({
            error: {
              message: error instanceof Error ? error.message : String(error),
            },
          }),
        });
      }
      return;
    }
    if (method !== "GET" && method !== "HEAD") {
      await route.fulfill({
        status: 405,
        contentType: "application/json",
        headers: { ...LOCAL_BLOB_CORS_HEADERS, allow: "GET, HEAD, PUT" },
        body: JSON.stringify({
          error: { message: `Method ${method} is not allowed` },
        }),
      });
      return;
    }
    const found = await readLocalBlob(request.url());
    if (!found) {
      await route.fulfill({
        status: 404,
        headers: LOCAL_BLOB_CORS_HEADERS,
        body: "Not found",
      });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: {
        ...LOCAL_BLOB_CORS_HEADERS,
        "content-type": found.contentType,
        "content-length": String(found.bytes.length),
      },
      body: method === "HEAD" ? undefined : found.bytes,
    });
  });
}

interface Credentials {
  email: string;
  password: string;
}

export function coreUrl(baseURL: string | undefined) {
  const core = new URL(process.env.CORE_APP_BASE_URL ?? "");
  if (
    !baseURL ||
    !["localhost", "127.0.0.1"].includes(core.hostname) ||
    core.hostname !== new URL(baseURL).hostname
  ) {
    throw new Error(
      "Seeded sign-in requires Web and Core on the same local host",
    );
  }
  return core;
}

export async function signIn(
  page: Page,
  baseURL: string,
  { email, password }: Credentials,
  organizationId?: string,
) {
  const core = coreUrl(baseURL);
  const post = async (path: string, data: object) => {
    const response = await page.request.post(new URL(path, core).href, {
      data,
      headers: { Origin: baseURL },
      maxRedirects: 0,
    });
    if (!response.ok())
      throw new Error(`Seeded ${path} failed (HTTP ${response.status()})`);
  };
  await post("/auth/sign-in/email", { email, password });
  if (organizationId)
    await post("/auth/organization/set-active", { organizationId });
}

/** Collects browser 5xx responses and console errors the local stack does not explain. */
export function watchConsole(
  page: Page,
  baseURL: string,
  notFound?: RegExp,
  conflict?: RegExp,
) {
  const errors: string[] = [];
  page.on("response", (response) => {
    if (response.status() >= 500) {
      const path = new URL(response.url()).pathname;
      // The nightly stack has no live Ably credentials.
      if (path === "/api/ably/auth" && response.status() === 502) return;
      errors.push(`HTTP ${response.status()} ${path}`);
    }
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    const url = message.location().url;
    if (
      notFound?.test(url) &&
      text.startsWith(
        "Failed to load resource: the server responded with a status of 404",
      )
    )
      return;
    if (
      conflict?.test(url) &&
      text.startsWith(
        "Failed to load resource: the server responded with a status of 409",
      )
    )
      return;
    // Local Next lacks Vercel analytics and disposable users lack avatars.
    if (
      text.startsWith(
        "Failed to load resource: the server responded with a status of 404",
      ) &&
      (/\/_vercel\/(speed-)?insights\/script\.js$/.test(url) ||
        url.startsWith("https://gravatar.com/avatar/"))
    )
      return;
    if (
      text.startsWith("Refused to execute script from") &&
      /\/_vercel\/(speed-)?insights\/script\.js'/.test(text)
    )
      return;
    if (
      url.startsWith(`${baseURL}/api/ably/auth?`) &&
      text.startsWith(
        "Failed to load resource: the server responded with a status of 502",
      )
    )
      return;
    // The seeded catalog agent has no server to answer for its input schema.
    if (
      url.includes("/e2e-catalog-agent/input-schema") &&
      text.startsWith(
        "Failed to load resource: the server responded with a status of 422",
      )
    )
      return;
    // Without Ably, every live-chat feature logs this same failure.
    if (text.includes("Ably auth failed (502):")) return;
    errors.push(url ? `${text} (${url})` : text);
  });
  return errors;
}

export const test = base.extend<{
  /** The seeded owner. `organization` makes "Test Studio" the active workspace.
   *  `personalWorkspace: false` seeds only the Organization (blocked Delete). */
  owner: {
    name?: string;
    teammate?: string;
    organization?: boolean;
    personalWorkspace?: boolean;
  };
  signedInPage: Page;
  /** A URL whose 404 the journey asks for on purpose. */
  notFound: RegExp | undefined;
  /** A URL whose 409 the journey triggers on purpose (e.g. duplicate Save as document). */
  conflict: RegExp | undefined;
  /** A second browser signed in as `owner.teammate`, in the same Organization. */
  teammatePage: Page;
  seeded: {
    owner: Credentials;
    teammate?: Credentials;
    organizationId: string;
  };
}>({
  owner: [{}, { option: true }],
  notFound: [undefined, { option: true }],
  conflict: [undefined, { option: true }],
  seeded: async ({ owner }, use) => {
    const { seedPlaywrightUser } = await import(seedModule);
    const { email, password, organizationId, teammate } =
      await seedPlaywrightUser(owner);
    await use({ owner: { email, password }, teammate, organizationId });
  },
  signedInPage: async (
    { page, baseURL, owner, seeded, notFound, conflict },
    use,
  ) => {
    coreUrl(baseURL);
    await installLocalBlobRoute(page);
    await signIn(
      page,
      baseURL!,
      seeded.owner,
      owner.organization ? seeded.organizationId : undefined,
    );
    const errors = watchConsole(page, baseURL!, notFound, conflict);
    await use(page);
    expect(errors).toEqual([]);
  },
  teammatePage: async (
    { browser, baseURL, viewport, isMobile, hasTouch, seeded },
    use,
  ) => {
    const context = await browser.newContext({
      baseURL,
      viewport,
      isMobile,
      hasTouch,
    });
    const page = await context.newPage();
    await installLocalBlobRoute(page);
    await signIn(page, baseURL!, seeded.teammate!, seeded.organizationId);
    const errors = watchConsole(page, baseURL!);
    await use(page);
    expect(errors).toEqual([]);
    await context.close();
  },
});

/** Phone and tablet act as touch devices, for journeys that open touch-only controls. */
export const touchBelowDesktop: Parameters<typeof base.use>[0] = {
  isMobile: async ({ viewport }, use) => use(viewport!.width < 1024),
  hasTouch: async ({ viewport }, use) => use(viewport!.width < 1024),
};

/** A new address whose emailed code is read from the disposable database. */
export async function createSeededMailbox() {
  const address = `e2e-new-${randomUUID()}@sokosumi.test`;
  const { readPlaywrightEmailCode } = await import(seedModule);
  return {
    address,
    async nextCode() {
      let code: string | null = null;
      await expect
        .poll(async () => (code = await readPlaywrightEmailCode(address)))
        .toMatch(/^\d{6}$/);
      return code!;
    },
  };
}

/** Signs up a new Organization via the seeded mailbox so setup creates credits, the invite link and the pre-approved vendor grant. */
export async function signUpWithSeededOrganization(
  page: Page,
  baseURL: string,
  size: string,
) {
  const mailbox = await createSeededMailbox();
  await page.goto(`${baseURL}/signin`);
  await rejectNonEssentialCookies(page);
  await page.getByRole("link", { name: "Register" }).click();
  await page.waitForURL((url) => /\/signup/.test(url.pathname));
  await page
    .getByRole("main")
    .getByRole("heading", { name: "Create your account" })
    .waitFor();
  await page.getByRole("textbox", { name: "Email" }).fill(mailbox.address);
  await page.getByRole("button", { name: "Continue with email" }).click();
  await page.getByRole("textbox", { name: "First name" }).fill("Ada");
  await page.getByRole("textbox", { name: "Last name" }).fill(size);
  await page
    .getByRole("textbox", { name: "Code from the email" })
    .pressSequentially(await mailbox.nextCode());
  await page.getByRole("button", { name: "Register" }).click();
  await page.waitForURL((url) => /\/setup$/.test(url.pathname));
  await page.getByRole("radio", { name: /Organization/ }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  const dialog = page.getByRole("dialog", { name: "Create organization" });
  await dialog.getByRole("textbox", { name: "Name" }).fill("Ada Test Studio");
  await dialog.getByRole("textbox", { name: "Website" }).fill("example.com");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await dialog.getByRole("heading", { name: "Your logo" }).waitFor();
  await dialog
    .getByRole("button", { name: /^(Skip for now|Continue)$/ })
    .click();
  await dialog.getByRole("button", { name: "Finish setup" }).click();
  await dialog.getByRole("button", { name: "Go to workspace" }).click();
  await page.waitForURL((url) => /\/setup\/assistant$/.test(url.pathname));
  await page.getByRole("link", { name: "Later" }).click();
  await page.waitForURL((url) => /^(\/|\/chat)$/.test(url.pathname));
}

/** The hireable Agent in the catalog. Call before anything reads the catalog. */
export async function seedCatalogAgent(): Promise<{ name: string }> {
  const { seedPlaywrightCatalogAgent } = await import(seedModule);
  return seedPlaywrightCatalogAgent();
}

/** A whitelisted Coworker with `tasks` capability. */
export async function seedCoworker(): Promise<{ id: string; name: string }> {
  const { seedPlaywrightCoworker } = await import(seedModule);
  return seedPlaywrightCoworker();
}

/** One credit ledger top-up row for the seeded owner and Organization. */
export async function seedTransaction(options: {
  email: string;
  organizationId: string;
}): Promise<{ id: string }> {
  const { seedPlaywrightTransaction } = await import(seedModule);
  return seedPlaywrightTransaction(options);
}

/** A third-party Coworker plus Tasks with a pending spend approval and an open Masumi dispute window. */
export async function seedCoworkerCreditSafety(options: {
  email: string;
  organizationId: string;
}): Promise<{
  coworkerName: string;
  approvalTaskId: string;
  disputeTaskId: string;
}> {
  const { seedPlaywrightCoworkerCreditSafety } = await import(seedModule);
  return seedPlaywrightCoworkerCreditSafety(options);
}

/** A whitelisted chat Coworker ("Hannah") with example first prompts. */
export async function seedChatCoworker(): Promise<{
  id: string;
  name: string;
}> {
  const { seedPlaywrightChatCoworker } = await import(seedModule);
  return seedPlaywrightChatCoworker();
}

/** A Project with NEEDS_APPROVAL Social posts (no time, no account). */
export async function seedSocialDrafts(options: {
  organizationId: string;
  ownerEmail: string;
  projectName?: string;
  texts?: string[];
}): Promise<{ projectId: string; projectName: string; postIds: string[] }> {
  const { seedPlaywrightSocialDrafts } = await import(seedModule);
  return seedPlaywrightSocialDrafts(options);
}

/** One completed free Job with the fixed catalog Agent for the seeded owner. */
export async function seedAgentJob(
  email: string,
): Promise<{ agentId: string; jobId: string; jobName: string }> {
  const { seedPlaywrightAgentJob } = await import(seedModule);
  return seedPlaywrightAgentJob(email);
}

export async function expectNoSidewaysScroll(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
    "the page scrolls sideways",
  ).toBeLessThanOrEqual(0);
}

/**
 * Page errors for journeys with too many document loads to count one by one.
 * Below 1024px, one React #418 per document load is the open hydration bug.
 */
export function collectPageErrors(page: Page, errors: string[] = []) {
  let excused = false;
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame())
      excused = false;
  });
  page.on("pageerror", ({ message }) => {
    const compact = (page.viewportSize()?.width ?? 0) < 1024;
    if (
      compact &&
      !excused &&
      message.startsWith("Minified React error #418;")
    ) {
      excused = true;
      return;
    }
    errors.push(message);
  });
  return errors;
}

/**
 * For a journey that reloads: without Ably, a reload can leave the SDK's auth
 * rejection unhandled. Every other page error stays.
 */
export function withoutAblyAuthErrors(errors: string[]) {
  return errors.filter(
    (message) => !message.includes("Ably auth failed (502):"),
  );
}

export async function openDocument(page: Page, path: string) {
  if (page.url() !== "about:blank") {
    await checkPageErrors(page);
    await page.clearPageErrors();
  }
  const response = await page.goto(path);
  expect(response?.ok(), `${path} status ${response?.status()}`).toBe(true);
}

export async function checkPageErrors(page: Page) {
  const info = test.info();
  const errors = await page.pageErrors();
  // Remove this exception once the compact layout hydrates cleanly.
  // Each page.goto hydrates a new document. Client-side transitions do not.
  if (info.project.name === "phone" || info.project.name === "tablet") {
    expect(errors.map((error) => error.message)).toEqual([
      expect.stringMatching(/^Minified React error #418;/),
    ]);
    info.annotations.push({
      type: "hydration",
      description: new URL(page.url()).pathname,
    });
  } else {
    expect(errors).toEqual([]);
  }
}
