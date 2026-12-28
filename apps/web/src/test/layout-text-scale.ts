import { onTestFinished } from "vitest";

// WebKit can default to 13px. Keep the original fixtures' 16px rem baseline.
export function setLayoutTextScale(textScale = 1) {
  const { style } = document.documentElement;
  const previous = style.fontSize;
  style.fontSize = `${16 * textScale}px`;
  onTestFinished(() => {
    style.fontSize = previous;
  });
}
