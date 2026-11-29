import type { Idea } from "@/entities/ideas/model/types";
import {
  isClosedIdeaStatus,
  isOpenIdeaStatus,
} from "@/entities/ideas/model/types";
import { dueState, type IdeaDueState } from "@/entities/ideas";
import { dayDifference, ideaDueDay, isTimedIdea } from "./format";

export type IdeaGroupKey = "overdue" | "today" | "week" | "later" | "done";

export interface IdeaGroup {
  key: IdeaGroupKey;
  ideas: Idea[];
}

export interface IdeaScopeOptions {
  scope: "all" | "project";
  projectId: string | null;
  query: string;
}

const priorityRank: Record<Idea["priority"], number> = {
  high: 0,
  normal: 1,
  low: 2,
};

/** Case-insensitive title/tag/project match; the body stays out of quick search. */
export function matchesIdeaQuery(idea: Idea, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return true;
  }
  return (
    idea.title.toLowerCase().includes(needle) ||
    idea.projectId.toLowerCase().includes(needle) ||
    idea.tags.some((tag) => tag.toLowerCase().includes(needle))
  );
}

export function filterIdeas(
  ideas: readonly Idea[],
  options: IdeaScopeOptions,
): Idea[] {
  return ideas.filter((idea) => {
    if (options.scope === "project" && idea.projectId !== options.projectId) {
      return false;
    }
    return matchesIdeaQuery(idea, options.query);
  });
}

/** Stable open-first order for the flat All tab and the groups. */
export function sortIdeas(ideas: readonly Idea[]): Idea[] {
  return ideas.slice().sort((left, right) => {
    const leftClosed = isClosedIdeaStatus(left.status);
    const rightClosed = isClosedIdeaStatus(right.status);
    if (leftClosed !== rightClosed) {
      return leftClosed ? 1 : -1;
    }
    if (leftClosed) {
      return (
        (right.completedAt ?? right.updatedAt).localeCompare(
          left.completedAt ?? left.updatedAt,
        ) || left.title.localeCompare(right.title)
      );
    }
    const leftDue = ideaDueDay(left);
    const rightDue = ideaDueDay(right);
    if (leftDue && !rightDue) {
      return -1;
    }
    if (!leftDue && rightDue) {
      return 1;
    }
    if (leftDue && rightDue) {
      const byDay = dayDifference(leftDue, rightDue);
      if (byDay !== 0) {
        return byDay;
      }
      const leftTime = isTimedIdea(left) ? left.dueAt ?? "" : "";
      const rightTime = isTimedIdea(right) ? right.dueAt ?? "" : "";
      if (leftTime !== rightTime) {
        return leftTime.localeCompare(rightTime);
      }
    }
    const byPriority = priorityRank[left.priority] - priorityRank[right.priority];
    if (byPriority !== 0) {
      return byPriority;
    }
    return left.title.localeCompare(right.title);
  });
}

const STATE_GROUP: Record<IdeaDueState, IdeaGroupKey> = {
  overdue: "overdue",
  today: "today",
  week: "week",
  later: "later",
  none: "later",
};

/**
 * Focus groups, in the spec order, classified by the engine `dueState`: a
 * timed due that passed earlier today is Overdue. `done`/`dropped` always land
 * in the done group; `someday` and undated ideas stay in Later.
 */
export function groupIdeas(ideas: readonly Idea[], now: Date): IdeaGroup[] {
  const buckets: Record<IdeaGroupKey, Idea[]> = {
    overdue: [],
    today: [],
    week: [],
    later: [],
    done: [],
  };
  for (const idea of ideas) {
    if (isClosedIdeaStatus(idea.status)) {
      buckets.done.push(idea);
      continue;
    }
    buckets[STATE_GROUP[dueState(idea, now)]].push(idea);
  }

  return (Object.keys(buckets) as IdeaGroupKey[])
    .map((key) => ({ key, ideas: sortIdeas(buckets[key]) }))
    .filter((group) => group.ideas.length > 0);
}

/** Global, scope-independent count for the rail badge and the header. */
export function openIdeaCount(ideas: readonly Idea[]): number {
  return ideas.filter((idea) => isOpenIdeaStatus(idea.status)).length;
}

/** Open ideas whose `dueState` is today; a passed timed due is overdue. */
export function dueTodayCount(ideas: readonly Idea[], now: Date): number {
  return ideas.filter(
    (idea) => isOpenIdeaStatus(idea.status) && dueState(idea, now) === "today",
  ).length;
}

/**
 * Focus drawer opener for `?focus=`. Only one drawer exists at a time: while
 * any drawer is open a second focus request (notification, dashboard card)
 * waits, because switching could discard unsaved edits. An id outside the
 * loaded list (beyond the 1000 cap) is still a target: the store fetches it
 * by id, and a failed read is reported instead of dropped silently. A
 * consumed param is dismissed until the router clears it, so closing cannot
 * reopen it.
 */
export function focusDrawerTarget(input: {
  focusId: string | null;
  loaded: boolean;
  drawerId: string | null;
  dismissedFocusId?: string | null;
}): string | null {
  if (
    !input.focusId ||
    !input.loaded ||
    input.drawerId !== null ||
    input.dismissedFocusId === input.focusId
  ) {
    return null;
  }
  return input.focusId;
}

/**
 * Closing a drawer normally consumes `?focus`/`?confirm`. A reminder's Done
 * for another idea that arrived while this drawer was open is kept, so that
 * idea's drawer and its confirm come next instead of being lost.
 */
export function keepFocusOnClose(input: {
  confirm: string | null;
  focusId: string | null;
  closingId: string | null;
}): boolean {
  return (
    input.confirm === "done" &&
    input.focusId !== null &&
    input.focusId !== input.closingId
  );
}

/**
 * The idea a reminder's "Done" asks about (`?focus=<id>&confirm=done`). The
 * prompt shows as soon as the idea is known (loaded, or fetched by id beyond
 * the cap), also over another idea's open drawer, and only while the idea is
 * still live; the page completes it only when the user confirms.
 */
export function doneConfirmTarget(input: {
  confirm: string | null;
  focusId: string | null;
  ideas: readonly Idea[];
}): Idea | null {
  if (input.confirm !== "done" || !input.focusId) {
    return null;
  }
  const idea = input.ideas.find((candidate) => candidate.id === input.focusId);
  return idea && !isClosedIdeaStatus(idea.status) ? idea : null;
}

/** Tray "New idea" opens `#/ideas?new=1`; the page focuses quick add once. */
export function isNewIdeaRequest(param: string | null): boolean {
  return param === "1" || param === "true";
}

/** Dashboard preview: overdue first, then today, at most three rows. */
export function todayPreview(
  ideas: readonly Idea[],
  now: Date,
  limit = 3,
): Idea[] {
  const inState = (state: IdeaDueState): Idea[] =>
    sortIdeas(
      ideas.filter(
        (idea) => isOpenIdeaStatus(idea.status) && dueState(idea, now) === state,
      ),
    );
  return [...inState("overdue"), ...inState("today")].slice(0, limit);
}
