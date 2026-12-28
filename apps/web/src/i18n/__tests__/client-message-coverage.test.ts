import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import * as bags from "@/i18n/message-namespaces";

import en from "../../../messages/en.json";
import {
  type DynamicNamespace,
  exportedStringConstants,
  findMessageGaps,
} from "./client-message-coverage";
import { messagePathsInSource } from "./client-message-paths";

const SRC_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

/** tsconfig `paths`, most specific first. */
const ALIASES = [
  ["@/app/", "app/(app)/"],
  ["@/auth/", "app/(auth)/"],
  ["@/api/", "app/api/"],
  ["@/", ""],
] as const;

/** Hooks that take a namespace the way `useTranslations` does. */
const TRANSLATION_HOOKS = ["useTranslations", "useSeoResultTranslations"];

/**
 * Client modules whose namespace is not a literal. A route that renders one
 * needs every namespace the route's own files pass it, plus `always`.
 */
const DYNAMIC_NAMESPACES: Record<string, DynamicNamespace> = {
  "app/(auth)/components/form/form-fields.tsx": { passedAs: "namespace" },
  "components/billing/stripe-billing-information-content.tsx": {
    passedAs: "translationNamespace",
  },
  "components/coworker-access/coworker-access-list.tsx": {
    passedAs: "namespace",
  },
  "components/coworker-access/workspace-access-row.tsx": {
    passedAs: "statusNamespace",
  },
  "components/vendor-grants/vendor-grant-create-form.tsx": {
    passedAs: "namespace",
  },
  "components/vendor-grants/vendor-grant-vendor-list.tsx": {
    passedAs: "namespace",
  },
  "hooks/use-files-archive-download.ts": {
    passedAs: "useFilesArchiveDownload",
    always: ["Components.FilesArchive"],
  },
  // Its callers are read as translation hooks (TRANSLATION_HOOKS).
  "i18n/use-seo-result-translations.tsx": {},
  // Notification keys come from Core: `Library.Notifications.*` or `notifications.*`.
  "lib/utils/notification-message.ts": { always: ["Library", "notifications"] },
};

describe("client message bags", () => {
  it("ship every message path a route's client components read", () => {
    const gaps = findMessageGaps({
      srcDir: SRC_DIR,
      aliases: ALIASES,
      translationHooks: TRANSLATION_HOOKS,
      dynamicNamespaces: DYNAMIC_NAMESPACES,
      bags,
      catalog: en,
    });

    expect(gaps).toEqual([]);
    // Reads all of src: 2 to 4 s in CI, over 6 s when file reads or CPU stall.
  }, 20_000);

  it("names only modules that still read a dynamic namespace", () => {
    const constants = exportedStringConstants(SRC_DIR);
    const stale = Object.keys(DYNAMIC_NAMESPACES).filter((relative) => {
      const file = path.join(SRC_DIR, relative);
      return (
        !fs.existsSync(file) ||
        messagePathsInSource(
          fs.readFileSync(file, "utf8"),
          constants,
          TRANSLATION_HOOKS,
        ).unresolved.length === 0
      );
    });

    expect(stale).toEqual([]);
  });
});

