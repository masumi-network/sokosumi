import { spawn } from "node:child_process";
import { mkdir, rm, truncate, writeFile } from "node:fs/promises";
import { SOKO_BOT_WORKSPACE_UPLOAD_MAX_BYTES } from "@sokosumi/soko-bot";
import { afterAll, describe, expect, it, onTestFinished, vi } from "vitest";

import { extractPageLinks } from "../lib/site-links";
import {
  citableSources,
  fetchWebPage,
  htmlToText,
  readWorkspaceFile,
  readWorkspaceUpload,
  runCommand,
  runSetupCommands,
  setShellSecrets,
  socialLinks,
  WORKSPACE,
  workspacePath,
} from "./local-tools";

vi.mock(import("node:child_process"), { spy: true });

describe("workspace paths", () => {
  it("resolves paths inside the workspace", () => {
    expect(workspacePath("notes/a.md")).toBe(`${WORKSPACE}/notes/a.md`);
    expect(workspacePath()).toBe(WORKSPACE);
  });

  it.each(["../escape.txt", "/etc/passwd", "notes/../../x"])(
    "refuses %s",
    (path) => {
      expect(() => workspacePath(path)).toThrow("outside the workspace");
    },
  );
});

describe("workspace files for upload_file", () => {
  const dir = ".upload-test";
  afterAll(() => rm(workspacePath(dir), { recursive: true, force: true }));

  it("reads a rendered file", async () => {
    await mkdir(workspacePath(dir), { recursive: true });
    await writeFile(workspacePath(`${dir}/clip.mp4`), Buffer.from([0, 1, 255]));
    expect(await readWorkspaceUpload(`${dir}/clip.mp4`)).toEqual(
      Buffer.from([0, 1, 255]),
    );
  });

  it("refuses a file over the limit before reading it, saying how to shrink it", async () => {
    await mkdir(workspacePath(dir), { recursive: true });
    await writeFile(workspacePath(`${dir}/big.mp4`), "");
    await truncate(
      workspacePath(`${dir}/big.mp4`),
      SOKO_BOT_WORKSPACE_UPLOAD_MAX_BYTES + 1,
    );
    await expect(readWorkspaceUpload(`${dir}/big.mp4`)).rejects.toThrow(
      "Re-encode it smaller",
    );
  });

  it("refuses a path outside the workspace", async () => {
    await expect(readWorkspaceUpload("../../etc/passwd")).rejects.toThrow(
      "outside the workspace",
    );
  });
});

describe("html to text", () => {
  it("decodes entities once", () => {
    expect(htmlToText("<p>a &amp;lt; b &lt; c</p>")).toBe("a &lt; b < c");
  });
});

describe("social links on a page", () => {
  it("keeps the profiles a footer links to with icons only", () => {
    const html = `<footer>
      <a href="https://x.com/BeginWallet"><svg></svg></a>
      <a href="https://www.youtube.com/@beginwallet/">YouTube</a>
      <a href="https://github.com/begin-wallet?tab=repos&amp;q=x">GitHub</a>
      <a href="https://x.com/BeginWallet">again</a>
      <a href="/pricing">Pricing</a>
    </footer>`;
    expect(socialLinks(html)).toEqual([
      "https://x.com/BeginWallet",
      "https://youtube.com/@beginwallet",
      "https://github.com/begin-wallet",
    ]);
  });

  it("leaves out share buttons and bare network homepages", () => {
    const html = `<a href="https://twitter.com/intent/tweet?text=hi">Share</a>
      <a href="https://www.facebook.com/sharer/sharer.php?u=x">Share</a>
      <a href="https://www.linkedin.com/shareArticle?url=x">Share</a>
      <a href="https://instagram.com/">Instagram</a>`;
    expect(socialLinks(html)).toEqual([]);
  });
});

