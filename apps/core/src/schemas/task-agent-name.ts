import { z } from "@hono/zod-openapi";

// Fetch headers are byte strings. Allow UTF-8 percent encoding for names
// outside printable ASCII, without decoding literal percent signs in plain names.
export const taskAgentHeaders = z.object({
  "x-sokosumi-agent-name": z
    .string()
    .transform((value, ctx) => {
      try {
        const raw = value.startsWith("UTF-8''")
          ? decodeURIComponent(value.slice(7))
          : value;
        const name = raw.trim().normalize("NFC");
        if (
          name &&
          [...name].length <= 80 &&
          !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(raw)
        )
          return name;
      } catch {
        // Invalid UTF-8 or malformed percent encoding.
      }
      ctx.addIssue({
        code: "custom",
        message: "Expected 1–80 printable characters for the agent name",
      });
      return z.NEVER;
    })
    .optional()
    .openapi({
      type: "string",
      description:
        "Self-reported display name only, 1–80 characters. For Unicode use UTF-8'' followed by percent-encoded UTF-8.",
      example: "Claude Code",
    }),
});
