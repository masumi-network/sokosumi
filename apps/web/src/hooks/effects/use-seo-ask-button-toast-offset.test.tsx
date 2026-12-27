import { render } from "@testing-library/react";
import { Activity } from "react";
import { expect, it } from "vitest";
import {
  SEO_STICKY_TABS_ROOT_ATTRIBUTE,
  useSeoStickyTabsScrollPadding,
} from "./use-seo-ask-button-toast-offset";

const hasStickyTabsMarker = () =>
  document.documentElement.hasAttribute(SEO_STICKY_TABS_ROOT_ATTRIBUTE);

function StickyTabsProbe({ active = true }: { active?: boolean }) {
  useSeoStickyTabsScrollPadding(active);
  return null;
}

it("toggles the sticky-tabs root marker with active state and React Activity", () => {
  const { rerender, unmount } = render(
    <Activity mode="visible">
      <StickyTabsProbe active />
    </Activity>,
  );
  expect(hasStickyTabsMarker()).toBe(true);

  rerender(
    <Activity mode="hidden">
      <StickyTabsProbe active />
    </Activity>,
  );
  expect(hasStickyTabsMarker()).toBe(false);

  rerender(
    <Activity mode="visible">
      <StickyTabsProbe active />
    </Activity>,
  );
  expect(hasStickyTabsMarker()).toBe(true);

  rerender(
    <Activity mode="visible">
      <StickyTabsProbe active={false} />
    </Activity>,
  );
  expect(hasStickyTabsMarker()).toBe(false);

  unmount();
});
