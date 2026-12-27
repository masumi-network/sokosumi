import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import messages from "../../../../../messages/en.json";
import { SeoAgentOrb } from "./seo-chat-turn";

const { mountSpy, setExpressionSpy, setSpeedSpy, pulseSpy, toDataURLSpy } =
  vi.hoisted(() => {
    const setExpressionSpy = vi.fn();
    const setSpeedSpy = vi.fn();
    const pulseSpy = vi.fn();
    const mountSpy = vi.fn(() => ({
      stop: vi.fn(),
      params: {
        paletteId: "pastel-purple",
        paint: {
          stops: ["#fff", "#eee", "#ddd"] as [string, string, string],
          rim: "#ccc",
          halo: "#bbb",
          ink: "#000",
        },
        light: 0,
        pulse: 1,
      },
      setExpression: setExpressionSpy,
      setSpeed: setSpeedSpy,
      pulse: pulseSpy,
    }));
    const toDataURLSpy = vi.fn(() => "data:image/png;base64,orb");
    return {
      mountSpy,
      setExpressionSpy,
      setSpeedSpy,
      pulseSpy,
      toDataURLSpy,
    };
  });

vi.mock("@/lib/aurora-orb", () => ({
  mount: mountSpy,
  toDataURL: toDataURLSpy,
}));

afterEach(() => {
  vi.clearAllMocks();
});

describe("SeoAgentOrb", () => {
  it("cycles playful quips on click and renders an accessible button when interactive", () => {
    render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <SeoAgentOrb />
      </NextIntlClientProvider>,
    );
    const orb = screen.getByTestId("seo-agent-orb");
    expect(orb.tagName.toLowerCase()).toBe("button");
    expect(orb.className).toContain("hit-area");
    expect(screen.queryByTestId("seo-agent-orb-quip")).toBeNull();

    fireEvent.click(orb);
    expect(screen.getByTestId("seo-agent-orb-quip")).toHaveTextContent(
      "Ask me about a page",
    );

    fireEvent.click(orb);
    expect(screen.getByTestId("seo-agent-orb-quip")).toHaveTextContent(
      "Want a second look?",
    );
  });

  it("keeps the live canvas mounted with idle bot eyes at rest and modulates speed and expression smoothly", () => {
    render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <SeoAgentOrb />
      </NextIntlClientProvider>,
    );
    const orb = screen.getByTestId("seo-agent-orb");
    const canvasAtRest = orb.querySelector("canvas");
    expect(canvasAtRest).not.toBeNull();
    expect(mountSpy).toHaveBeenCalledTimes(1);
    expect(mountSpy).toHaveBeenCalledWith(
      canvasAtRest,
      expect.objectContaining({ expression: "idle", speed: 0.35 }),
    );

    fireEvent.mouseEnter(orb);
    expect(orb.querySelector("canvas")).toBe(canvasAtRest);
    expect(mountSpy).toHaveBeenCalledTimes(1);
    expect(setExpressionSpy).toHaveBeenLastCalledWith("curious");
    expect(setSpeedSpy).toHaveBeenLastCalledWith(1.2);

    fireEvent.click(orb);
    expect(orb.querySelector("canvas")).toBe(canvasAtRest);
    expect(pulseSpy).toHaveBeenLastCalledWith("wink", 1600);
    expect(setExpressionSpy).toHaveBeenLastCalledWith("wink");

    fireEvent.mouseLeave(orb);
    expect(orb.querySelector("canvas")).toBe(canvasAtRest);
    expect(mountSpy).toHaveBeenCalledTimes(1);
  });

  it("returns smoothly to idle expression and calm speed when hover ends without an active reaction", () => {
    render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <SeoAgentOrb />
      </NextIntlClientProvider>,
    );
    const orb = screen.getByTestId("seo-agent-orb");
    const canvasAtRest = orb.querySelector("canvas");

    fireEvent.mouseEnter(orb);
    expect(setExpressionSpy).toHaveBeenLastCalledWith("curious");
    expect(setSpeedSpy).toHaveBeenLastCalledWith(1.2);

    fireEvent.mouseLeave(orb);
    expect(orb.querySelector("canvas")).toBe(canvasAtRest);
    expect(mountSpy).toHaveBeenCalledTimes(1);
    expect(setExpressionSpy).toHaveBeenLastCalledWith("idle");
    expect(setSpeedSpy).toHaveBeenLastCalledWith(0.35);
  });

  it("renders a purely decorative orb with idle bot eyes and no button when interactive is false", () => {
    render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <h3>
          <SeoAgentOrb interactive={false} className="size-5" />
          <span>What to do next</span>
        </h3>
      </NextIntlClientProvider>,
    );
    expect(screen.queryByTestId("seo-agent-orb")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(
      screen.getByRole("heading", { name: "What to do next" }),
    ).toBeVisible();
    expect(toDataURLSpy).toHaveBeenCalledWith("sokosumi-seo-agent", 64, "idle");
  });
});
