import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { useMailboxNewMail } from "./use-mailbox-new-mail";

it("reports a count that goes up, not the first one or one that goes down", () => {
  const onNewMail = vi.fn();
  const { rerender } = renderHook(
    ({ count }) => useMailboxNewMail(count, onNewMail),
    { initialProps: { count: 2 } },
  );
  rerender({ count: 1 });
  expect(onNewMail).not.toHaveBeenCalled();
  rerender({ count: 2 });
  rerender({ count: 2 });
  expect(onNewMail).toHaveBeenCalledOnce();
});
