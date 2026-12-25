import { z } from "@hono/zod-openapi";
import {
  isFirstAndLastNameWithinLimit,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CHANNELS,
  USER_NAME_MAX_LENGTH,
} from "@sokosumi/utils";

import { dateTimeSchema } from "@/helpers/datetime";
import { SOCIAL_PROVIDER_IDS } from "@/lib/auth-social-providers";
import { NETWORKS } from "@/lib/network";
import { subscriptionSchema } from "@/schemas/subscription.schema";

const creditBucketBreakdownItemSchema = z
  .object({
    total: z.number().openapi({
      description: "Original bucket amount in credits",
      example: 50,
    }),
    remaining: z.number().openapi({
      description:
        "Remaining balance in this bucket after prior consumption (same order as debits)",
      example: 32.5,
    }),
    expiresAt: dateTimeSchema.nullable().openapi({
      description: "When this bucket expires; null if it does not expire",
      example: "2026-07-01T00:00:00.000Z",
    }),
    project: z
      .object({
        id: z.string(),
        name: z.string().nullable(),
      })
      .optional()
      .openapi({
        description:
          "Set on Project credits: only that Project's work spends them, and they are left out of the organization's totals",
      }),
  })
  .openapi("CreditBucketBreakdown");

/** Rollup of non-subscription credits (sums over `extra.buckets` lines without a `project`). */
const creditsResponseExtraCreditsSchema = z
  .object({
    total: z.number().openapi({
      description:
        "Sum of original amounts granted across non-subscription buckets listed in `extra.buckets`, leaving out Project credits (lines with a `project`)",
      example: 25,
    }),
    remaining: z.number().openapi({
      description:
        "Sum of remaining balances across those buckets (matches sum of each of their lines’ `remaining`)",
      example: 12.5,
    }),
    used: z.number().openapi({
      description:
        "Sum of credits already consumed from those buckets (`total` − `remaining` per line, summed)",
      example: 12.5,
    }),
  })
  .openapi("CreditsResponseExtraCredits");

const creditsResponseEnterpriseSchema = z.object({
  credits: creditsResponseExtraCreditsSchema.openapi({
    description:
      "Enterprise contract pool rollup (ENTERPRISE_PERIOD and ENTERPRISE_TOP_UP buckets)",
  }),
  buckets: z.array(creditBucketBreakdownItemSchema).openapi({
    description:
      "Enterprise pool buckets with remaining balance for the assigned member",
  }),
});

const creditsResponseExtraSchema = z
  .object({
    credits: creditsResponseExtraCreditsSchema.openapi({
      description:
        "Non-subscription credit rollup excluding subscription-period and enterprise pool buckets",
    }),
    buckets: z.array(creditBucketBreakdownItemSchema).openapi({
      description:
        "Non-subscription buckets with remaining balance (subscription-period and enterprise pool buckets omitted). Order: earliest expiresAt (non-expiring last), then smallest original allocation, then oldest createdAt, then id. In the organization's own view, every Project's credits follow as their own rows with `project` set; `credits` leaves them out",
    }),
    enterprise: creditsResponseEnterpriseSchema.nullable().openapi({
      deprecated: true,
      description:
        "Deprecated: credits and buckets for the enterprise pool when those buckets exist. Prefer top-level `enterprise`. Null when there are no enterprise pool buckets.",
    }),
  })
  .openapi("CreditsResponseExtra");

const creditsResponseEnterpriseWalletSchema = z.object({
  activatedAt: dateTimeSchema,
  endsAt: dateTimeSchema,
  currentPeriodEnd: dateTimeSchema.nullable(),
  isConsumable: z.boolean(),
  monthlyCredits: z.number().nullable(),
  nextActivationAt: dateTimeSchema.nullable(),
  purchasedSeats: z.number().int(),
  credits: creditsResponseExtraCreditsSchema.openapi({
    description:
      "Enterprise contract pool rollup (ENTERPRISE_PERIOD and ENTERPRISE_TOP_UP buckets)",
  }),
  buckets: z.array(creditBucketBreakdownItemSchema).openapi({
    description:
      "Enterprise pool buckets with remaining balance for the assigned member",
  }),
});

