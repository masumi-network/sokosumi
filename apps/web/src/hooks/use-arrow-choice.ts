import { type KeyboardEvent, useRef } from "react";

const ARROW_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

/**
 * Lets the arrow keys choose in a Radix radio group even after a quick press.
 * Radix moves focus a tick after the keydown and chooses only if the key is
 * still down by then, so an instant press moved focus but kept the old choice.
 *
 * Spread `groupProps` on the group and call `onItemFocus` from each item's
 * `onFocus`: it chooses only when an arrow key in the group moved focus there.
 * A pointer press (which focuses on the way down, so a cancelled press must
 * not choose, WCAG 2.5.2), a screen reader's focus or a script's focus never
 * chooses; a click still does through Radix.
 */
export function useArrowChoice() {
  const arrowed = useRef(false);
  return {
    groupProps: {
      onKeyDown: (event: KeyboardEvent) => {
        arrowed.current = ARROW_KEYS.has(event.key);
      },
      onPointerDown: () => {
        arrowed.current = false;
      },
    },
    onItemFocus: (choose: () => void) => {
      if (!arrowed.current) return;
      arrowed.current = false;
      choose();
    },
  };
}
