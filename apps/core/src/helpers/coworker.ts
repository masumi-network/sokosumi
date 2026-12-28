import { Prisma } from "@sokosumi/database";

import { mapVendor } from "@/helpers/vendor";
import { coworkerSchema } from "@/schemas/coworker.schema";

type CoworkerWithVendor = Prisma.CoworkerGetPayload<{
  include: typeof coworkerInclude;
}>;

/**
 * A Coworker made for its owner's own runtime: owned, chat only, no provider
 * URL. Admin-configured Coworkers with Task capability or a provider URL are
 * not, even when a runtime also answers them.
 */
export const selfServiceCoworkerWhere = {
  chatRuntimeOwnerUserId: { not: null },
  capabilities: { equals: ["chat"] },
  OR: [{ baseURL: null }, { baseURL: "" }],
} satisfies Prisma.CoworkerWhereInput;

/**
 * Account deletion writes this as the metadata of the owner's self-service
 * Coworkers: the owner column is cleared by the foreign key, and this keeps
 * the retired record private (`buildRuntimeCoworkerVisibilityWhere`).
 */
export const RETIRED_RUNTIME_COWORKER_METADATA = {
  channels: {},
  retiredWithRuntimeOwner: true,
};

export const coworkerNotRetiredWhere = {
  OR: [
    { metadata: { path: ["retiredWithRuntimeOwner"], equals: Prisma.AnyNull } },
    { metadata: { path: ["retiredWithRuntimeOwner"], not: true } },
  ],
} satisfies Prisma.CoworkerWhereInput;

export const coworkerInclude = {
  vendor: true,
} as const satisfies Prisma.CoworkerInclude;

export function mapCoworker(coworker: CoworkerWithVendor) {
  return coworkerSchema.parse({
    ...coworker,
    legacyUnrestricted: coworker.legacyUnrestricted ?? false,
    vendor: mapVendor(coworker.vendor),
    chatRuntimeOwnerUserId: undefined,
  });
}

/** Adds `chatRuntimeOwnerUserId`, which names a user: only for a caller who manages the Coworker. */
export function mapManagedCoworker(coworker: CoworkerWithVendor) {
  return {
    ...mapCoworker(coworker),
    chatRuntimeOwnerUserId: coworker.chatRuntimeOwnerUserId,
  };
}
