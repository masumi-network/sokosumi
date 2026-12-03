import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { describe, it, vi } from "vitest";

import {
  applyTurnstileTestKeys,
  bootstrapLocalEnv,
  DEFAULT_BETTER_AUTH_SECRET,
  isPlaceholderValue,
  parsePrimaryWorktreePath,
  readEnvValue,
  resolvePrimaryEnvRoot,
  sanitizeEnvContents,
  shouldReusePrimaryEnv,
} from "./bootstrap.mjs";

const dotenv = createRequire(
  new URL("../../apps/core/package.json", import.meta.url),
)("dotenv");

describe("isPlaceholderValue", () => {
  it("detects angle-bracket examples", () => {
    assert.equal(isPlaceholderValue("<your-resend-api-key>"), true);
    assert.equal(
      isPlaceholderValue('"<replace-with-your-google-client-id>"'),
      true,
    );
    assert.equal(isPlaceholderValue("ak_live_real"), false);
    assert.equal(
      isPlaceholderValue("https://payment.masumi.network/api/v1"),
      false,
    );
  });
});

describe("sanitizeEnvContents", () => {
  it("comments BETTER_AUTH_COOKIE_DOMAIN when set", () => {
    const out = sanitizeEnvContents(
      'BETTER_AUTH_COOKIE_DOMAIN="sokosumi.com"\nPORT="8787"\n',
    );
    assert.match(out, /^# BETTER_AUTH_COOKIE_DOMAIN=/m);
    assert.doesNotMatch(out, /^BETTER_AUTH_COOKIE_DOMAIN=/m);
    assert.match(out, /^PORT="8787"$/m);
  });

  it("omits COMPOSIO_API_KEY unless it starts with ak_", () => {
    const placeholder = sanitizeEnvContents(
      'COMPOSIO_API_KEY="<composio-api-key>"\n',
    );
    assert.match(placeholder, /^# COMPOSIO_API_KEY=/m);

    const dummy = sanitizeEnvContents(
      "COMPOSIO_API_KEY=dummy-composio-api-key\n",
    );
    assert.match(dummy, /^# COMPOSIO_API_KEY=/m);

    const ok = sanitizeEnvContents("COMPOSIO_API_KEY=ak_test_123\n");
    assert.match(ok, /^COMPOSIO_API_KEY=ak_test_123$/m);
  });

  it("rewrites docker DATABASE_URL host to localhost", () => {
    const out = sanitizeEnvContents(
      'DATABASE_URL="postgresql://sokosumi:sokosumi@sokosumi:5432/core?schema=public"\n',
    );
    assert.match(out, /@localhost:5432/);
    assert.doesNotMatch(out, /@sokosumi:5432/);
  });

  it("comments optional URL placeholders instead of dummy strings", () => {
    const out = sanitizeEnvContents(
      "NEXT_PUBLIC_SENTRY_DSN=<your-sentry-dsn>\n",
    );
    assert.match(out, /^# NEXT_PUBLIC_SENTRY_DSN=/m);
    assert.doesNotMatch(out, /^NEXT_PUBLIC_SENTRY_DSN=/m);
  });

  it("keeps empty optional values empty", () => {
    const out = sanitizeEnvContents(
      'JOB_FAILURE_NOTIFICATION_EMAILS=""\nBLOB_WEBHOOK_PUBLIC_KEY=""\n',
    );
    assert.match(out, /^JOB_FAILURE_NOTIFICATION_EMAILS=""$/m);
    assert.match(out, /^BLOB_WEBHOOK_PUBLIC_KEY=""$/m);
  });

  it("fills required placeholders with dummies that pass Zod", () => {
    const out = sanitizeEnvContents(
      [
        'RESEND_API_KEY="<your-resend-api-key>"',
        'ABLY_PUBLISH_ONLY_KEY="<your-ably-publish-only-key>"',
        "",
      ].join("\n"),
    );
    assert.match(out, /^RESEND_API_KEY="dummy-resend-api-key"$/m);
    assert.match(out, /^ABLY_PUBLISH_ONLY_KEY="dummy-ably-publish-only-key"$/m);
  });
});

describe("bootstrapLocalEnv", () => {
  it("creates .env from examples and sanitizes both apps", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "sokosumi-env-"));
    await mkdir(path.join(root, "apps", "core"), { recursive: true });
    await mkdir(path.join(root, "apps", "web"), { recursive: true });
    await writeFile(
      path.join(root, "apps", "core", ".env.example"),
      [
        'BETTER_AUTH_SECRET="core-secret"',
        'BETTER_AUTH_COOKIE_DOMAIN="sokosumi.com"',
        'COMPOSIO_API_KEY="<composio-api-key>"',
        'DATABASE_URL="postgresql://sokosumi:sokosumi@sokosumi:5432/core?schema=public"',
        "",
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      path.join(root, "apps", "web", ".env.example"),
      [
        'APP_SIGNING_SECRET="<app-signing-secret>"',
        "NEXT_PUBLIC_SENTRY_DSN=<your-sentry-dsn>",
        'CORE_APP_BASE_URL="http://localhost:8787"',
        "",
      ].join("\n"),
      "utf8",
    );

    const paths = await bootstrapLocalEnv(root);
    const core = await readFile(paths.core, "utf8");
    const web = await readFile(paths.web, "utf8");

    assert.match(core, /^BETTER_AUTH_SECRET="core-secret"$/m);
    assert.match(core, /^# BETTER_AUTH_COOKIE_DOMAIN=/m);
    assert.match(core, /^# COMPOSIO_API_KEY=/m);
    assert.match(core, /@localhost:5432/);
    assert.match(web, /^APP_SIGNING_SECRET="dummy-app-signing-secret"$/m);
    assert.match(web, /^# NEXT_PUBLIC_SENTRY_DSN=/m);
    assert.match(web, /^CORE_APP_BASE_URL="http:\/\/localhost:8787"$/m);
    assert.equal(paths.reusedFrom, null);
  });
});

describe("shouldReusePrimaryEnv", () => {
  it("reuses when worktree .env is missing, placeholder, or the example secret", () => {
    assert.equal(shouldReusePrimaryEnv(null), true);
    assert.equal(
      shouldReusePrimaryEnv('BETTER_AUTH_SECRET="<replace-me>"\n'),
      true,
    );
    assert.equal(
      shouldReusePrimaryEnv(
        `BETTER_AUTH_SECRET="${DEFAULT_BETTER_AUTH_SECRET}"\n`,
      ),
      true,
    );
  });

  it("leaves a worktree .env that already has a unique secret", () => {
    assert.equal(
      shouldReusePrimaryEnv('BETTER_AUTH_SECRET="machine-local-secret"\n'),
      false,
    );
  });
});

describe("parsePrimaryWorktreePath", () => {
  it("returns the first listed worktree when this checkout is a linked worktree", () => {
    const porcelain = [
      "worktree /Users/x/src/sokosumi",
      "HEAD abc",
      "branch refs/heads/main",
      "",
      "worktree /Users/x/src/sokosumi/.worktrees/chore-foo",
      "HEAD def",
      "branch refs/heads/chore-foo",
      "",
    ].join("\n");
    assert.equal(
      parsePrimaryWorktreePath(
        porcelain,
        "/Users/x/src/sokosumi/.worktrees/chore-foo",
      ),
      "/Users/x/src/sokosumi",
    );
  });

  it("returns null on the primary checkout or a single worktree", () => {
    assert.equal(
      parsePrimaryWorktreePath(
        "worktree /Users/x/src/sokosumi\nHEAD abc\n",
        "/Users/x/src/sokosumi",
      ),
      null,
    );
    assert.equal(
      parsePrimaryWorktreePath(
        [
          "worktree /Users/x/src/sokosumi",
          "worktree /Users/x/src/sokosumi/.worktrees/chore-foo",
        ].join("\n"),
        "/Users/x/src/sokosumi",
      ),
      null,
    );
  });
});

describe("resolvePrimaryEnvRoot", () => {
  it("reads .git/grok-worktree-source when the primary has core .env", async () => {
    const primary = await mkdtemp(path.join(tmpdir(), "sokosumi-primary-"));
    const worktree = await mkdtemp(path.join(tmpdir(), "sokosumi-wt-"));
    await mkdir(path.join(primary, "apps", "core"), { recursive: true });
    await mkdir(path.join(worktree, ".git"), { recursive: true });
    await writeFile(
      path.join(primary, "apps", "core", ".env"),
      'BETTER_AUTH_SECRET="from-primary"\n',
      "utf8",
    );
    await writeFile(
      path.join(worktree, ".git", "grok-worktree-source"),
      `${primary}\n`,
      "utf8",
    );

    assert.equal(await resolvePrimaryEnvRoot(worktree), primary);
  });
});

describe("bootstrapLocalEnv primary reuse", () => {
  async function seedExampleApps(root) {
    await mkdir(path.join(root, "apps", "core"), { recursive: true });
    await mkdir(path.join(root, "apps", "web"), { recursive: true });
    await writeFile(
      path.join(root, "apps", "core", ".env.example"),
      `BETTER_AUTH_SECRET="${DEFAULT_BETTER_AUTH_SECRET}"\nDATABASE_URL="postgresql://sokosumi:sokosumi@sokosumi:5432/core"\n`,
      "utf8",
    );
    await writeFile(
      path.join(root, "apps", "web", ".env.example"),
      'APP_SIGNING_SECRET="<app-signing-secret>"\n',
      "utf8",
    );
  }

  it.each(["primary", "existing"])(
    "keeps runtime classification out of %s Core settings only",
    async (source) => {
      const root = await mkdtemp(path.join(tmpdir(), "sokosumi-runtime-"));
      try {
        const primary = path.join(root, "primary");
        const worktree = path.join(root, "worktree");
        await seedExampleApps(primary);
        await seedExampleApps(worktree);
        await mkdir(path.join(worktree, ".git"));
        await writeFile(
          path.join(worktree, ".git/grok-worktree-source"),
          primary,
        );
        const settings = [
          "BETTER_AUTH_SECRET=local-fixture",
          "CI=",
          'DESCRIPTION="first',
          'NODE_ENV=inside-description"',
          "LABEL: ",
          "NODE_ENV=development",
          "  export NODE_ENV = production",
          "VERCEL_ENV: preview",
          "VERCEL_ENV=`first",
          "second`",
          "",
        ].join("\n");
        const from = source === "primary" ? primary : worktree;
        for (const app of ["core", "web"])
          await writeFile(path.join(from, "apps", app, ".env"), settings);

        const paths = await bootstrapLocalEnv(worktree);
        const core = await readFile(paths.core, "utf8");
        assert.equal(paths.reusedFrom, source === "primary" ? primary : null);
        assert.equal(await readFile(paths.web, "utf8"), settings);
        assert.equal(Object.hasOwn(parseEnv(core), "NODE_ENV"), false);
        assert.equal(Object.hasOwn(parseEnv(core), "VERCEL_ENV"), false);
        assert.deepEqual(dotenv.parse(core), {
          BETTER_AUTH_SECRET: "local-fixture",
          CI: "",
          LABEL: "",
          DESCRIPTION: "first\nNODE_ENV=inside-description",
        });
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    },
  );

  it("preserves a large CRLF file while omitting its Core runtime assignment", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "sokosumi-runtime-"));
    try {
      await seedExampleApps(root);
      const comments = "# local settings\r\n".repeat(50_000);
      const content = `${comments}NODE_ENV=test\r\nCI=local\r\n`;
      await writeFile(path.join(root, "apps/core/.env.example"), content);
      const paths = await bootstrapLocalEnv(root);
      assert.equal(
        await readFile(paths.core, "utf8"),
        `${comments}# NODE_ENV=  # Core runtime classification comes from the process\r\nCI=local\r\n`,
      );
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("refuses conflicting loader interpretations and preserves the source text", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "sokosumi-runtime-"));
    try {
      await seedExampleApps(root);
      const content = "LABEL:\r\nNODE_ENV=label-text\r\n";
      await writeFile(path.join(root, "apps/core/.env.example"), content);
      assert.equal(dotenv.parse(content).LABEL, "NODE_ENV=label-text");
      assert.equal(parseEnv(content).NODE_ENV, "label-text");
      await assert.rejects(bootstrapLocalEnv(root), {
        message:
          "Cannot write Core settings: NODE_ENV must come from the process.",
      });
      await assert.rejects(readFile(path.join(root, "apps/core/.env")), {
        code: "ENOENT",
      });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it.each(["\n", "\r\n", "\r"])(
    "preserves ordinary settings for both Core loaders with line ending %j",
    async (eol) => {
      const root = await mkdtemp(path.join(tmpdir(), "sokosumi-runtime-"));
      try {
        await seedExampleApps(root);
        for (const quote of ["", "'", '"', "`"]) {
          const content = [
            "# local settings",
            `LABEL=${quote}local value${quote}`,
            "CI=",
            "export NODE_ENV = test # local",
            "NODE_ENV=test",
            "VERCEL_ENV: local",
            'DETAIL="first',
            'second"',
            "",
          ].join(eol);
          for (const app of ["core", "web"])
            await writeFile(path.join(root, "apps", app, ".env"), content);

          const paths = await bootstrapLocalEnv(root);
          const written = await readFile(paths.core, "utf8");
          assert.equal(await readFile(paths.web, "utf8"), content);
          for (const parse of [dotenv.parse, parseEnv]) {
            const actual = parse(written);
            const original = parse(content);
            assert.equal(Object.hasOwn(actual, "NODE_ENV"), false);
            assert.equal(Object.hasOwn(actual, "VERCEL_ENV"), false);
            for (const key of ["LABEL", "CI", "DETAIL"])
              assert.equal(actual[key], original[key]);
          }
        }
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    },
  );

  it.each(["VERCEL_ENV", "CI"])(
    "refuses to write when dotenv reports a conflicting %s",
    async (key) => {
      const root = await mkdtemp(path.join(tmpdir(), "sokosumi-runtime-"));
      const parser = vi.spyOn(dotenv, "parse");
      try {
        await seedExampleApps(root);
        const core = path.join(root, "apps/core/.env");
        const example = path.join(root, "apps/core/.env.example");
        await writeFile(example, "NODE_ENV=test\nCI=\n");
        parser.mockReturnValueOnce({ [key]: "private-fixture" });
        await assert.rejects(bootstrapLocalEnv(root), {
          message:
            key === "CI"
              ? "Cannot write Core settings: CI must be preserved."
              : `Cannot write Core settings: ${key} must come from the process.`,
        });
        for (const file of [core, path.join(root, "apps/web/.env")])
          await assert.rejects(readFile(file), { code: "ENOENT" });
      } finally {
        parser.mockRestore();
        await rm(root, { force: true, recursive: true });
      }
    },
  );

  it("copies primary .env when the worktree has no .env", async () => {
    const primary = await mkdtemp(path.join(tmpdir(), "sokosumi-primary-"));
    const worktree = await mkdtemp(path.join(tmpdir(), "sokosumi-wt-"));
    await seedExampleApps(worktree);
    await mkdir(path.join(primary, "apps", "core"), { recursive: true });
    await mkdir(path.join(primary, "apps", "web"), { recursive: true });
    await mkdir(path.join(worktree, ".git"), { recursive: true });
    await writeFile(
      path.join(primary, "apps", "core", ".env"),
      [
        'BETTER_AUTH_SECRET="primary-secret"',
        'DATABASE_URL="postgresql://neondb_owner@db.example/neondb"',
        'BETTER_AUTH_COOKIE_DOMAIN="sokosumi.com"',
        "",
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      path.join(primary, "apps", "web", ".env"),
      'APP_SIGNING_SECRET="stale-web-secret"\n',
      "utf8",
    );
    await writeFile(
      path.join(worktree, ".git", "grok-worktree-source"),
      `${primary}\n`,
      "utf8",
    );

    const paths = await bootstrapLocalEnv(worktree);
    const core = await readFile(paths.core, "utf8");
    const web = await readFile(paths.web, "utf8");

    assert.equal(paths.reusedFrom, primary);
    assert.match(core, /^BETTER_AUTH_SECRET="primary-secret"$/m);
    assert.match(core, /neondb_owner@db.example/);
    assert.match(core, /^# BETTER_AUTH_COOKIE_DOMAIN=/m);
    assert.match(web, /^APP_SIGNING_SECRET="stale-web-secret"$/m);
  });

  it("replaces a worktree .env that still has the example secret", async () => {
    const primary = await mkdtemp(path.join(tmpdir(), "sokosumi-primary-"));
    const worktree = await mkdtemp(path.join(tmpdir(), "sokosumi-wt-"));
    await seedExampleApps(worktree);
    await mkdir(path.join(primary, "apps", "core"), { recursive: true });
    await mkdir(path.join(primary, "apps", "web"), { recursive: true });
    await mkdir(path.join(worktree, ".git"), { recursive: true });
    await writeFile(
      path.join(primary, "apps", "core", ".env"),
      'BETTER_AUTH_SECRET="primary-secret"\n',
      "utf8",
    );
    await writeFile(
      path.join(primary, "apps", "web", ".env"),
      'APP_SIGNING_SECRET="primary-secret"\n',
      "utf8",
    );
    await writeFile(
      path.join(worktree, "apps", "core", ".env"),
      `BETTER_AUTH_SECRET="${DEFAULT_BETTER_AUTH_SECRET}"\n`,
      "utf8",
    );
    await writeFile(
      path.join(worktree, ".git", "grok-worktree-source"),
      `${primary}\n`,
      "utf8",
    );

    const paths = await bootstrapLocalEnv(worktree);
    const core = await readFile(paths.core, "utf8");

    assert.equal(paths.reusedFrom, primary);
    assert.match(core, /^BETTER_AUTH_SECRET="primary-secret"$/m);
  });

  it("does not clobber a worktree .env that already has a unique secret", async () => {
    const primary = await mkdtemp(path.join(tmpdir(), "sokosumi-primary-"));
    const worktree = await mkdtemp(path.join(tmpdir(), "sokosumi-wt-"));
    await seedExampleApps(worktree);
    await mkdir(path.join(primary, "apps", "core"), { recursive: true });
    await mkdir(path.join(worktree, ".git"), { recursive: true });
    await writeFile(
      path.join(primary, "apps", "core", ".env"),
      'BETTER_AUTH_SECRET="primary-secret"\n',
      "utf8",
    );
    await writeFile(
      path.join(worktree, "apps", "core", ".env"),
      'BETTER_AUTH_SECRET="worktree-own-secret"\n',
      "utf8",
    );
    await writeFile(
      path.join(worktree, "apps", "web", ".env"),
      'APP_SIGNING_SECRET="worktree-own-secret"\n',
      "utf8",
    );
    await writeFile(
      path.join(worktree, ".git", "grok-worktree-source"),
      `${primary}\n`,
      "utf8",
    );

    const paths = await bootstrapLocalEnv(worktree);
    const core = await readFile(paths.core, "utf8");

    assert.equal(paths.reusedFrom, null);
    assert.match(core, /^BETTER_AUTH_SECRET="worktree-own-secret"$/m);
  });
});

describe("applyTurnstileTestKeys", () => {
  it("enables the commented site key in the web file", () => {
    const out = applyTurnstileTestKeys(
      "# Optional Cloudflare Turnstile public site key.\n# NEXT_PUBLIC_TURNSTILE_SITE_KEY=\n",
    );

    assert.match(
      out,
      /^NEXT_PUBLIC_TURNSTILE_SITE_KEY=1x00000000000000000000AA$/m,
    );
  });

  it("enables the commented secret in the core file", () => {
    const out = applyTurnstileTestKeys("# TURNSTILE_SECRET_KEY=\n");

    assert.match(
      out,
      /^TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA$/m,
    );
  });

  it("keeps a key that is already set", () => {
    // Someone pointed this checkout at a real Turnstile widget on purpose.
    const out = applyTurnstileTestKeys(
      "NEXT_PUBLIC_TURNSTILE_SITE_KEY=0x4AAAAAAAreal\n",
    );

    assert.match(out, /^NEXT_PUBLIC_TURNSTILE_SITE_KEY=0x4AAAAAAAreal$/m);
    assert.doesNotMatch(out, /1x00000000000000000000AA/);
  });

  it("gives each file only the key it reads", () => {
    // The web example names TURNSTILE_SECRET_KEY in prose ("pair it with ...").
    // That must not turn into an assignment web never reads.
    const out = applyTurnstileTestKeys(
      "# Pair it with the matching TURNSTILE_SECRET_KEY in apps/core/.env.\n# NEXT_PUBLIC_TURNSTILE_SITE_KEY=\n",
    );

    assert.doesNotMatch(out, /^TURNSTILE_SECRET_KEY=/m);
  });

  it("puts the note on its own line, not after the value", () => {
    // A trailing "KEY=value # note" is not stripped by every dotenv parser.
    const out = applyTurnstileTestKeys("# TURNSTILE_SECRET_KEY=\n");

    assert.match(out, /^TURNSTILE_SECRET_KEY=\S+$/m);
  });
});

describe("sanitizeEnvContents turnstile", () => {
  it("runs the turnstile pass over a sanitized file", () => {
    const out = sanitizeEnvContents(
      "APP_SIGNING_SECRET=<app-signing-secret>\n# TURNSTILE_SECRET_KEY=\n",
    );

    assert.match(out, /^APP_SIGNING_SECRET="dummy-app-signing-secret"$/m);
    assert.match(
      out,
      /^TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA$/m,
    );
  });

  it("enables only the key each committed example reads", async () => {
    const root = path.join(import.meta.dirname, "..", "..");
    const web = sanitizeEnvContents(
      await readFile(path.join(root, "apps", "web", ".env.example"), "utf8"),
    );
    const core = sanitizeEnvContents(
      await readFile(path.join(root, "apps", "core", ".env.example"), "utf8"),
    );

    assert.equal(
      readEnvValue(web, "NEXT_PUBLIC_TURNSTILE_SITE_KEY"),
      "1x00000000000000000000AA",
    );
    assert.equal(readEnvValue(web, "TURNSTILE_SECRET_KEY"), undefined);
    assert.equal(
      readEnvValue(core, "TURNSTILE_SECRET_KEY"),
      "1x0000000000000000000000000000000AA",
    );
    assert.equal(
      readEnvValue(core, "NEXT_PUBLIC_TURNSTILE_SITE_KEY"),
      undefined,
    );
  });
});
