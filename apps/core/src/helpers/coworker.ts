import type { Prisma } from "@sokosumi/database";

import { mapVendor } from "@/helpers/vendor";
import { coworkerSchema } from "@/schemas/coworker.schema";

type CoworkerWithVendor = Prisma.CoworkerGetPayload<{
  include: typeof coworkerInclude;
}>;

export const coworkerInclude = {
  vendor: true,
} as const satisfies Prisma.CoworkerInclude;

export function mapCoworker(coworker: CoworkerWithVendor) {
  return coworkerSchema.parse({
    ...coworker,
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