describe("findMessageGaps", () => {
  const CATALOG = {
    Shell: { title: "Home" },
    Seo: { title: "SEO" },
    Grants: { title: "Grants" },
    Other: { title: "Other" },
  };
  const CLIENT_SEO = `"use client";
    import { useTranslations } from "next-intl";
    export function SeoTitle() {
      const t = useTranslations("Seo");
      return t("title");
    }`;
  const GRANT_LIST = `"use client";
    import { useTranslations } from "next-intl";
    export function GrantList({ namespace }) {
      const t = useTranslations(namespace);
      return t("title");
    }`;
  let root: string | undefined;

  afterEach(() => {
    if (root) {
      fs.rmSync(root, { recursive: true, force: true });
      root = undefined;
    }
  });

  function gapsIn(files: Record<string, string>) {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "message-coverage-"));
    for (const [file, source] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), source);
    }
    return findMessageGaps({
      srcDir: root,
      aliases: [["@/", ""]],
      translationHooks: ["useTranslations"],
      dynamicNamespaces: { "grant-list.tsx": { passedAs: "namespace" } },
      bags: {},
      catalog: CATALOG,
    });
  }

  it("credits a layout's bag only to children it wraps", () => {
    const gaps = gapsIn({
      "seo-title.tsx": CLIENT_SEO,
      "app/seo/layout.tsx": `
        export default function Layout({ children }) {
          return (
            <>
              <ClientMessageBoundary paths={["Seo"]}><aside /></ClientMessageBoundary>
              {children}
            </>
          );
        }`,
      "app/seo/page.tsx": `
        import { SeoTitle } from "@/seo-title";
        export default function Page() { return <SeoTitle />; }`,
    });

    expect(gaps).toEqual([
      "seo/layout.tsx: renders children outside its ClientMessageBoundary; wrap every branch that renders it",
      "seo/page.tsx → seo-title.tsx: Seo.title",
    ]);
  });

  it("fails a layout that returns its children unwrapped on one branch", () => {
    const gaps = gapsIn({
      "seo-title.tsx": CLIENT_SEO,
      "app/seo/layout.tsx": `
        export default function Layout({ children, plain }) {
          if (plain) return children;
          return (
            <ClientMessageBoundary paths={["Seo"]}>{children}</ClientMessageBoundary>
          );
        }`,
      "app/seo/page.tsx": `
        import { SeoTitle } from "@/seo-title";
        export default function Page() { return <SeoTitle />; }`,
    });

    expect(gaps).toEqual([
      "seo/layout.tsx: renders children outside its ClientMessageBoundary; wrap every branch that renders it",
      "seo/page.tsx → seo-title.tsx: Seo.title",
    ]);
  });

  it("checks a component against every bag it renders under", () => {
    const gaps = gapsIn({
      "seo-title.tsx": CLIENT_SEO,
      "app/seo/page.tsx": `
        import { SeoTitle } from "@/seo-title";
        export default function Page() {
          return (
            <>
              <ClientMessageBoundary paths={["Seo"]}><SeoTitle /></ClientMessageBoundary>
              <ClientMessageBoundary paths={["Other"]}><SeoTitle /></ClientMessageBoundary>
            </>
          );
        }`,
    });

    expect(gaps).toEqual(["seo/page.tsx → seo-title.tsx: Seo.title"]);
  });

  it("credits a page's bag only to what it wraps", () => {
    const gaps = gapsIn({
      "seo-title.tsx": CLIENT_SEO,
      "other.tsx": CLIENT_SEO.replace("SeoTitle", "Other"),
      "app/seo/page.tsx": `
        import { Other } from "@/other";
        import { SeoTitle } from "@/seo-title";
        export default function Page() {
          return (
            <>
              <ClientMessageBoundary paths={["Seo"]}><SeoTitle /></ClientMessageBoundary>
              <Other />
            </>
          );
        }`,
    });

    expect(gaps).toEqual(["seo/page.tsx → other.tsx: Seo.title"]);
  });

  it("reads a namespace a caller passes through a constant", () => {
    const gaps = gapsIn({
      "grant-list.tsx": GRANT_LIST,
      "app/grants/page.tsx": `
        import { GrantList } from "@/grant-list";
        const NAMESPACE = "Grants";
        export default function Page() {
          return (
            <ClientMessageBoundary paths={["Other"]}>
              <GrantList namespace="Other" />
              <GrantList namespace={NAMESPACE} />
            </ClientMessageBoundary>
          );
        }`,
    });

    expect(gaps).toEqual(["grants/page.tsx → grant-list.tsx: Grants"]);
  });

  it("fails on a namespace expression it cannot read", () => {
    const gaps = gapsIn({
      "grant-list.tsx": GRANT_LIST,
      "app/grants/page.tsx": `
        import { GrantList } from "@/grant-list";
        export default function Page({ kind }) {
          return (
            <ClientMessageBoundary paths={["Grants", "Other"]}>
              <GrantList namespace={pickNamespace(kind)} />
            </ClientMessageBoundary>
          );
        }`,
    });

    expect(gaps).toEqual([
      "grants/page.tsx → grant-list.tsx: unresolved namespace={pickNamespace(kind)} in app/grants/page.tsx; pass a string literal or a top-level UPPER_CASE string constant",
    ]);
  });

  it("fails on a lowercase constant that shares the prop's name", () => {
    const gaps = gapsIn({
      "grant-list.tsx": GRANT_LIST,
      "app/grants/page.tsx": `
        import { GrantList } from "@/grant-list";
        const namespace = "Grants";
        export default function Page() {
          return (
            <ClientMessageBoundary paths={["Other"]}>
              <GrantList namespace={namespace} />
            </ClientMessageBoundary>
          );
        }`,
    });

    expect(gaps).toEqual([
      "grants/page.tsx → grant-list.tsx: unresolved namespace={namespace} in app/grants/page.tsx; pass a string literal or a top-level UPPER_CASE string constant",
    ]);
  });

  it("fails on a spread that can carry the namespace", () => {
    const gaps = gapsIn({
      "grant-list.tsx": GRANT_LIST,
      "app/grants/page.tsx": `
        import { GrantList } from "@/grant-list";
        const props = { namespace: "Grants" };
        export default function Page() {
          return (
            <ClientMessageBoundary paths={["Other"]}>
              <GrantList namespace="Other" {...props} />
            </ClientMessageBoundary>
          );
        }`,
    });

    expect(gaps).toEqual([
      "grants/page.tsx → grant-list.tsx: spreads props into <GrantList> in app/grants/page.tsx; pass namespace after the spread",
    ]);
  });
});
