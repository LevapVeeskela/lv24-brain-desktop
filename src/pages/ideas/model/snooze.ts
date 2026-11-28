import { IDEA_SNOOZE_UNTIL } from "@/entities/ideas/model/reminders";
import { isClosedIdeaStatus, type Idea } from "@/entities/ideas/model/types";
import type { MessageKey } from "@/shared/i18n";

/**
 * What a snooze request ended with. "ok" carries the snoozed idea so the drawer
 * can re-seed its due fields; a conflict means the idea was refetched.
 */
export type IdeaSnoozeResult =
  | { status: "ok"; idea: Idea }
  | { status: "conflict" }
  | { status: "error"; message?: string };

/** Options for a store write: `silent` keeps the page-wide error banner off. */
export interface IdeaActionOptions {
  /** The caller reports the failure itself (the review batch toast). */
  silent?: boolean;
  /**
   * CAS revision the user saw (the review row) for a snooze or a write. It
   * wins over the loaded list row, so a change made after the review was read
   * is a 409.
   */
  revision?: string;
  /**
   * `false` skips the list refresh after a write, a 409 included; a batch
   * refreshes once at the end.
   */
  refresh?: boolean;
}

export interface IdeaSnoozeChoice {
  /** The phrase sent as `until`, in the engine's `ParseIdeaUntil` grammar. */
  until: string;
  labelKey: MessageKey;
  testId: string;
  /** Stable suffix for other surfaces' test ids (`1h`, `tomorrow`, …). */
  slug: string;
}

// "next week" is the next Monday strictly after today.
const HOUR: IdeaSnoozeChoice = {
  until: IDEA_SNOOZE_UNTIL.hour,
  labelKey: "ideas.snooze.hour",
  testId: "idea-drawer-snooze-1h",
  slug: "1h",
};
const TOMORROW: IdeaSnoozeChoice = {
  until: IDEA_SNOOZE_UNTIL.tomorrow,
  labelKey: "ideas.snooze.tomorrow",
  testId: "idea-drawer-snooze-tomorrow",
  slug: "tomorrow",
};
const NEXT_WEEK: IdeaSnoozeChoice = {
  until: IDEA_SNOOZE_UNTIL.nextWeek,
  labelKey: "ideas.snooze.nextWeek",
  testId: "idea-drawer-snooze-next-week",
  slug: "next-week",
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
