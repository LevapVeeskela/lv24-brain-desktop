import { describe, expect, it, vi } from "vitest";
import {
  ContextInbox,
  startContextPull,
  type ContextPullTargets,
} from "./contextPull";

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

function deferred() {
  let resolve!: (value: string | null) => void;
  const promise = new Promise<string | null>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("startContextPull", () => {
  it("pulls on mount, on focus and on becoming visible", async () => {
    const t = targets();
    const queue = ["idea:idea-a", null, "record:note-b"];
    const take = vi.fn(async () => queue.shift() ?? null);
    const seen: string[] = [];
    startContextPull(new ContextInbox(take), (context) => seen.push(context), t);
    await flush();
    t.window.dispatchEvent(new Event("focus"));
    await flush();
    t.doc.dispatchEvent(new Event("visibilitychange"));
    await flush();
    expect(take).toHaveBeenCalledTimes(3);
    expect(seen).toEqual(["idea:idea-a", "record:note-b"]);
  });

  it("keeps a take that resolves after a remount (StrictMode) and delivers it once", async () => {
    const t = targets();
    const first = deferred();
    const take = vi
      .fn<() => Promise<string | null>>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(null);
    const inbox = new ContextInbox(take);
    const firstMount: string[] = [];
    const secondMount: string[] = [];

    const stop = startContextPull(inbox, (context) => firstMount.push(context), t);
    stop();
    startContextPull(inbox, (context) => secondMount.push(context), t);
    await flush(); // take #2 answers null first
    first.resolve("idea:idea-x");
    await flush();

    expect(take).toHaveBeenCalledTimes(2);
    expect(firstMount).toEqual([]);
    expect(secondMount).toEqual(["idea:idea-x"]);
  });

  it("marks a value Rust handed out as fresh and a replay as not", async () => {
    const t = targets();
    const inbox = new ContextInbox(
      vi
        .fn<() => Promise<string | null>>()
        .mockResolvedValueOnce("idea:idea-a")
        .mockResolvedValueOnce("idea:idea-a")
        .mockResolvedValue(null),
    );
    const seen: Array<[string, boolean]> = [];
    const stop = startContextPull(inbox, (context, fresh) => seen.push([context, fresh]), t);
    await flush();
    // The same idea opened again: Rust hands it out again, fresh.
    t.window.dispatchEvent(new Event("focus"));
    await flush();
    stop();
    startContextPull(inbox, (context, fresh) => seen.push([context, fresh]), t);
    await flush();
    expect(seen).toEqual([
      ["idea:idea-a", true],
      ["idea:idea-a", true],
      ["idea:idea-a", false],
    ]);
  });

  it("hands the held context to a later mount", async () => {
    const t = targets();
    const inbox = new ContextInbox(
      vi.fn<() => Promise<string | null>>().mockResolvedValueOnce("memo:memo-1").mockResolvedValue(null),
    );
    const stop = startContextPull(inbox, () => undefined, t);
    await flush();
    stop();
    const seen: string[] = [];
    startContextPull(inbox, (context) => seen.push(context), t);
    await flush();
    expect(seen).toEqual(["memo:memo-1"]);
  });

  it("does not pull while hidden and removes its listeners on cleanup", async () => {
    const t = targets();
    const take = vi.fn(async () => null);
    t.doc.visibilityState = "hidden";
    const stop = startContextPull(new ContextInbox(take), () => undefined, t);
    t.doc.dispatchEvent(new Event("visibilitychange"));
    expect(take).not.toHaveBeenCalled();

    t.doc.visibilityState = "visible";
    stop();
    t.window.dispatchEvent(new Event("focus"));
    t.doc.dispatchEvent(new Event("visibilitychange"));
    expect(take).not.toHaveBeenCalled();
  });

  it("keeps going after a failed pull", async () => {
    const t = targets();
    const take = vi
      .fn<() => Promise<string | null>>()
      .mockRejectedValueOnce(new Error("ipc"))
      .mockResolvedValueOnce("memo:memo-1");
    const seen: string[] = [];
    startContextPull(new ContextInbox(take), (context) => seen.push(context), t);
    await flush();
    t.window.dispatchEvent(new Event("focus"));
    await flush();
    expect(seen).toEqual(["memo:memo-1"]);
  });
});
