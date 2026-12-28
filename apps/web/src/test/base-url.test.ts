import assert from "node:assert/strict";
import { test } from "vitest";

import { VERCEL_PROJECTS } from "../../../../scripts/ci/vercel-deploy.mjs";
import { resolveBaseUrl, resolvePreviewCoreUrl } from "../../e2e/base-url.ts";

const PREVIEW = ".preview.sokosumi.com";
const MAINNET_APP = `https://sokosumi-app-mainnet-git-x${PREVIEW}`;
const MAINNET_CORE = `https://sokosumi-core-mainnet-git-x${PREVIEW}`;

test("requires E2E_BASE_URL", () => {
  assert.throws(() => resolveBaseUrl({}), /E2E_BASE_URL is required/);
  assert.throws(() => resolveBaseUrl({ E2E_BASE_URL: "  " }), /required/);
});

test("accepts preview and local hosts, returns the origin", () => {
  for (const url of [
    `${MAINNET_APP}/signin`,
    MAINNET_CORE,
    "https://sokosumi-app-mainnet-abc123.preview.sokosumi.com",
    "https://sokosumi-app-mainnet-git-fix-preprod-copy.preview.sokosumi.com",
    "https://web-abc.vercel.app",
    "http://127.0.0.1:3000",
    "http://localhost:3000",
  ]) {
    assert.equal(resolveBaseUrl({ E2E_BASE_URL: url }), new URL(url).origin);
  }
});

test("refuses the retired Preprod hosts", () => {
  for (const url of [
    "https://preprod.sokosumi.com",
    "https://sokosumi-app-preprod-git-x.preview.sokosumi.com/signin",
    "https://sokosumi-core-preprod-git-x.preview.sokosumi.com",
  ]) {
    assert.throws(
      () => resolveBaseUrl({ E2E_BASE_URL: url }),
      /retired Preprod/,
      url,
    );
  }
});

test("refuses production and unknown hosts", () => {
  for (const url of [
    "https://app.sokosumi.com",
    "https://sokosumi.com",
    "https://www.sokosumi.com",
    "https://sokosumi.com.evil.example",
    "https://example.com",
  ]) {
    assert.throws(
      () => resolveBaseUrl({ E2E_BASE_URL: url }),
      /not an allowed/,
      url,
    );
  }
});

test("refuses a value that is not a URL", () => {
  assert.throws(() => resolveBaseUrl({ E2E_BASE_URL: "nope" }), /not a URL/);
});

test("pairs only a Mainnet PR preview with its Core", () => {
  assert.equal(
    resolvePreviewCoreUrl(
      "https://sokosumi-app-mainnet-git-sokd-333-feature.preview.sokosumi.com",
    ),
    "https://sokosumi-core-mainnet-git-sokd-333-feature.preview.sokosumi.com",
  );
  assert.equal(
    resolvePreviewCoreUrl(
      "https://sokosumi-app-mainnet-git-fix-preprod-copy.preview.sokosumi.com",
    ),
    "https://sokosumi-core-mainnet-git-fix-preprod-copy.preview.sokosumi.com",
  );
});

test("pairs no Core outside a PR preview", () => {
  for (const url of [
    "https://preprod.sokosumi.com",
    "https://sokosumi-app-preprod-git-x.preview.sokosumi.com",
    "https://sokosumi-core-preprod-git-x.preview.sokosumi.com",
    "https://sokosumi-app-mainnet-abc123.preview.sokosumi.com",
    "https://web-abc.vercel.app",
    "http://localhost:3000",
    "https://app.sokosumi.com",
    MAINNET_CORE,
    "http://sokosumi-app-mainnet-git-x.preview.sokosumi.com",
    "https://sokosumi-app-mainnet-git-x.preview.sokosumi.com.evil.example",
  ]) {
    assert.throws(() => resolvePreviewCoreUrl(url), /needs a PR preview/, url);
  }
});

test("accepts every preview project and pairs only the Web app with its Core", () => {
  const { web, core } = VERCEL_PROJECTS.mainnet;
  for (const projects of Object.values(VERCEL_PROJECTS)) {
    for (const { name } of Object.values(projects)) {
      const url = `https://${name}-git-x${PREVIEW}`;
      assert.equal(resolveBaseUrl({ E2E_BASE_URL: url }), url);
      if (name === web.name) {
        assert.equal(
          resolvePreviewCoreUrl(url),
          `https://${core.name}-git-x${PREVIEW}`,
        );
      } else {
        assert.throws(
          () => resolvePreviewCoreUrl(url),
          /needs a PR preview/,
          url,
        );
      }
    }
  }
});
