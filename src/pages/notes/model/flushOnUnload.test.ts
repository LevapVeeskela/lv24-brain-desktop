import { describe, expect, it, vi } from "vitest";
import { flushOnUnload } from "./flushOnUnload";

describe("flushOnUnload", () => {
  it("flushes on beforeunload and pagehide until stopped", () => {
    const target = new EventTarget();
    const flush = vi.fn();
    const stop = flushOnUnload(flush, target);
    target.dispatchEvent(new Event("beforeunload"));
    target.dispatchEvent(new Event("pagehide"));
    expect(flush).toHaveBeenCalledTimes(2);
    stop();
    target.dispatchEvent(new Event("pagehide"));
    expect(flush).toHaveBeenCalledTimes(2);
  });
});
