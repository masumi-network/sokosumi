const CONFIRMED = / \[confirmed [×x](\d{1,4}), last \d{4}-\d{2}-\d{2}\]$/gm;
const UNCONFIRMED = / \[unconfirmed since \d{4}-\d{2}-\d{2}\]$/gm;

/**
 * A bot's memory as its owner reads it. A rule ends with the evidence the
 * nightly review keeps (`[confirmed ×3, last 2026-12-18]`,
 * `[unconfirmed since 2026-12-01]`); the owner sees how often a rule held up
 * and nothing for one that is new.
 */
export function memoryForOwner(
  markdown: string,
  confirmed: (times: number) => string,
): string {
  return markdown
    .replaceAll(UNCONFIRMED, "")
    .replaceAll(
      CONFIRMED,
      (_match, times: string) => ` *(${confirmed(Number(times))})*`,
    );
}
