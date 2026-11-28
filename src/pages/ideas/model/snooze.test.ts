import { describe, expect, it } from "vitest";
import { ideaFixture } from "@/test/fixtures";
import { canSnoozeIdea, snoozeChoices } from "./snooze";

describe("idea snooze choices", () => {
  it("offers 1 h, tomorrow and next week in the engine grammar", () => {
    const timed = ideaFixture({ dueAt: "2026-11-27T15:00:00Z" });
    expect(snoozeChoices(timed).map((choice) => choice.until)).toEqual([
      "in 1h",
      "tomorrow",
      "next week",
    ]);
  });

  it("drops the hour step for an all-day idea, which stays all-day", () => {
    const allDay = ideaFixture({ dueDate: "2026-11-27" });
    expect(snoozeChoices(allDay).map((choice) => choice.until)).toEqual([
      "tomorrow",
      "next week",
    ]);
  });

  it("is offered for open, doing and someday ideas only", () => {
    expect(canSnoozeIdea(ideaFixture({ status: "open" }))).toBe(true);
    expect(canSnoozeIdea(ideaFixture({ status: "doing" }))).toBe(true);
    expect(canSnoozeIdea(ideaFixture({ status: "someday" }))).toBe(true);
    expect(canSnoozeIdea(ideaFixture({ status: "done" }))).toBe(false);
    expect(canSnoozeIdea(ideaFixture({ status: "dropped" }))).toBe(false);
    expect(snoozeChoices(ideaFixture({ status: "done" }))).toEqual([]);
  });
});
