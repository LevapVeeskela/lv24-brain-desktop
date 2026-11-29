import { isClosedIdeaStatus, type Idea } from "./types";

/**
 * Due bucket of an idea. Mirrors the engine's `domain.IdeaDueStateAt` and is
 * pinned by the shared `idea-due-state.v1.json` fixture.
 */
export type IdeaDueState = "none" | "overdue" | "today" | "week" | "later";

/** The last local day offset (inclusive) that is still `week` (rolling). */
export const WEEK_DAYS = 6;
const DAY_MS = 86_400_000;
const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

const formatters = new Map<string, Intl.DateTimeFormat>();

function machineZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function formatterFor(tz: string): Intl.DateTimeFormat {
  let formatter = formatters.get(tz);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "numeric",
      day: "numeric",
    });
    formatters.set(tz, formatter);
  }
  return formatter;
}

/** Civil date of an instant in `tz` as whole days since the epoch. */
function civilDayIn(instant: Date, tz: string): number {
  const parts = formatterFor(tz).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((item) => item.type === type)?.value);
  return Date.UTC(part("year"), part("month") - 1, part("day")) / DAY_MS;
}

/** A `YYYY-MM-DD` key as whole days since the epoch, or null when invalid. */
function civilDayOfKey(key: string): number | null {
  const match = DATE_KEY.exec(key.trim());
  if (!match) {
    return null;
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const value = new Date(Date.UTC(year, month - 1, day));
  if (
    value.getUTCFullYear() !== year ||
    value.getUTCMonth() !== month - 1 ||
    value.getUTCDate() !== day
  ) {
    return null;
  }
  return value.getTime() / DAY_MS;
}

/**
 * Classifies the due of an idea at `now` on the calendar of `tz` (the machine
 * zone by default). Closed and someday ideas and ideas without a due are
 * `none`. A timed due before now is `overdue` even on the same day; an all-day
 * date is compared with the local date of now. Otherwise the local-date
 * distance decides: 0 today, 1 to 6 week, more later.
 */
export function dueState(
  idea: Pick<Idea, "status" | "dueAt" | "dueDate">,
  now: Date,
  tz: string = machineZone(),
): IdeaDueState {
  if (isClosedIdeaStatus(idea.status) || idea.status === "someday") {
    return "none";
  }
  let dueDay: number | null = null;
  if (idea.dueAt) {
    const due = new Date(idea.dueAt);
    if (Number.isNaN(due.getTime())) {
      return "none";
    }
    if (due.getTime() < now.getTime()) {
      return "overdue";
    }
    dueDay = civilDayIn(due, tz);
  } else if (idea.dueDate) {
    dueDay = civilDayOfKey(idea.dueDate);
  }
  if (dueDay === null) {
    return "none";
  }
  const days = dueDay - civilDayIn(now, tz);
  if (days < 0) return "overdue";
  if (days === 0) return "today";
  return days <= WEEK_DAYS ? "week" : "later";
}
