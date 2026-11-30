import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { CusoWall } from "./cuso-scenery";

it("draws the wall as hidden art with no text", () => {
  const html = renderToStaticMarkup(<CusoWall />);
  expect(html).toContain('aria-hidden="true"');
  expect(html).not.toContain("<text");
});
