import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { CUSO_ENVS, CusoScenery, cusoEnvFrom } from "./cuso-scenery";

it("names a set only for a known ?cuso-env", () => {
  expect(cusoEnvFrom("")).toBeNull();
  expect(cusoEnvFrom("?cuso-env=sofa")).toBeNull();
  for (const env of CUSO_ENVS)
    expect(cusoEnvFrom(`?cuso-env=${env}`)).toBe(env);
});

it("draws every set as hidden art with no text", () => {
  for (const env of CUSO_ENVS) {
    const html = renderToStaticMarkup(<CusoScenery env={env} />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain("<text");
  }
});
