import { describe, expect, it } from "vitest";
import { ideaFixture } from "@/test/fixtures";
import { draftPatch, toIdeaDraft } from "./draft";
import {
  applySnoozedDue,
  drawerCloseAction,
  drawerStatus,
  reseedDraft,
  revertDraftField,
} from "./drawer";

const idle = {
  saving: false,
  snoozeBusy: false,
  fieldSaveFailed: false,
  snoozeFailed: false,
  snoozeConflict: false,
  error: null,
  savedOnce: false,
};

describe("drawer close guard", () => {
  it("asks before discarding only when this drawer's own field save failed", () => {
    expect(drawerCloseAction({ dirty: true, fieldSaveFailed: true })).toBe(
      "confirm-discard",
    );
  });

  it("commits a pending edit when only a snooze or trash failed", () => {
    // A page-wide action error is not a reason to drop a valid edit.
    expect(drawerCloseAction({ dirty: true, fieldSaveFailed: false })).toBe(
      "commit-and-close",
    );
  });

  it("just closes a clean drawer, even after a failed save", () => {
    expect(drawerCloseAction({ dirty: false, fieldSaveFailed: true })).toBe(
      "close",
    );
  });
});

describe("drawer status line", () => {
  it("says the field save failed only for the drawer's own save", () => {
    const status = drawerStatus({
      ...idle,
      fieldSaveFailed: true,
      error: "write failed",
    });
    expect(status).toEqual({
      key: "ideas.saveFailed",
      params: { error: "write failed" },
      problem: true,
    });
  });

  it("gives a failed snooze its own text", () => {
    const status = drawerStatus({
      ...idle,
      snoozeFailed: true,
      error: "bad until",
    });
    expect(status.key).toBe("ideas.snoozeFailed");
    expect(status.params).toEqual({ error: "bad until" });
  });

  it("uses a generic reason when the failure came without one", () => {
    expect(drawerStatus({ ...idle, snoozeFailed: true, error: null })).toEqual({
      key: "ideas.snoozeFailedGeneric",
      problem: true,
    });
    expect(drawerStatus({ ...idle, snoozeFailed: true, error: "  " }).key).toBe(
      "ideas.snoozeFailedGeneric",
    );
    expect(drawerStatus({ ...idle, fieldSaveFailed: true, error: "" }).key).toBe(
      "ideas.saveFailedGeneric",
    );
  });

  it("shows another action's error verbatim, not as a save failure", () => {
    const status = drawerStatus({ ...idle, error: "trash failed" });
    expect(status.key).toBe("ideas.actionFailed");
    expect(status.params).toEqual({ error: "trash failed" });
  });

  it("reports progress, conflicts and success quietly", () => {
    expect(drawerStatus({ ...idle, saving: true }).key).toBe("ideas.saving");
    expect(drawerStatus({ ...idle, snoozeBusy: true }).key).toBe(
      "ideas.snooze.busy",
    );
    expect(drawerStatus({ ...idle, snoozeConflict: true }).key).toBe(
      "ideas.snooze.conflict",
    );
    expect(drawerStatus({ ...idle, savedOnce: true })).toEqual({
      key: "ideas.saved",
      problem: false,
    });
    expect(drawerStatus(idle).key).toBe("ideas.autosave");
  });
});

describe("snooze re-seeds the due draft", () => {
  it("takes the snoozed due so a later commit cannot revert it", () => {
    const before = ideaFixture({
      title: "Kept",
      dueAt: new Date(2026, 10, 27, 18, 0).toISOString(),
    });
    // A failed field save left a stale due and an edited title in the draft.
    const stale = {
      ...toIdeaDraft(before),
      title: "Edited title",
      dueDate: "2026-11-20",
      dueTime: "07:00",
    };
    const snoozed = {
      ...before,
      dueAt: new Date(2026, 10, 28, 18, 0).toISOString(),
    };

    const next = applySnoozedDue(stale, snoozed);

    expect(next.dueDate).toBe("2026-11-28");
    expect(next.dueTime).toBe("18:00");
    expect(next.title).toBe("Edited title");
    const patch = draftPatch(next, snoozed);
    expect(patch).toEqual({ title: "Edited title" });
  });

  it("keeps an all-day snooze all-day", () => {
    const before = ideaFixture({ dueDate: "2026-11-27" });
    const snoozed = { ...before, dueDate: "2026-11-30" };
    const next = applySnoozedDue(
      { ...toIdeaDraft(before), dueTime: "09:00" },
      snoozed,
    );
    expect(next.dueDate).toBe("2026-11-30");
    expect(next.dueTime).toBe("");
    expect(draftPatch(next, snoozed)).toBeNull();
  });
});

describe("drawer reseed", () => {
  it("re-seeds an untouched draft from the new idea", () => {
    const previous = ideaFixture({ body: "" });
    const next = ideaFixture({ body: "Full body" });
    expect(reseedDraft(toIdeaDraft(previous), previous, next)).toEqual(toIdeaDraft(next));
  });

  it("keeps an edited draft as typed, including a cleared reminder", () => {
    const previous = ideaFixture({ remindBeforeMinutes: 30 });
    const edited = { ...toIdeaDraft(previous), reminder: "" };
    const next = ideaFixture({ remindBeforeMinutes: 30, updatedAt: "2026-11-28T10:00:00Z" });
    expect(reseedDraft(edited, previous, next)).toBe(edited);
  });
});

describe("Esc in a drawer text field", () => {
  it("reverts only that field to its committed value", () => {
    const idea = ideaFixture({ title: "Stored", body: "Stored body" });
    const baseline = toIdeaDraft(idea);
    const typed = { ...baseline, title: "Typed", body: "Typed body" };
    const reverted = revertDraftField(typed, baseline, "title");
    expect(reverted?.title).toBe("Stored");
    expect(reverted?.body).toBe("Typed body");
    expect(draftPatch(reverted ?? typed, idea)).toEqual({ body: "Typed body" });
  });

  it("returns null for a clean field so Esc still closes the drawer", () => {
    const baseline = toIdeaDraft(ideaFixture({ title: "Stored" }));
    expect(revertDraftField(baseline, baseline, "title")).toBeNull();
  });

  it("reverts to a pending save, not the older stored value", () => {
    const idea = ideaFixture({ tags: ["old"] });
    const pending = { ...toIdeaDraft(idea), tags: "saved, now" };
    const typed = { ...pending, tags: "saved, now, more" };
    expect(revertDraftField(typed, pending, "tags")?.tags).toBe("saved, now");
  });
});
