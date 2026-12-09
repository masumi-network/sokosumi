import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { packageRoot } from "./schema-fixtures.js";

const newsletterSchema = readFileSync(
  join(packageRoot, "prisma/newsletter.prisma"),
  "utf8",
);

describe("newsletter sending domain project ownership", () => {
  it("keeps global domain and Resend uniqueness while replacing workspace ownership", () => {
    const model = newsletterSchema.split("model NewsletterSendingDomain {")[1];
    expect(model).toContain(
      '@unique(map: "newsletter_sending_domain_projectId_key")',
    );
    expect(model).not.toContain("workspaceId");
    for (const field of ["domain", "resendDomainId"]) {
      const index = `newsletter_sending_domain_${field}_key`;
      expect(model).toContain(`@unique(map: "${index}")`);
    }
  });
});
