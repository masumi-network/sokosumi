import { expect, it } from "vitest";
import {
  CHAT_MIN_HEIGHT,
  CHAT_MIN_WIDTH,
  chatEdges,
  clampChatPlace,
  parseChatPlace,
  resizeChatPlace,
} from "./chat-place";

const window = { width: 1200, height: 800 };

it("reads a stored place and refuses anything that is not four numbers", () => {
  expect(parseChatPlace('{"x":10,"y":20,"width":400,"height":500}')).toEqual({
    x: 10,
    y: 20,
    width: 400,
    height: 500,
  });
  expect(parseChatPlace(null)).toBeNull();
  expect(parseChatPlace("not json")).toBeNull();
  expect(parseChatPlace('{"x":10,"y":20,"width":400}')).toBeNull();
  expect(parseChatPlace('{"x":"10","y":20,"width":400,"height":500}')).toBe(
    null,
  );
  expect(parseChatPlace("null")).toBeNull();
});

it("moves a panel dragged past an edge back inside the window", () => {
  expect(
    clampChatPlace({ x: -300, y: 900, width: 400, height: 500 }, window),
  ).toEqual({ x: 8, y: 292, width: 400, height: 500 });
  expect(
    clampChatPlace({ x: 1000, y: -40, width: 400, height: 500 }, window),
  ).toEqual({ x: 792, y: 8, width: 400, height: 500 });
});

it("shrinks a panel bigger than the window, but never under the minimum", () => {
  expect(
    clampChatPlace({ x: 0, y: 0, width: 2000, height: 2000 }, window),
  ).toEqual({ x: 8, y: 8, width: 1184, height: 784 });
  expect(
    clampChatPlace({ x: 100, y: 100, width: 10, height: 10 }, window),
  ).toEqual({ x: 100, y: 100, width: CHAT_MIN_WIDTH, height: CHAT_MIN_HEIGHT });
});

it("resizes from any side while the opposite side stays put", () => {
  const from = { x: 400, y: 200, width: 500, height: 500 };
  // The left side follows the pointer; the right side stays at 900.
  expect(resizeChatPlace(from, chatEdges("w"), -100, 30, window)).toEqual({
    x: 300,
    y: 200,
    width: 600,
    height: 500,
  });
  // The top left corner stops at the minimum size and at the window's edge.
  expect(resizeChatPlace(from, chatEdges("nw"), 400, -500, window)).toEqual({
    x: 900 - CHAT_MIN_WIDTH,
    y: 8,
    width: CHAT_MIN_WIDTH,
    height: 692,
  });
  // The bottom right corner stops at the window's edge.
  expect(resizeChatPlace(from, chatEdges("se"), 900, 900, window)).toEqual({
    x: 400,
    y: 200,
    width: 792,
    height: 592,
  });
});
