import { describe, expect, it, vi } from "vitest";
import { hideAfterFlush, notesKeyAction } from "./keyboard";
import { parseNotesContext } from "./context";

describe("notesKeyAction", () => {
  it("maps Ctrl+Enter to save and Esc to hide", () => {
    expect(notesKeyAction({ key: "Enter", ctrlKey: true, metaKey: false })).toBe("save");
    expect(notesKeyAction({ key: "Enter", ctrlKey: false, metaKey: true })).toBe("save");
    expect(notesKeyAction({ key: "Escape", ctrlKey: false, metaKey: false })).toBe("hide");
    expect(notesKeyAction({ key: "Enter", ctrlKey: false, metaKey: false })).toBeNull();
    expect(notesKeyAction({ key: "a", ctrlKey: true, metaKey: false })).toBeNull();
  });
});

describe("hideAfterFlush", () => {
  it("hides only after the flush settled", async () => {
    const order: string[] = [];
    let finish!: () => void;
    const flush = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = () => {
            order.push("flushed");
            resolve();
          };
        }),
    );
    const hide = vi.fn(async () => {
      order.push("hidden");
    });
    const done = hideAfterFlush({ flush }, { hide });
    await Promise.resolve();
    expect(hide).not.toHaveBeenCalled();
    finish();
    await done;
    expect(order).toEqual(["flushed", "hidden"]);
  });

  it("still hides when the flush failed (the text stays in the draft)", async () => {
    const hide = vi.fn(async () => undefined);
    await hideAfterFlush({ flush: async () => Promise.reject(new Error("x")) }, { hide });
    expect(hide).toHaveBeenCalledTimes(1);
  });
});

describe("parseNotesContext", () => {
  it("maps the inbox strings", () => {
    expect(parseNotesContext("idea:idea-2026-a")).toEqual({ context: { kind: "idea", id: "idea-2026-a" } });
    expect(parseNotesContext("record:decision-x")).toEqual({ context: { kind: "record", id: "decision-x" } });
    expect(parseNotesContext("project:lv24-brain")).toEqual({ context: { kind: "project", id: "lv24-brain" } });
    expect(parseNotesContext("memo:memo-1")).toEqual({ context: { kind: "global" }, memoId: "memo-1" });
  });

  it("ignores unknown or empty strings", () => {
    expect(parseNotesContext("")).toBeNull();
    expect(parseNotesContext("idea:")).toBeNull();
    expect(parseNotesContext("weird:1")).toBeNull();
  });
});
