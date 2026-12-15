import { describe, expect, it } from "vitest";

import { renderCusoChatEmail } from "../index.js";

const APP_URL = "https://app.cmo.example/chat?project=p1";
const NAMES_SOKOSUMI = /sokosumi/i;

const fromCuso = {
  authorName: "Cuso",
  byCuso: true,
  preview: "Done. The launch video now goes out Thursday at 9:00.",
};
const fromLena = {
  authorName: "Lena",
  byCuso: false,
  preview: "Can the launch video go out Thursday instead?",
};

function base() {
  return {
    appUrl: APP_URL,
    business: "acme.com",
    locale: "en",
    recipientName: "Maya",
    replies: true,
    unreadCount: null,
  };
}

function textOf(rendered: { text: string }): string {
  return rendered.text.replace(/\s+/g, " ");
}

describe("renderCusoChatEmail", () => {
  it("tells the reader Cuso answered, and that a reply answers him", async () => {
    const rendered = await renderCusoChatEmail({ ...base(), latest: fromCuso });
    const text = textOf(rendered);

    expect(rendered.subject).toBe("Cuso answered you about acme.com");
    expect(text).toContain("New in chat");
    expect(text).toContain(
      "Hi Maya, Cuso answered you in your chat for acme.com.",
    );
    expect(text).toContain(fromCuso.preview);
    expect(text).toContain("Reply to this email to answer Cuso.");
    expect(text).toContain("Or open the chat");
    expect(text).toContain(
      "A reply to this email posts in your chat as you, so don't forward it. You get this because you work with Cuso for acme.com.",
    );
    expect(rendered.html).toContain(`href="${APP_URL}"`);
    // A chat email asks for nothing in the app: no button.
    expect(rendered.html).not.toMatch(/class="[^"]*sk-button/);
  });

  it("names the teammate who wrote, and who sees a reply", async () => {
    const rendered = await renderCusoChatEmail({ ...base(), latest: fromLena });
    const text = textOf(rendered);

    expect(rendered.subject).toBe("Lena wrote in your chat for acme.com");
    expect(text).toContain(
      "Hi Maya, Lena wrote in your chat with Cuso for acme.com.",
    );
    expect(text).toContain(fromLena.preview);
    expect(text).toContain(
      "Reply to this email to write in your chat. Cuso and Lena see it there.",
    );
  });

  it("counts several unread messages and shows the latest", async () => {
    const rendered = await renderCusoChatEmail({
      ...base(),
      latest: fromCuso,
      unreadCount: 4,
    });
    const text = textOf(rendered);

    expect(rendered.subject).toBe("4 new messages in your chat for acme.com");
    expect(text).toContain("4 unread");
    expect(text).toContain(
      "Hi Maya, your chat with Cuso for acme.com has 4 messages you haven't read. The latest:",
    );
    expect(text).toContain(fromCuso.preview);
  });

  it("counts a room whose latest message is gone without quoting one", async () => {
    const rendered = await renderCusoChatEmail({
      ...base(),
      latest: null,
      unreadCount: 3,
    });
    const text = textOf(rendered);

    expect(text).toContain("has 3 messages you haven't read.");
    expect(text).not.toContain("The latest:");
  });

  it("only links the chat when a reply cannot reach Cuso", async () => {
    const rendered = await renderCusoChatEmail({
      ...base(),
      latest: fromCuso,
      replies: false,
    });
    const text = textOf(rendered);

    expect(text).not.toContain("Reply to this email");
    expect(text).not.toContain("don't forward it");
    expect(text).toContain("Open the chat");
    expect(text).toContain(
      "You get this because you work with Cuso for acme.com.",
    );
  });

  it("greets a reader without a name", async () => {
    const rendered = await renderCusoChatEmail({
      ...base(),
      latest: fromCuso,
      recipientName: null,
    });

    expect(textOf(rendered)).toContain("Hi, Cuso answered you");
  });

  it("names and links nothing of Sokosumi, in every language", async () => {
    for (const locale of ["en", "de", "es"]) {
      for (const latest of [fromCuso, fromLena, null]) {
        const rendered = await renderCusoChatEmail({
          ...base(),
          latest,
          locale,
          unreadCount: latest ? null : 2,
        });
        expect(rendered.subject).not.toMatch(NAMES_SOKOSUMI);
        expect(rendered.html).not.toMatch(NAMES_SOKOSUMI);
        expect(rendered.text).not.toMatch(NAMES_SOKOSUMI);
      }
    }
  });
});
