import { describe, expect, it } from "vitest";

import {
  renderAccessRequestEmail,
  renderChatRoomInvitationEmail,
  renderCmoMonthReadyEmail,
  renderCusoLowCreditsEmail,
  renderEmailChangeRequestedEmail,
  renderEmailCodeEmail,
  renderJobFailureNotificationEmail,
  renderLowBalanceEmail,
  renderOrganizationInvitationEmail,
  renderResetPasswordEmail,
  renderVerificationEmail,
} from "../index.js";
import { DARK_PALETTE, LIGHT_PALETTE } from "../theme/index.js";

describe("email renderers", () => {
  it("renders verification emails with a subject and html body", async () => {
    const rendered = await renderVerificationEmail({
      locale: "en",
      name: "Andreas",
      verificationLink: "https://example.com/verify",
    });

    expect(rendered.subject).toBe("Sokosumi - Verify your email address");
    expect(rendered.html).toContain(
      'src="https://igcd4cnfvuav1zto.public.blob.vercel-storage.com/brand/sokosumi-logo-kanji-black.png"',
    );
    expect(rendered.html).toContain(
      'src="https://igcd4cnfvuav1zto.public.blob.vercel-storage.com/brand/sokosumi-logo-wordmark-black.png"',
    );
    expect(rendered.html).toMatch(
      /<img alt=""[^>]*sokosumi-logo-kanji-black\.png/,
    );
    expect(rendered.html).toContain('lang="en"');
    expect(rendered.html).toContain('alt="Sokosumi"');
    expect(rendered.html).toContain(
      `background-color:${LIGHT_PALETTE.pageBackground}`,
    );
    expect(rendered.html).toContain(
      `background-color: ${DARK_PALETTE.surface} !important`,
    );
    expect(rendered.html).toContain("Verify your email address");
    expect(rendered.html).toContain("Hello Andreas");
    expect(rendered.html).toContain("https://example.com/verify");
  });

  it("renders reset password emails with localized copy", async () => {
    const rendered = await renderResetPasswordEmail({
      locale: "de",
      name: "Andreas",
      resetLink: "https://example.com/reset",
    });

    expect(rendered.subject).toBe("Sokosumi - Passwort zurücksetzen");
    expect(rendered.html).not.toContain('lang="en"');
    expect(rendered.html).toContain('lang="de"');
    expect(rendered.html).toContain("Hallo Andreas");
    expect(rendered.html).toContain("Dein Passwort zur\u00fccksetzen");
  });

  it("tells the current address about an email change and links to a password reset", async () => {
    const rendered = await renderEmailChangeRequestedEmail({
      locale: "en",
      name: "Andreas",
      resetLink: "https://example.com/forgot-password",
    });

    expect(rendered.subject).toBe("Sokosumi - Email change requested");
    expect(rendered.html).toContain("Hello Andreas");
    expect(rendered.html).toContain("https://example.com/forgot-password");
  });

  it("falls back to a generic auth greeting for blank names", async () => {
    const rendered = await renderVerificationEmail({
      locale: "en",
      name: "   ",
      verificationLink: "https://example.com/verify",
    });

    expect(rendered.html).toContain("Hello");
    expect(rendered.html).not.toContain("Hello   ");
  });

  it("puts the email code in the subject and the body, with no link", async () => {
    const rendered = await renderEmailCodeEmail({
      locale: "en",
      code: "042917",
      expiresInMinutes: 10,
    });

    expect(rendered.subject).toBe("Your Sokosumi code: 042917");
    expect(rendered.html).toContain(">042917</");
    expect(rendered.html).toContain("It expires in 10 minutes.");
    expect(rendered.html).not.toContain("href=");
  });

  it.each([
    ["en", "Your CMO.XYZ code: 042917", "Enter this code in CMO.XYZ"],
    ["de", "Dein CMO.XYZ-Code: 042917", "Gib diesen Code in CMO.XYZ ein"],
    ["es", "Tu código de CMO.XYZ: 042917", "Introduce este código en CMO.XYZ"],
  ] as const)(
    "names CMO.XYZ, never Sokosumi, in a code asked for from CMO (%s)",
    async (locale, subject, message) => {
      const rendered = await renderEmailCodeEmail({
        brand: "cmo",
        locale,
        code: "042917",
        expiresInMinutes: 10,
      });

      expect(rendered.subject).toBe(subject);
      expect(rendered.html).toContain(message);
      expect(rendered.html.toLowerCase()).not.toContain("sokosumi");
    },
  );

  it("writes the email code email in the reader's language", async () => {
    const rendered = await renderEmailCodeEmail({
      locale: "de",
      code: "042917",
      expiresInMinutes: 10,
    });

    expect(rendered.subject).toBe("Dein Sokosumi-Code: 042917");
    expect(rendered.html).toContain('lang="de"');
  });

  it("renders organization invitation emails with interpolation", async () => {
    const rendered = await renderOrganizationInvitationEmail({
      invitationLink: "https://example.com/invite",
      invitorUsername: "Chris",
      locale: "en",
      organizationName: "Sokosumi Org",
    });

    expect(rendered.subject).toBe("Sokosumi - Organization Invitation");
    expect(rendered.html).toContain("Join Chris on Sokosumi Org");
    expect(rendered.html).toContain("https://example.com/invite");
  });

  it("renders chat room invitation emails with interpolation", async () => {
    const rendered = await renderChatRoomInvitationEmail({
      channelName: "Client Room",
      invitationLink: "https://example.com/chat/invites/invite-1",
      invitorUsername: "Ada",
      locale: "en",
      organizationName: "Acme Corp",
    });

    expect(rendered.subject).toBe("Sokosumi - Channel Invitation");
    expect(rendered.html).toContain("Join Client Room on Acme Corp");
    expect(rendered.html).toContain("Ada invited you to join Client Room");
    expect(rendered.html).toContain(
      "https://example.com/chat/invites/invite-1",
    );
  });

  it.each([
    ["en", "Sokosumi - Job job-id failed"],
    ["de", "Sokosumi - Job job-id fehlgeschlagen"],
    ["es", "Sokosumi - El job job-id ha fallado"],
  ])(
    "renders job failure subjects and formatted output in %s",
    async (locale, subject) => {
      const job = {
        agentBlockchainIdentifier: "agent-blockchain-id",
        agentId: "agent-id",
        agentName: "Planner",
        agentStatus: "failed",
        jobBlockchainIdentifier: "job-blockchain-id",
        jobId: "job-id",
        locale,
        onChainStatus: "withdrawn",
        result: JSON.stringify({ error: "failure" }),
        resultHash: "result-hash",
      };
      const rendered = await renderJobFailureNotificationEmail({
        ...job,
        network: "Mainnet",
      });
      const preprod = await renderJobFailureNotificationEmail({
        ...job,
        network: "Preprod",
        isPreprodJob: true,
      });

      expect(rendered.subject).toBe(subject);
      expect(preprod.subject).toBe(`[Preprod] ${subject}`);
      expect(rendered.html).toContain("agent-blockchain-id");
      expect(rendered.html).toContain("&quot;error&quot;: &quot;failure&quot;");
      expect(rendered.html).toContain("result-hash");
    },
  );

  it("renders a low-balance billing email with the remaining credits", async () => {
    const rendered = await renderLowBalanceEmail({
      actionUrl: "https://app.sokosumi.com/billing?tab=credits",
      credits: 12,
      locale: "en",
      recipientName: "Sandro",
    });

    expect(rendered.subject).toBe("Sokosumi - Your credits are running low");
    expect(rendered.html).toContain("Hi Sandro");
    expect(rendered.html).toContain("12");
    expect(rendered.html).toContain(
      "https://app.sokosumi.com/billing?tab=credits",
    );
  });

  it("renders a Cuso's low-credit email with his credits, his next grant and CMO's link", async () => {
    const rendered = await renderCusoLowCreditsEmail({
      actionUrl: "https://app.cmo.xyz/settings?project=p-1",
      businessName: "acme.com",
      credits: 900,
      cusoName: "Cuso",
      locale: "en",
      nextGrantAt: new Date("2026-12-01T00:00:00.000Z"),
      recipientName: "Sandro",
    });

    expect(rendered.subject).toBe("Cuso for acme.com is low on credits");
    expect(rendered.html).toContain("900");
    expect(rendered.html).toContain("December 1, 2026");
    expect(rendered.html).toContain("https://app.cmo.xyz/settings?project=p-1");
    expect(rendered.html).not.toContain("/billing");
  });

  it("names no next grant when a Cuso has none coming", async () => {
    const rendered = await renderCusoLowCreditsEmail({
      actionUrl: "https://app.cmo.xyz/settings?project=p-1",
      businessName: "acme.com",
      credits: 12,
      cusoName: "Cuso",
      locale: "en",
      nextGrantAt: null,
    });

    expect(rendered.html).not.toContain("Next plan credits");
  });

  it("renders a CMO month-ready email branded for CMO.XYZ with calendar link", async () => {
    const rendered = await renderCmoMonthReadyEmail({
      actionUrl: "https://app.cmo.xyz/calendar?project=p-1",
      businessName: "acme.com",
      cusoName: "Cuso",
      locale: "en",
      readyCount: 142,
      recipientName: "Patrick",
    });

    expect(rendered.subject).toBe(
      "CMO - Cuso finished your month of posts for acme.com",
    );
    expect(rendered.html).toContain("142");
    expect(rendered.html).toContain("CMO.XYZ");
    expect(rendered.html).toContain("https://app.cmo.xyz/calendar?project=p-1");
    expect(rendered.html).not.toContain("Sokosumi");
  });

  it("links the notification settings from the footer", async () => {
    const rendered = await renderAccessRequestEmail({
      actionUrl: "https://example.com/requests",
      locale: "en",
      recipientName: "Andreas",
      request: "vendor",
      settingsUrl: "https://example.com/account/notifications",
    });

    expect(rendered.html).toContain(
      'href="https://example.com/account/notifications"',
    );
    expect(rendered.html).toContain(">your notification settings</a>.");
  });

  it("leaves the footer link out when no settings url is known", async () => {
    const rendered = await renderAccessRequestEmail({
      actionUrl: "https://example.com/requests",
      locale: "en",
      recipientName: "Andreas",
      request: "vendor",
    });

    expect(rendered.html).not.toContain("your notification settings</a>");
    expect(rendered.html).toContain("your notification settings.");
  });
});
