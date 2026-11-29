import { describe, expect, it, vi } from "vitest";
import { bindReminderIdeaRefresh } from "./reminderIdeaRefresh";

describe("bindReminderIdeaRefresh", () => {
  it("refreshes the ideas list after a reminder action changed an idea", () => {
    const listeners = new Set<() => void>();
    const reminders = {
      onIdeasChanged: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const ideas = { refresh: vi.fn(async () => undefined) };
    const release = bindReminderIdeaRefresh(ideas, reminders);

    for (const listener of listeners) listener();
    expect(ideas.refresh).toHaveBeenCalledTimes(1);

    release();
    expect(listeners.size).toBe(0);
  });
});
