import { MobileStackedMenuSkeleton } from "@/app/components/mobile-stacked-menu/mobile-stacked-menu-skeleton";

/** Sync shell only — no cookies/`connection()` (Instant Nav). */
export default function YouHelpLoading() {
  return <MobileStackedMenuSkeleton rows={2} />;
}
