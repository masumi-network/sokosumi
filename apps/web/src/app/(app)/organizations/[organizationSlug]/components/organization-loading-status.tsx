import { LoadingStatusRegion } from "@/components/loading-status";

/** Where the organization pages' loaders announce themselves. */
export const ORGANIZATION_LOADING_STATUS_ID = "organization-loading-status";

/** Mounted empty by the organization layouts, before any loader shows. */
export function OrganizationLoadingStatusRegion() {
  return <LoadingStatusRegion id={ORGANIZATION_LOADING_STATUS_ID} />;
}
