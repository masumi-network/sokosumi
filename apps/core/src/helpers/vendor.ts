import { type Vendor, VendorTrustTier } from "@sokosumi/database";

import {
  adminVendorSchema,
  vendorMemberSchema,
  vendorSchema,
} from "@/schemas/vendor.schema";

export function mapVendor(vendor: Vendor) {
  return vendorSchema.parse({
    id: vendor.id,
    createdAt: vendor.createdAt,
    updatedAt: vendor.updatedAt,
    name: vendor.name,
    slug: vendor.slug,
    logos: {
      light: vendor.logoLight,
      dark: vendor.logoDark,
    },
    trustTier: vendor.trustTier ?? VendorTrustTier.THIRD_PARTY,
  });
}

export function mapAdminVendor(vendor: Vendor) {
  return adminVendorSchema.parse({
    ...mapVendor(vendor),
    listed: vendor.listed,
  });
}

export function mapVendorMember(member: {
  role: "admin" | "developer";
  user: {
    id: string;
    email: string;
    name: string | null;
  };
}) {
  return vendorMemberSchema.parse({
    id: member.user.id,
    email: member.user.email,
    name: member.user.name,
    role: member.role,
  });
}

export function vendorLogoCreateData(
  logos: { light?: string | null; dark?: string | null } | undefined,
): Pick<Vendor, "logoLight" | "logoDark"> {
  return {
    logoLight: logos?.light ?? null,
    logoDark: logos?.dark ?? null,
  };
}

export function vendorLogoPatchData(
  logos: { light?: string | null; dark?: string | null } | undefined,
): Partial<Pick<Vendor, "logoLight" | "logoDark">> {
  if (logos === undefined) {
    return {};
  }

  return {
    ...(logos.light !== undefined ? { logoLight: logos.light } : {}),
    ...(logos.dark !== undefined ? { logoDark: logos.dark } : {}),
  };
}
