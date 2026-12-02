import { expect, it } from "vitest";
import { createUndoStack } from "./sheet-undo";

const edit = (after: string) => [
  { rowId: "r", columnId: "c", before: "a", after },
];
it("undoes, redoes, and a new edit drops redo", () => {
  const stack = createUndoStack();
  stack.push(edit("b"));
  stack.push(edit("c"));
  expect(stack.undo()?.[0].after).toBe("c");
  expect(stack.canRedo()).toBe(true);
  expect(stack.redo()?.[0].after).toBe("c");
  stack.undo();
  stack.push(edit("d"));
  expect(stack.canRedo()).toBe(false);
  expect(stack.undo()?.[0].after).toBe("d");
  stack.undo();
  expect(stack.undo()).toBeUndefined();
});
