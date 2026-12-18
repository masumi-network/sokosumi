import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  stubLoadedImage,
  stubPendingImageLoad,
} from "@/test/stub-pending-image-load";
import { SokoBotSetupHeader } from "./setup-steps";

describe("SokoBotSetupHeader", () => {
  stubPendingImageLoad();

  it("marks the empty face spot with a bot icon, hidden from screen readers", () => {
    const { container } = render(
      <SokoBotSetupHeader title="Name your Soko Bot" hint="Hint" />,
    );
    const disc = container.querySelector("header > span");
    expect(disc?.getAttribute("aria-hidden")).toBe("true");
    expect(disc?.querySelector("svg.lucide-bot")).not.toBeNull();
  });

  it("keeps the bot icon disc until the picture loads, then shows the picture", () => {
    const { container } = render(
      <SokoBotSetupHeader
        imageUrl="https://cdn.example/pip.webp"
        title="Connect"
        hint="Hint"
      />,
    );
    const image = container.querySelector("img");
    expect(container.querySelector("svg.lucide-bot")).not.toBeNull();
    expect(image?.className).toContain("opacity-0");

    fireEvent.load(image as HTMLImageElement);

    expect(image?.className).toContain("opacity-100");
  });

  it("shows a picture the browser already has at once", () => {
    const restore = stubLoadedImage(512);
    const { container } = render(
      <SokoBotSetupHeader
        imageUrl="https://cdn.example/pip.webp"
        title="Connect"
        hint="Hint"
      />,
    );
    expect(container.querySelector("img")?.className).toContain("opacity-100");
    restore();
  });
});
