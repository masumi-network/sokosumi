/**
 * A wrapping line of labels in a row, with a dot between two of them that never ends or starts a line, as
 * SeoMetaLine: each item carries its dot in its own start padding, and the line cuts the dot of an item that
 * starts a line. The line holds no link, so it keeps 2 px outside its text, not 4.
 */
export const SEO_LABEL_LINE_CLASS =
  "-mx-0.5 flex flex-wrap items-center gap-x-2 overflow-x-clip px-0.5";
export const SEO_LABEL_ITEM_CLASS = "relative -ms-2 ps-2";

/** The dot before a label of such a line: a mark for the eye, not a word to read out. */
export function SeoLabelDot() {
  return (
    <span aria-hidden className="absolute start-0 w-2 text-center">
      ·
    </span>
  );
}
