export const RAIL_COLLAPSED_STORAGE_KEY = "sokosumi:rail-collapsed";

/** Set on `<html>` while the desktop rail is collapsed; the rail's width and labels key off it. */
export const RAIL_COLLAPSED_ATTRIBUTE = "data-rail-collapsed";

/**
 * Pre-paint mark for a collapsed rail. The app shell is a static prerender
 * that always draws the rail expanded, so without this it narrows after load.
 */
export const RAIL_COLLAPSED_BOOT_SCRIPT = `(function(){try{
if(localStorage.getItem(${JSON.stringify(RAIL_COLLAPSED_STORAGE_KEY)})==="1")document.documentElement.setAttribute(${JSON.stringify(RAIL_COLLAPSED_ATTRIBUTE)},"");
}catch(_){}})();`;
