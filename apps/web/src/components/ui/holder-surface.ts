/**
 * The page surfaces every app page uses (DESIGN.md, Page surfaces): white
 * boxes with a thin line on the white page. Kept out of client modules so
 * Server Components can import it.
 */

/** A box around a list, a table or an empty state. */
export const LIST_BOX_CLASS =
  "border-border overflow-clip rounded-xl border";

/**
 * Holds the items of a list or a grid. It has no look of its own: where its
 * items stack (`flex flex-col`, or a `ul`), `.page-holder` in page-surfaces.css joins
 * them into one box with hairlines. In a grid each item keeps its own box.
 */
export const HOLDER_CLASS = "page-holder rounded-xl";

/** One item inside a holder: page background, outlined. */
export const HOLDER_ITEM_CLASS =
  "page-holder-item bg-background rounded-lg border border-border";

/** An item that responds to the pointer. */
export const HOLDER_ITEM_HOVER_CLASS = "hover:bg-accent transition-colors";