/** Nested shape mirrored under deprecated `credits` */
const creditsDeprecatedMirrorSchema = z.object({
  subscription: subscriptionSchema.nullable(),
  buffer: z.number().openapi({
    description:
      "Current available credit balance excluding subscription-period and enterprise pool buckets (see top-level enterprise for the pool)",
    example: 25.0,
  }),
  total: z.number().openapi({
    description:
      "Current available total credit balance (buffer plus remaining subscription credits)",
    example: 82.5,
  }),
});

export const userSchema = z
  .object({
    id: z.string().openapi({ example: "0Lm1hpg77w8g8QXbr3aEsFzX9aIUTybj" }),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
    name: z.string().openapi({ example: "John Doe" }),
    firstName: z.string().nullable().openapi({
      description:
        "Null when never given: older accounts, or one an email code created without names",
      example: "John",
    }),
    lastName: z.string().nullable().openapi({
      description:
        "Null when never given: older accounts, or one an email code created without names",
      example: "Doe",
    }),
    email: z.email().openapi({ example: "john.doe@example.com" }),
    emailVerified: z.boolean().openapi({ example: true }),
    image: z
      .string()
      .nullish()
      .openapi({ example: "https://example.com/image.png" }),
    role: z.string().openapi({ example: "user" }),
  })
  .openapi("User");

export const userSummarySchema = z
  .object({
    id: z.string().openapi({ example: "user_123" }),
    name: z.string().openapi({ example: "Ada Lovelace" }),
    image: z
      .string()
      .nullish()
      .openapi({ example: "https://example.com/avatar.png" }),
  })
  .openapi("UserSummary");

export type User = z.infer<typeof userSchema>;

/**
 * One cell of the notification preference matrix: a category, a delivery
 * channel, and the reader's answer.
 *
 * The response carries every cell, resolved, so a client renders what it is
 * given rather than reimplementing the defaults. A request carries only the
 * cells the reader changed.
 */
export const notificationPreferenceSchema = z
  .object({
    category: z.enum(NOTIFICATION_CATEGORIES).openapi({
      description: "What the notification is about",
      example: "CHAT_MENTION",
    }),
    channel: z.enum(NOTIFICATION_CHANNELS).openapi({
      description:
        "Where it is delivered: in the app, as an OS banner (which also needs pushOptIn), or by email (offered only on the categories that mail)",
      example: "OS_BANNER",
    }),
    enabled: z.boolean().openapi({
      description: "Whether the reader wants this category on this channel",
      example: true,
    }),
  })
  .openapi("NotificationPreference");

export const userPreferencesResponseSchema = z.object({
  marketingOptIn: z.boolean().openapi({
    description: "Whether the user wants to receive marketing emails",
    example: true,
  }),
  notificationsOptIn: z.boolean().openapi({
    description:
      "Deprecated compatibility field for existing v1 clients. Does not control notification delivery",
    deprecated: true,
    example: true,
  }),
  pushOptIn: z.boolean().openapi({
    description:
      "Whether the user wants OS banners while Sokosumi is closed (push)",
    example: false,
  }),
  showRoomUnreadCount: z.boolean().openapi({
    description:
      "Whether chat sidebar rows show a room's unread message count. On unless the reader switched it off (ADR-0038). Display only: it changes no notification delivery",
    example: true,
  }),
  tagDirectMessages: z.boolean().default(false).openapi({
    description:
      "Whether Jev may read this person's person-to-person Directs to sort and highlight them (chat signals). Off by default; a Direct is read only when every human in it turned this on. Channels are always read.",
    example: false,
  }),
  notificationPreferences: z.array(notificationPreferenceSchema).openapi({
    description:
      "Every cell of the notification preference matrix, with defaults already applied. The Mailbox categories are left out unless includeMailbox=true",
  }),
});

export const utmAttributionRequestSchema = z
  .object({
    utm_source: z.string().min(1).max(255).openapi({
      description: "Campaign source (e.g. utm_source)",
      example: "google",
    }),
    utm_medium: z.string().max(255).optional().openapi({
      description: "Campaign medium (e.g. utm_medium)",
      example: "cpc",
    }),
    utm_campaign: z.string().max(255).optional().openapi({
      description: "Campaign name (e.g. utm_campaign)",
      example: "spring_launch",
    }),
    utm_term: z.string().max(255).optional().openapi({
      description: "Paid keyword term (e.g. utm_term)",
      example: "ai agents",
    }),
    utm_content: z.string().max(255).optional().openapi({
      description: "Content/creative variant (e.g. utm_content)",
      example: "hero_cta",
    }),
    referrer: z.string().max(255).optional().openapi({
      description: "Referring URL captured on landing",
      example: "https://example.com",
    }),
    landingPage: z.string().max(255).optional().openapi({
      description: "First page the visitor landed on",
      example: "https://sokosumi.com/",
    }),
    capturedAt: dateTimeSchema.openapi({
      description: "When the UTM data was captured on the client",
    }),
  })
  .openapi("UtmAttributionRequest");

