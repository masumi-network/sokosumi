/**
 * One edit with both sides, so it can be undone and redone. A null column is
 * the row's archived flag, which is how a delete (and an undone insert) works.
 */
export interface CellEdit {
  rowId: string;
  columnId: string | null;
  before: unknown;
  after: unknown;
}
/** The edits one user action made, undone together (paste, fill, delete). */
export type UndoStep = CellEdit[];

/** Session undo/redo. A new action drops the redo side. */
export function createUndoStack() {
  const undo: UndoStep[] = [];
  let redo: UndoStep[] = [];
  return {
    push(step: UndoStep) {
      if (!step.length) return;
      undo.push(step);
      redo = [];
    },
    /** The step to reverse; swap before/after when applying it. */
    undo() {
      const step = undo.pop();
      if (step) redo.push(step);
      return step;
    },
    redo() {
      const step = redo.pop();
      if (step) undo.push(step);
      return step;
    },
    /** The step Undo would reverse next. */
    last: () => undo.at(-1),
    canUndo: () => undo.length > 0,
    canRedo: () => redo.length > 0,
  };
}
