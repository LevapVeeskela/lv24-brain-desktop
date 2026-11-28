import { isClosedIdeaStatus, type Idea } from "@/entities/ideas/model/types";
import type { MessageKey } from "@/shared/i18n";

/**
 * What a snooze request ended with. "ok" carries the snoozed idea so the drawer
 * can re-seed its due fields; a conflict means the idea was refetched.
 */
export type IdeaSnoozeResult =
  | { status: "ok"; idea: Idea }
  | { status: "conflict" }
  | { status: "error" };

export interface IdeaSnoozeChoice {
  /** The phrase sent as `until`, in the engine's `ParseIdeaUntil` grammar. */
  until: string;
  labelKey: MessageKey;
  testId: string;
}

// "in 1h", not "1h": the engine grammar needs the `in` preposition for an
// hour offset. "next week" is the next Monday strictly after today.
const HOUR: IdeaSnoozeChoice = {
  until: "in 1h",
  labelKey: "ideas.snooze.hour",
  testId: "idea-drawer-snooze-1h",
};
const TOMORROW: IdeaSnoozeChoice = {
  until: "tomorrow",
  labelKey: "ideas.snooze.tomorrow",
  testId: "idea-drawer-snooze-tomorrow",
};
const NEXT_WEEK: IdeaSnoozeChoice = {
  until: "next week",
  labelKey: "ideas.snooze.nextWeek",
  testId: "idea-drawer-snooze-next-week",
};

/** Snooze moves only live ideas; done and dropped ones are refused upstream. */
export function canSnoozeIdea(idea: Pick<Idea, "status">): boolean {
  return !isClosedIdeaStatus(idea.status);
}

/**
 * Preset choices for one idea. The engine keeps an all-day due all-day, so an
 * hour step would land on the same date; it is offered for timed and undated
 * ideas only.
 */
export function snoozeChoices(
  idea: Pick<Idea, "status" | "dueAt" | "dueDate">,
): IdeaSnoozeChoice[] {
  if (!canSnoozeIdea(idea)) {
    return [];
  }
  const allDay = Boolean(idea.dueDate) && !idea.dueAt;
  return allDay ? [TOMORROW, NEXT_WEEK] : [HOUR, TOMORROW, NEXT_WEEK];
}
