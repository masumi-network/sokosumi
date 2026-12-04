import { render, renderHook } from "@testing-library/react";
import { Activity } from "react";
import { afterEach, describe, expect, it } from "vitest";

import {
  SEO_ASK_BUTTON_ROOT_ATTRIBUTE,
  useSeoAskButtonToastOffset,
} from "./use-seo-ask-button-toast-offset";

const hasMarker = () =>
  document.documentElement.hasAttribute(SEO_ASK_BUTTON_ROOT_ATTRIBUTE);

function ToastOffsetProbe() {
  useSeoAskButtonToastOffset();
  return null;
}

describe("useSeoAskButtonToastOffset", () => {
  afterEach(() => {
    document.documentElement.style.removeProperty("--toast-bottom-offset");
    document.documentElement.removeAttribute(SEO_ASK_BUTTON_ROOT_ATTRIBUTE);
  });

  it("sets --toast-bottom-offset to 76px on mount and removes it on unmount", () => {
    const { unmount } = renderHook(() => useSeoAskButtonToastOffset());

    expect(
      document.documentElement.style.getPropertyValue("--toast-bottom-offset"),
    ).toBe("76px");
    expect(hasMarker()).toBe(true);

    unmount();

    expect(
      document.documentElement.style.getPropertyValue("--toast-bottom-offset"),
    ).toBe("");
    expect(hasMarker()).toBe(false);
  });

  // The ask button's scroll room keys on this marker: a hidden route must not keep it.
  it("removes --toast-bottom-offset and the root marker when hidden under React Activity and restores them on reveal", () => {
    const { rerender } = render(
      <Activity mode="visible">
        <ToastOffsetProbe />
      </Activity>,
    );

    expect(
      document.documentElement.style.getPropertyValue("--toast-bottom-offset"),
    ).toBe("76px");
    expect(hasMarker()).toBe(true);

    rerender(
      <Activity mode="hidden">
        <ToastOffsetProbe />
      </Activity>,
    );
    expect(
      document.documentElement.style.getPropertyValue("--toast-bottom-offset"),
    ).toBe("");
    expect(hasMarker()).toBe(false);

    rerender(
      <Activity mode="visible">
        <ToastOffsetProbe />
      </Activity>,
    );
    expect(
      document.documentElement.style.getPropertyValue("--toast-bottom-offset"),
    ).toBe("76px");
    expect(hasMarker()).toBe(true);
  });

  it("keeps --toast-bottom-offset and the root marker while another button still shows", () => {
    const { rerender, unmount } = render(
      <>
        <Activity mode="visible">
          <ToastOffsetProbe />
        </Activity>
        <Activity mode="visible">
          <ToastOffsetProbe />
        </Activity>
      </>,
    );

    rerender(
      <>
        <Activity mode="hidden">
          <ToastOffsetProbe />
        </Activity>
        <Activity mode="visible">
          <ToastOffsetProbe />
        </Activity>
      </>,
    );
    expect(
      document.documentElement.style.getPropertyValue("--toast-bottom-offset"),
    ).toBe("76px");
    expect(hasMarker()).toBe(true);

    unmount();
    expect(
      document.documentElement.style.getPropertyValue("--toast-bottom-offset"),
    ).toBe("");
    expect(hasMarker()).toBe(false);
  });
});
