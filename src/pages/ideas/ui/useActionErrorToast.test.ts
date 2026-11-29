import { describe, expect, it, vi } from "vitest";

// No DOM here: run effects by hand, re-running one when its deps change.
const effects = vi.hoisted(() => ({ last: null as unknown[] | null }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useEffect: (effect: () => void, deps: unknown[]) => {
      const changed =
        !effects.last || deps.some((value, index) => !Object.is(value, effects.last?.[index]));
      effects.last = deps;
      if (changed) effect();
    },
  };
});

import { useActionErrorToast } from "./useActionErrorToast";

describe("useActionErrorToast", () => {
  it("toasts an error raised while the drawer was open once it closes", () => {
    effects.last = null;
    const notify = vi.fn(() => 1);
    const dismiss = vi.fn();
    useActionErrorToast("Couldn't trash", true, notify, dismiss);
    expect(notify).not.toHaveBeenCalled();
    useActionErrorToast("Couldn't trash", false, notify, dismiss);
    expect(notify).toHaveBeenCalledWith("Couldn't trash", "error", undefined, dismiss);
  });

  it("does nothing without an error", () => {
    effects.last = null;
    const notify = vi.fn(() => 1);
    useActionErrorToast(null, false, notify, vi.fn());
    expect(notify).not.toHaveBeenCalled();
  });
});