describe("commands", () => {
  it("kills a whole pipeline on timeout, not just bash", async () => {
    const started = Date.now();
    const result = await runCommand({
      command: "sleep 30 | cat",
      timeoutSeconds: 1,
    });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result.stderr).toContain("[killed after 1s]");
  });

  it("passes only the env it is given, not the runner's", async () => {
    process.env.SOKO_BOT_SECRET_FOR_TEST = "leak";
    const result = await runCommand(
      { command: 'echo "$SOKO_TOOLS_URL|$SOKO_BOT_SECRET_FOR_TEST"' },
      { SOKO_TOOLS_URL: "https://core.test/tools" },
    );
    delete process.env.SOKO_BOT_SECRET_FOR_TEST;
    expect(result.stdout.trim()).toBe("https://core.test/tools|");
  });

  it("keeps the sandbox's CA trust, so scripts can reach Core", async () => {
    const command = { command: 'echo "$NODE_EXTRA_CA_CERTS"' };
    // A login profile can supply a CA even when the test runner has none.
    const caPath =
      (await runCommand(command)).stdout.trim() || "/etc/sandbox-ca.pem";
    vi.stubEnv("NODE_EXTRA_CA_CERTS", caPath);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });

    const result = await runCommand(command);
    expect(result.stdout.trim()).toBe(caPath);
    // A host profile can set the same CA, so also verify the runner passed it.
    expect(spawn).toHaveBeenLastCalledWith(
      "bash",
      expect.any(Array),
      expect.objectContaining({
        env: expect.objectContaining({
          NODE_EXTRA_CA_CERTS: caPath,
        }),
      }),
    );
  });
});

