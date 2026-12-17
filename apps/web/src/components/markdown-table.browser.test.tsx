import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import Markdown from "./markdown";

const COLUMNS = 10;
const url = (n: number) =>
  `www.travelling-dippegucker.de/segeln-auf-der-ostsee-${n}-wie-sieht-es-aus-das-richtige-boot/`;
// An SEO report row: long scheme-less URLs beside short numbers and prose.
const cells = (n: number) => [
  String(n),
  url(n),
  "segeln ostsee boot",
  "4.4",
  "12",
  "340",
  "2.1%",
  url(n + 10),
  "Title misses the main keyword and the meta description is too long",
  "Rewrite the title",
];
// Wider than the 28rem cap in any font: without the cap this one cell sets the column width.
const LONG = Array.from(
  { length: 6 },
  () => "The meta description repeats the title and runs past the result page",
).join(" ");
// The 28rem cap with box-sizing border-box, plus a pixel of rounding.
const CELL_CAP_PX = 448 + 1;
const row = (values: string[]) => `| ${values.join(" | ")} |`;
const TABLE = [
  row(Array.from({ length: COLUMNS }, (_, i) => `Column ${i + 1}`)),
  row(Array.from({ length: COLUMNS }, () => "---")),
  row(cells(1)),
  row(cells(2).with(8, LONG)),
].join("\n");

describe("Markdown table layout", () => {
  it.each([390, 1280])(
    "scrolls a wide table inside its frame at %i px",
    async (width) => {
      await page.viewport(width, 900);
      render(
        <div className="mx-auto flex max-w-3xl p-4">
          <div className="min-w-0 flex-1">
            <Markdown>{`Intro prose.\n\n${TABLE}`}</Markdown>
          </div>
        </div>,
      );
      const table = document.querySelector("table");
      const frame = table?.parentElement;
      if (!table || !frame) throw new Error("Missing table frame");
      const lineHeight = Number.parseFloat(
        getComputedStyle(table.rows[1].cells[0]).lineHeight,
      );
      // A cell is as tall as its row, so measure the URL links directly.
      const tallestCellLines =
        Math.max(
          ...[...table.querySelectorAll("td a")].map(
            (link) => link.getBoundingClientRect().height,
          ),
        ) / lineHeight;
      const widestCell = Math.max(
        ...[...table.querySelectorAll("td")].map(
          (cell) => cell.getBoundingClientRect().width,
        ),
      );
      expect(frame.scrollWidth).toBeGreaterThan(frame.clientWidth);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
        document.documentElement.clientWidth,
      );
      // Squished columns stacked a URL over 20 lines; capped cells wrap to a few.
      expect(tallestCellLines).toBeLessThan(5);
      expect(widestCell).toBeLessThanOrEqual(CELL_CAP_PX);
    },
  );
});
