import { describe, expect, it } from "vitest";
import cases from "./__fixtures__/idea-due-state.v1.json";
import { ideaFixture } from "@/test/fixtures";
import type { IdeaStatus } from "./types";
import { dueState, type IdeaDueState } from "./dueState";

interface DueStateCase {
  name: string;
  now: string;
  tz: string;
  status: IdeaStatus;
  due_at?: string;
  due_date?: string;
  want: IdeaDueState;
}

describe("dueState (engine fixture idea-due-state.v1)", () => {
  const fixture = cases as DueStateCase[];

  it("replays every engine case", () => {
    expect(fixture.length).toBeGreaterThan(0);
  });

  it.each(fixture.map((item) => [item.name, item] as const))("%s", (_name, item) => {
    // Arrange
    const idea = ideaFixture({
      status: item.status,
      ...(item.due_at ? { dueAt: item.due_at } : {}),
      ...(item.due_date ? { dueDate: item.due_date } : {}),
    });

    // Act
    const state = dueState(idea, new Date(item.now), item.tz);

    // Assert
    expect(state).toBe(item.want);
  });

  it("falls back to the machine zone when no zone is given", () => {
    const idea = ideaFixture({ status: "someday", dueDate: "2020-01-01" });
    expect(dueState(idea, new Date())).toBe("none");
  });
});
