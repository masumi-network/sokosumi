import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import type { EnvVariables } from "@/lib/hono";
import { NEWSLETTER_BETA_SCOPE } from "@/lib/newsletter/feature";
import {
  matchesNewsletterBetaScope,
  NEWSLETTER,
  newsletterWorkspace,
} from "@/test/newsletter";

import router from "./index";

const m = vi.hoisted(() => ({
  newsletter: vi.fn(),
  subscriber: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    newsletter: { findUnique: m.newsletter },
    newsletterSubscriber: { findMany: m.subscriber },
  },
}));

function app() {
  const app = new OpenAPIHono<EnvVariables>();
  app.use("*", async (c, next) => {
    c.set("requestId", "newsletter_test");
    await next();
  });
  app.route("/v1/public/newsletters", router);
  app.onError(errorHandler);
  return app;
}
const URL = `http://localhost/v1/public/newsletters/${NEWSLETTER.publicSlug}`;

beforeEach(() => {
  vi.resetAllMocks();
  m.newsletter.mockResolvedValue({
    ...NEWSLETTER,
    brand: { primaryColor: "#123456" },
    subscribers: [{ email: "reader@example.com" }],
  });
});

describe("public newsletter info", () => {
  it("exposes the shared design and signup overrides to the hosted page and embed", async () => {
    const brand = {
      primaryColor: "#123456",
      fontFamily: "Georgia",
      headerImageUrl: "https://example.com/header.png",
      signupForm: { accentColor: "#abcdef", buttonShape: "pill" },
    };
    m.newsletter.mockResolvedValue({ ...NEWSLETTER, brand });
    const response = await app().request(URL);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { brand } });
    expect(m.subscriber).not.toHaveBeenCalled();
  });

  it("returns only name, senderName and brand without authentication or subscriber data", async () => {
    const response = await app().request(URL);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data).toEqual({
      name: "Weekly News",
      senderName: "Ada",
      brand: { primaryColor: "#123456" },
    });
    expect(m.newsletter).toHaveBeenCalledExactlyOnceWith({
      where: {
        publicSlug: NEWSLETTER.publicSlug,
        ...NEWSLETTER_BETA_SCOPE,
      },
      select: { name: true, senderName: true, brand: true },
    });
    expect(m.subscriber).not.toHaveBeenCalled();
  });

  it("returns 404 when missing", async () => {
    m.newsletter.mockResolvedValue(null);
    expect((await app().request(URL)).status).toBe(404);
  });

  it.each(["other", null])(
    "hides public metadata for workspace organization %s",
    async (slug) => {
      const workspace = newsletterWorkspace(slug);
      m.newsletter.mockImplementation(({ where }) =>
        matchesNewsletterBetaScope(where.project, workspace.organization?.slug)
          ? NEWSLETTER
          : null,
      );
      expect((await app().request(URL)).status).toBe(404);
      expect(m.subscriber).not.toHaveBeenCalled();
    },
  );
});
