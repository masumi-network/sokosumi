import { CMO_RECOVERY_STAGES } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";

import {
  type CusoRecoveryEmailProps,
  renderCusoRecoveryEmail,
} from "../index.js";

const BUTTON_URL =
  "https://app.cmo.example/?project=p-1&utm_source=email&utm_campaign=cmo-recovery&utm_content=d-1";
const UNSUBSCRIBE_URL = "https://app.cmo.example/unsubscribe?token=t-1";

const props: CusoRecoveryEmailProps = {
  subject: "Your first month for Harbor Bikes is ready to make",
  body: "Hi Sam,\n\nI planned 12 posts for LinkedIn.\nPick a plan and I start today.\n\nCuso",
  stage: "d",
  buttonUrl: BUTTON_URL,
  unsubscribeUrl: UNSUBSCRIBE_URL,
};

describe("renderCusoRecoveryEmail", () => {
  it("sends Cuso's subject and words with one button to the step", async () => {
    const rendered = await renderCusoRecoveryEmail({ ...props, locale: "en" });

    expect(rendered.subject).toBe(
      "Your first month for Harbor Bikes is ready to make",
    );
    expect(rendered.text).toContain("I planned 12 posts for LinkedIn.");
    expect(rendered.text).toContain("Choose a plan");
    expect(rendered.text).toContain("Turn these reminders off");
  });

  it("keeps the subject on one line", async () => {
    const rendered = await renderCusoRecoveryEmail({
      ...props,
      subject: "Two\nlines",
    });
    expect(rendered.subject).toBe("Two lines");
  });

  it("escapes Cuso's words instead of rendering them as markup", async () => {
    const rendered = await renderCusoRecoveryEmail({
      ...props,
      body: '<a href="https://evil.example">x</a>',
    });
    expect(rendered.html).not.toContain('href="https://evil.example"');
  });

  it.each(CMO_RECOVERY_STAGES)(
    "links only to the step, the unsubscribe page and cmo.xyz, in every locale (stage %s)",
    async (stage) => {
      for (const locale of ["en", "de", "es"]) {
        const rendered = await renderCusoRecoveryEmail({
          ...props,
          stage,
          locale,
        });
        const links = [
          ...rendered.html.matchAll(/<a [^>]*href="([^"]+)"/g),
        ].map((match) => match[1]?.replaceAll("&amp;", "&"));
        expect(links).toEqual([BUTTON_URL, UNSUBSCRIBE_URL, "https://cmo.xyz"]);
        expect(rendered.html).not.toMatch(/sokosumi/i);
        expect(rendered.text).not.toMatch(/—/);
        // A stage without its button text would show the bare key.
        expect(rendered.text).not.toContain("cusoRecovery.");
      }
    },
  );
});
