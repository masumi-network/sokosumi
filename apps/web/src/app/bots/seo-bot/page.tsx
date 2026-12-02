import type { Metadata } from "next";

const USER_AGENT =
  "Mozilla/5.0 (compatible; SokosumiSeoBot/1.0; +https://app.sokosumi.com/bots/seo-bot)";
const TOKEN = "sokosumiseobot";

export const metadata: Metadata = {
  title: "SokosumiSeoBot",
  description:
    "SokosumiSeoBot is the crawler of Sokosumi's SEO audit: what it reads, its user agent, and how a site allows or blocks it.",
};

// Long values wrap anywhere: a phone is narrower than the user agent, and a clipped value cannot be read or copied.
// Inline-block moves a value to the next line whole; it breaks inside only when longer than a line.
const code =
  "bg-muted inline-block max-w-full rounded px-1.5 py-0.5 font-mono text-sm wrap-anywhere";
const block =
  "bg-muted rounded-lg p-4 font-mono text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere";

export default function SeoBotPage() {
  return (
    <main className="bg-background text-foreground min-h-dvh">
      <article className="mx-auto max-w-3xl space-y-10 px-6 py-16">
        <header className="space-y-3">
          <h1 className="text-4xl font-bold tracking-tight">SokosumiSeoBot</h1>
          <p className="text-muted-foreground text-lg">
            The crawler of Sokosumi&apos;s SEO audit. It reads a web page when
            its owner asks Sokosumi to audit how the page appears in search.
          </p>
        </header>

        <section className="space-y-3">
          <h2 className="text-2xl font-semibold tracking-tight">User agent</h2>
          <p>Every request of the crawler names it:</p>
          <pre className={block}>
            <code>{USER_AGENT}</code>
          </pre>
        </section>

        <section className="space-y-3">
          <h2 className="text-2xl font-semibold tracking-tight">
            What it reads, and why
          </h2>
          <ul className="list-disc space-y-2 pl-6">
            <li>
              The pages of an SEO audit that a site owner requests: one
              smartphone and one desktop request each, following redirects, and
              one render in a headless browser, so the audit sees the page as a
              browser does.
            </li>
            <li>
              The links, canonical and hreflang targets of an audited page, as
              status checks that keep no body.
            </li>
            <li>
              Pages the audit reads next to the audited page: competitor pages,
              listings and reference pages the owner names.
            </li>
          </ul>
          <p>
            A few requests per page. When a site answers 429, the crawler waits
            as long as its Retry-After header says before it asks again.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-2xl font-semibold tracking-tight">robots.txt</h2>
          <p>
            SokosumiSeoBot obeys robots.txt for its own name (RFC 9309): the
            rules of the group <code className={code}>User-agent: {TOKEN}</code>
            , else those of <code className={code}>User-agent: *</code>. A
            robots.txt it cannot read, or that disallows all, means it does not
            fetch.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-2xl font-semibold tracking-tight">
            Allowing or blocking it
          </h2>
          <p>To block the crawler in robots.txt:</p>
          <pre className={block}>
            <code>{`User-agent: ${TOKEN}\nDisallow: /`}</code>
          </pre>
          <p>
            To let it past Cloudflare: a WAF custom rule with the expression{" "}
            <code className={code}>
              http.user_agent contains &quot;SokosumiSeoBot&quot;
            </code>{" "}
            and a Skip or Allow action. The free Bot Fight Mode cannot be
            skipped by a custom rule; Super Bot Fight Mode can.
          </p>
          <p>
            An audit also reads each page with a regular browser user agent. A
            site whose bot protection refuses that read is asked once more as
            SokosumiSeoBot, and only where robots.txt allows it. The
            audit&apos;s report says which read it used.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-2xl font-semibold tracking-tight">
            IP addresses
          </h2>
          <p>
            The crawler runs in sandboxed cloud environments. Its ranges are not
            published yet; until they are, verify it by its user agent together
            with a robots.txt rule.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-2xl font-semibold tracking-tight">
            Operator and contact
          </h2>
          <p>
            Operated by Sokosumi. Questions about the crawler:{" "}
            <a className="underline" href="mailto:info@sokosumi.com">
              info@sokosumi.com
            </a>
            . Legal notice:{" "}
            <a
              className="underline"
              href="https://www.sokosumi.com/legal/imprint"
            >
              www.sokosumi.com/legal/imprint
            </a>
            .
          </p>
        </section>
      </article>
    </main>
  );
}