export const utmAttributionResponseSchema = z
  .object({
    id: z.string().openapi({
      description: "Identifier of the created UTM attribution record",
      example: "550e8400-e29b-41d4-a716-446655440000",
    }),
    convertedAt: dateTimeSchema.openapi({
      description: "When the attribution was recorded against the user",
    }),
  })
  .openapi("UtmAttributionResponse");

export const signUpConversionResponseSchema = z
  .object({
    provider: z.enum(SOCIAL_PROVIDER_IDS).nullable().openapi({
      description:
        "The social provider the user just signed up with, answered to the first claim only. Null when there is no uncounted social sign-up.",
      example: "google",
    }),
  })
  .openapi("SignUpConversionResponse");

export const signUpContextSchema = z
  .object({
    origin: z.string().openapi({
      description:
        "The product the account was created through: `sokosumi`, a first-party client's sign-up origin such as `cmo`, or `unknown` for a client without one.",
      example: "cmo",
    }),
    context: z
      .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
      .openapi({
        description:
          "The values the sign-up origin handed over, as untrusted text, numbers or booleans.",
        example: { url: "nmkr.io" },
      }),
    createdAt: dateTimeSchema.openapi({
      description: "When the sign-up was recorded",
    }),
  })
  .openapi("SignUpContext");

export const signUpConversionRequestSchema = z
  .object({
    utmAttribution: utmAttributionRequestSchema.optional(),
  })
  .openapi("SignUpConversionRequest");

const creditWalletScopeSchema = z.enum(["organization", "personal"]).openapi({
  description:
    "Which credit wallet this payload is for: the user's personal credits, or the organization credit pool",
  example: "personal",
});

export const creditsResponseSchema = z.object({
  scope: creditWalletScopeSchema,
  spendable: z.number().openapi({
    description:
      "Current available total for this wallet (same value as deprecated `credits.total`)",
    example: 70,
  }),
  subscription: subscriptionSchema.nullable().openapi({
    description:
      "Active subscription and period credit breakdown for the billing context",
  }),
  extra: creditsResponseExtraSchema.openapi({
    description:
      "`extra.credits`: non-subscription totals (sums over `extra.buckets` lines without a `project`). `extra.buckets`: per-bucket lines, Project credits included.",
  }),
  enterprise: creditsResponseEnterpriseWalletSchema.nullable().openapi({
    description:
      "Enterprise contract wallet for this organization context; null when the org is not on an enterprise contract",
  }),
  credits: creditsDeprecatedMirrorSchema.openapi({
    deprecated: true,
    description:
      "Deprecated: prefer `spendable`, top-level `subscription`, and `extra.credits`. `total` equals `spendable`; `buffer` is extra remaining with the enterprise pool stripped.",
  }),
  network: z.enum(NETWORKS),
});

export const updateUserNameSchema = z
  .object({
    firstName: z.string().trim().min(1).optional().openapi({ example: "Ada" }),
    lastName: z
      .string()
      .trim()
      .min(1)
      .optional()
      .openapi({ example: "Lovelace" }),
    name: z
      .string()
      .trim()
      .min(1)
      .max(USER_NAME_MAX_LENGTH)
      .optional()
      .openapi({
        example: "Ada Lovelace",
        description:
          "The display name other members see. Omitted, it stays as it is.",
      }),
  })
  .superRefine(({ firstName, lastName, name }, ctx) => {
    if ((firstName === undefined) !== (lastName === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: [firstName === undefined ? "firstName" : "lastName"],
        message: "Send firstName and lastName together.",
      });
    } else if (firstName === undefined && name === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["name"],
        message: "Send name (the display name), or firstName and lastName.",
      });
    } else if (
      firstName !== undefined &&
      lastName !== undefined &&
      !isFirstAndLastNameWithinLimit(firstName, lastName)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["lastName"],
        message: "First and last name are too long",
      });
    }
  })
  .openapi("UpdateUserName");
