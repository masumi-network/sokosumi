import {
  readStoredPreference,
  writeStoredPreference,
} from "@/lib/utils/preference-storage";
import type { SidebarSection } from "./sidebar-sections";

export interface SidebarDestinationScope {
  userId: string;
  organizationId: string | null;
}

const CHANGE_EVENT = "sokosumi:sidebar-destination";

function storageKey(
  { userId, organizationId }: SidebarDestinationScope,
  group: SidebarSection,
) {
  return JSON.stringify([
    "sokosumi.sidebar-destination",
    userId,
    organizationId,
    group,
  ]);
}

export function readSidebarDestination(
  scope: SidebarDestinationScope,
  group: SidebarSection,
): string | null {
  return readStoredPreference(storageKey(scope, group), (raw) => raw);
}

export function rememberSidebarDestination(
  scope: SidebarDestinationScope,
  group: SidebarSection,
  destination: string,
) {
  if (readSidebarDestination(scope, group) === destination) return;
  writeStoredPreference(storageKey(scope, group), destination);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function subscribeSidebarDestination(onChange: () => void) {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}