describe("shell keys", () => {
  const KEY = "vercel_tok_8d2f91c4";
  afterAll(() => setShellSecrets({}));

  it("gives commands the allowed keys and hides their values in the output", async () => {
    setShellSecrets({ VERCEL_TOKEN: KEY });
    const result = await runCommand({
      command: 'echo "token=$VERCEL_TOKEN"; echo "$VERCEL_TOKEN" >&2',
    });
    expect(result.stdout.trim()).toBe("token=[secret VERCEL_TOKEN]");
    expect(result.stderr.trim().split("\n").at(-1)).toBe(
      "[secret VERCEL_TOKEN]",
    );
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it("hides a key a command wrote into a workspace file", async () => {
    setShellSecrets({ VERCEL_TOKEN: KEY });
    await runCommand({ command: 'echo "$VERCEL_TOKEN" > .key-test.txt' });
    const read = await readWorkspaceFile({ path: ".key-test.txt" });
    expect(read.content.trim()).toBe("[secret VERCEL_TOKEN]");
    expect(read.truncated).toBeUndefined();
    const partial = await readWorkspaceFile({
      path: ".key-test.txt",
      limit: 5,
    });
    expect(partial.truncated).toBe(true);
    await rm(workspacePath(".key-test.txt"));
  });

  it("names each setup command that failed, and nothing when all ran", async () => {
    setShellSecrets({});
    expect(await runSetupCommands(["true", "echo ok"])).toBeNull();
    const failed = await runSetupCommands([
      "true",
      "echo 'no such package' >&2; exit 3",
    ]);
    expect(failed).toContain(
      "\"echo 'no such package' >&2; exit 3\" (exit 3: no such package)",
    );
  });
});

describe("citableSources", () => {
  it("counts every search result", () => {
    expect(
      citableSources("web_search", {
        query: "token2049",
        results: [
          {
            results: [
              { url: "https://www.token2049.com/singapore" },
              { url: "https://example.org/a" },
            ],
          },
        ],
      }),
    ).toEqual(["https://www.token2049.com/singapore", "https://example.org/a"]);
  });

  it("counts a fetched page only when it loaded with content", () => {
    const page = { url: "https://example.org/a", contentType: "text/html" };
    expect(
      citableSources("web_fetch", { ...page, status: 200, text: "Dates" }),
    ).toEqual(["https://example.org/a"]);
    expect(
      citableSources("web_fetch", { ...page, status: 403, text: "Denied" }),
    ).toEqual([]);
    expect(
      citableSources("web_fetch", { ...page, status: 202, text: " " }),
    ).toEqual([]);
    expect(citableSources("web_fetch", { error: "timeout" })).toEqual([]);
  });

  it("gives nothing for tools that read no web page", () => {
    expect(citableSources("bash", { stdout: "https://x.example" })).toEqual([]);
  });
});

describe("extractPageLinks and fetchWebPage structured links", () => {
  it("treats only direct approved children of the supplied host as first party", () => {
    const links = extractPageLinks(
      `<a href="https://docs.other.github.io/">Other tenant</a>
       <a href="https://docs.github.io/">Sibling tenant</a>
       <a href="https://docs.acme.github.io/">Docs</a>
       <a href="https://acme.github.io//other.example/pricing">Path</a>`,
      "https://acme.github.io/",
    );
    expect(links.map(({ url }) => url)).toEqual([
      "https://docs.acme.github.io/",
    ]);
  });

  it("extracts internal and first-party subdomain links with placement and skips junk", () => {
    const html = `<html><body>
      <header>
        <nav>
          <a href="/pricing?ref=nav">Pricing</a>
          <a href="https://docs.acme.io/api/quickstart">API Docs</a>
          <a href="https://studio.acme.io/">Studio</a>
          <a href="/login">Log in</a>
          <a href="https://external.example.com/partner">External</a>
        </nav>
      </header>
      <main>
        <a href="/use-cases/enterprise">Enterprise Workflows</a>
        <a href="/pricing">Pricing duplicate</a>
        <a href="/deck.pdf">Brochure</a>
        <a href="mailto:hi@acme.io">Email</a>
      </main>
      <footer>
        <a href="/privacy-policy">Privacy</a>
        <a href="/about">About Us</a>
        <a href="https://blog.acme.io/release-notes">Blog</a>
      </footer>
    </body></html>`;

    const links = extractPageLinks(html, "https://acme.io/");
    expect(links).toEqual([
      { url: "https://acme.io/pricing", text: "Pricing", placement: "nav" },
      { url: "https://studio.acme.io/", text: "Studio", placement: "nav" },
      {
        url: "https://docs.acme.io/api/quickstart",
        text: "API Docs",
        placement: "nav",
      },
      {
        url: "https://acme.io/use-cases/enterprise",
        text: "Enterprise Workflows",
        placement: "main",
      },
      { url: "https://acme.io/about", text: "About Us", placement: "footer" },
      {
        url: "https://blog.acme.io/release-notes",
        text: "Blog",
        placement: "footer",
      },
    ]);
  });

  it("returns structured links alongside profiles and text from fetchWebPage", async () => {
    const html = `<html><body>
      <nav>
        <a href="/de">Deutsch</a>
        <a href="/ja/">Japanese</a>
        <a href="/es?ref=nav">Español</a>
        <a href="/pt-BR/">Brasil</a>
        <a href="/agents-privacy">Privacy</a>
        <a href="/products/api">API</a>
        <a href="https://developers.acme.io/guides">Developer Guides</a>
        <a href="/de/services">Leistungen</a>
      </nav>
      <main><p>Build faster with Acme.</p></main>
      <footer><a href="https://x.com/acme">X</a></footer>
    </body></html>`;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(html, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    );
    onTestFinished(() => fetchSpy.mockRestore());

    const result = await fetchWebPage({ url: "https://acme.io/" });
    expect(result.status).toBe(200);
    expect(result.text).toContain("Build faster with Acme.");
    expect(result.profiles).toEqual(["https://x.com/acme"]);
    expect(result.links).toEqual([
      { url: "https://acme.io/products/api", text: "API", placement: "nav" },
      {
        url: "https://acme.io/de/services",
        text: "Leistungen",
        placement: "nav",
      },
      {
        url: "https://developers.acme.io/guides",
        text: "Developer Guides",
        placement: "nav",
      },
    ]);
  });
});
