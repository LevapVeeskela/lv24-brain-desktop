import { describe, expect, it, vi } from "vitest";
import { startContextPull, type ContextPullTargets } from "./contextPull";

interface Targets extends ContextPullTargets {
  window: EventTarget;
  doc: EventTarget & { visibilityState: DocumentVisibilityState };
}

function targets(): Targets {
  const doc = Object.assign(new EventTarget(), {
    visibilityState: "visible" as DocumentVisibilityState,
  });
  return { window: new EventTarget(), document: doc, doc };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("startContextPull", () => {
  it("pulls on mount, on focus and on becoming visible", async () => {
    const t = targets();
    const queue = ["idea:idea-a", null, "record:note-b"];
    const take = vi.fn(async () => queue.shift() ?? null);
    const seen: string[] = [];
    startContextPull(take, (context) => seen.push(context), t);
    await flush();
    t.window.dispatchEvent(new Event("focus"));
    await flush();
    t.doc.dispatchEvent(new Event("visibilitychange"));
    await flush();
    expect(take).toHaveBeenCalledTimes(3);
    expect(seen).toEqual(["idea:idea-a", "record:note-b"]);
  });

  it("does not pull while hidden and stops after cleanup", async () => {
    const t = targets();
    const take = vi.fn(async () => "idea:idea-a");
    const seen: string[] = [];
    t.doc.visibilityState = "hidden";
    const stop = startContextPull(take, (context) => seen.push(context), t);
    t.doc.dispatchEvent(new Event("visibilitychange"));
    expect(take).not.toHaveBeenCalled();

    t.doc.visibilityState = "visible";
    t.window.dispatchEvent(new Event("focus"));
    stop();
    await flush();
    expect(seen).toEqual([]);
    t.window.dispatchEvent(new Event("focus"));
    expect(take).toHaveBeenCalledTimes(1);
  });

  it("keeps going after a failed pull", async () => {
    const t = targets();
    const take = vi
      .fn<() => Promise<string | null>>()
      .mockRejectedValueOnce(new Error("ipc"))
      .mockResolvedValueOnce("memo:memo-1");
    const seen: string[] = [];
    startContextPull(take, (context) => seen.push(context), t);
    await flush();
    t.window.dispatchEvent(new Event("focus"));
    await flush();
    expect(seen).toEqual(["memo:memo-1"]);
  });
});
