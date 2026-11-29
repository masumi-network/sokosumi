import { type KeyboardEvent, type MouseEvent, useRef } from "react";

const ARROW_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

/**
 * Makes a Radix radio group choose on the arrow keys only, and on a click.
 *
 * Radix moves focus a tick after an arrow's keydown and chooses the radio that
 * takes focus only while some arrow is still down anywhere on the page. An
 * instant press so moved focus but kept the old choice, and an arrow held
 * outside the group made a pointer press choose on the way down, before the
 * press could be cancelled (WCAG 2.5.2).
 *
 * Spread `groupProps` on the group and `itemProps(choose)` on each item. A
 * plain arrow on an item (the only arrow Radix moves focus for) lets the next
 * focus choose, until Radix's move has run. Any other focus (a pointer press,
 * a screen reader, a script) chooses nothing, and the click Radix sends on it
 * is dropped. A real click or tap still chooses through Radix.
 */
export function useArrowChoice() {
  const arrowed = useRef(false);
  const dropClick = useRef(false);
  return {
    groupProps: {
      onKeyDown: (event: KeyboardEvent) => {
        if (
          !ARROW_KEYS.has(event.key) ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          event.shiftKey ||
          (event.target as Element).getAttribute("role") !== "radio"
        )
          return;
        arrowed.current = true;
        // Queued after Radix's focus move, which the item's own keydown queued.
        setTimeout(() => {
          arrowed.current = false;
        });
      },
    },
    itemProps: (choose: () => void) => ({
      onFocus: () => {
        const fromArrow = arrowed.current;
        arrowed.current = false;
        // Radix's click comes inside this focus event; a later real click does not.
        dropClick.current = !fromArrow;
        queueMicrotask(() => {
          dropClick.current = false;
        });
        if (fromArrow) choose();
      },
      onClick: (event: MouseEvent) => {
        if (dropClick.current) event.preventDefault();
      },
    }),
  };
}
