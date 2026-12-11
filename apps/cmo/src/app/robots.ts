import type { MetadataRoute } from "next";

/** Keep the authenticated CMO app and internal preview routes out of search indexes. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      disallow: "/",
    },
  };
}
