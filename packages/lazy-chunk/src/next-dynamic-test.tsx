import { type ComponentType, use } from "react";

/**
 * `next/dynamic` for tests that render a lazily split tree and read it at once. Each loader starts when its
 * module is evaluated; after `await nextDynamicLoaded()` every component renders in the same pass, as a static
 * import would. Use: `vi.mock("next/dynamic", () => import("@/test/next-dynamic"))` and
 * `beforeAll(nextDynamicLoaded)`.
 */
type Loaded<P> = ComponentType<P> | { default: ComponentType<P> };

const loads: Promise<unknown>[] = [];

export default function dynamic<P extends object>(
  load: () => Promise<Loaded<P>>,
): ComponentType<P> {
  let loaded: ComponentType<P> | undefined;
  const loading = load().then((module) => {
    loaded = "default" in module ? module.default : module;
    return loaded;
  });
  loads.push(loading);
  return function DynamicComponent(props: P) {
    // Loaded: render in this pass. Not yet: suspend, as the real one does.
    const Component = loaded ?? use(loading);
    return <Component {...props} />;
  };
}

/** Waits for every loader, including those a loaded module starts in turn. */
export async function nextDynamicLoaded(): Promise<void> {
  let count: number;
  do {
    count = loads.length;
    await Promise.all(loads);
  } while (count !== loads.length);
}
