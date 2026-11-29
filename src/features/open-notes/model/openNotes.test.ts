import { describe, expect, it, vi } from "vitest";
import {
  ideaNotesContext,
  isValidNotesContext,
  projectNotesContext,
  recordNotesContext,
} from "@/entities/memo";
import { openNotes } from "./openNotes";

describe("notes context builders", () => {
  it("builds the exact shapes the Rust command accepts", () => {
    expect(ideaNotesContext("idea-2026-11-28-x-01J")).toBe("idea:idea-2026-11-28-x-01J");
    expect(projectNotesContext("lv24-brain.desktop_1")).toBe("project:lv24-brain.desktop_1");
    expect(recordNotesContext("decision-2026-11-28-abc")).toBe("record:decision-2026-11-28-abc");
    expect(recordNotesContext("note-1")).toBe("record:note-1");
  });

  it("omits ids the command would reject", () => {
    expect(ideaNotesContext("")).toBeUndefined();
    expect(ideaNotesContext("note-1")).toBeUndefined();
    expect(ideaNotesContext("idea-")).toBeUndefined();
    expect(ideaNotesContext("idea-a:b")).toBeUndefined();
    expect(ideaNotesContext(`idea-${"a".repeat(130)}`)).toBeUndefined();
    expect(projectNotesContext("a..b")).toBeUndefined();
    expect(projectNotesContext("a/b")).toBeUndefined();
    expect(projectNotesContext("p".repeat(101))).toBeUndefined();
    expect(projectNotesContext("p".repeat(100))).toBe(`project:${"p".repeat(100)}`);
    expect(recordNotesContext("Note-1")).toBeUndefined();
    expect(recordNotesContext("note")).toBeUndefined();
    expect(recordNotesContext("note-")).toBeUndefined();
    expect(ideaNotesContext(null)).toBeUndefined();
  });

  it("validates a full context string", () => {
    expect(isValidNotesContext("idea:idea-1")).toBe(true);
    expect(isValidNotesContext("memo:memo-1")).toBe(true);
    expect(isValidNotesContext("record:note-1")).toBe(true);
    expect(isValidNotesContext("project:lv24")).toBe(true);
    expect(isValidNotesContext("idea:memo-1")).toBe(false);
    expect(isValidNotesContext("other:x")).toBe(false);
    expect(isValidNotesContext("project")).toBe(false);
    expect(isValidNotesContext(`project:${"p".repeat(190)}`)).toBe(false);
  });
});

describe("openNotes", () => {
  it("invokes the command with the exact context", async () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    await expect(openNotes("idea:idea-1", invoke)).resolves.toEqual({ ok: true });
    expect(invoke).toHaveBeenCalledWith("idea:idea-1");
  });

  it("opens without context when none is given", async () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    await expect(openNotes(undefined, invoke)).resolves.toEqual({ ok: true });
    expect(invoke).toHaveBeenCalledWith(undefined);
  });

  it("refuses an invalid context without calling the command", async () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    await expect(openNotes("idea:../x", invoke)).resolves.toEqual({
      ok: false,
      reason: "invalid-context",
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("reports a failed invoke instead of throwing", async () => {
    const invoke = vi.fn().mockRejectedValue(new Error("boom"));
    await expect(openNotes("idea:idea-1", invoke)).resolves.toEqual({
      ok: false,
      reason: "failed",
    });
  });
});
