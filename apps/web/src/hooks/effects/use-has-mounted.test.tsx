import { renderHook } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { useHasMounted } from "./use-has-mounted";

describe("useHasMounted", () => {
  it("is false on the first render and true after mount", () => {
    function Probe() {
      return <span>{String(useHasMounted())}</span>;
    }
    expect(renderToString(<Probe />)).toContain("false");

    const { result } = renderHook(() => useHasMounted());
    expect(result.current).toBe(true);
  });
});
