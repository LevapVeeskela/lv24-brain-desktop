import { dueState } from "@/entities/ideas";
import {
  isOpenIdeaStatus,
  type Idea,
  type IdeaUpdateInput,
} from "@/entities/ideas/model/types";
import {
  dayDifference,
  ideaDueDay,
  localDateKey,
  localDateTimeToIso,
  parseLocalDateKey,
} from "./format";

/** A month grid always renders six Monday-first weeks for a stable layout. */
export const CALENDAR_WEEKS = 6;
export const CALENDAR_DAYS = CALENDAR_WEEKS * 7;
export const CALENDAR_CHIP_LIMIT = 3;

export interface CalendarMonth {
  year: number;
  /** Zero-based, like `Date#getMonth`. */
  month: number;
}

export interface CalendarEntry {
  idea: Idea;
  /** `due_at` (true) versus `due_date` (false). */
  timed: boolean;
  /** `HH:MM` in the machine's local time for timed ideas; null for all-day. */
  timeLabel: string | null;
  /** Minutes since local midnight; all-day entries sort after timed ones. */
  startMinutes: number;
  /** The shared `dueState` rule, so the chip and the list agree. */
  overdue: boolean;
  high: boolean;
}

export interface CalendarDay {
  date: Date;
  /** `YYYY-MM-DD`, the same key shape as `due_date`. */
  key: string;
  inMonth: boolean;
  isToday: boolean;
  entries: CalendarEntry[];
}

export type CalendarAgendaKey = "overdue" | "today" | "upcoming";

export interface CalendarAgendaGroup {
  key: CalendarAgendaKey;
  ideas: Idea[];
}

export type CalendarNavigationKey =
  | "ArrowLeft"
  | "ArrowRight"
  | "ArrowUp"
  | "ArrowDown"
  | "Home"
  | "End";

const navigationKeys: readonly CalendarNavigationKey[] = [
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
];

export function isCalendarNavigationKey(
  key: string,
): key is CalendarNavigationKey {
  return (navigationKeys as readonly string[]).includes(key);
}

/**
 * Local midnight of a calendar day. The `Date` constructor normalizes month
 * and day overflow, so this is also the basis for day arithmetic.
 */
export function localDay(year: number, month: number, day: number): Date {
  return new Date(year, month, day);
}

/**
 * Adds whole local days. Never adds 86_400_000 ms: a DST transition day is 23
 * or 25 hours long, while the local calendar date must still advance by one.
 */
export function addLocalDays(value: Date, days: number): Date {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate() + days);
}

/** Monday = 0 … Sunday = 6. */
export function mondayIndex(value: Date): number {
  return (value.getDay() + 6) % 7;
}

/** The 42 local days of a six-week Monday-first month grid. */
export function monthGridDays(year: number, month: number): Date[] {
  const first = new Date(year, month, 1);
  const start = addLocalDays(first, -mondayIndex(first));
  return Array.from({ length: CALENDAR_DAYS }, (_, index) =>
    addLocalDays(start, index),
  );
}

export function calendarMonth(value: Date): CalendarMonth {
  return { year: value.getFullYear(), month: value.getMonth() };
}

export function shiftCalendarMonth(
  current: CalendarMonth,
  delta: number,
): CalendarMonth {
  return calendarMonth(new Date(current.year, current.month + delta, 1));
}

function timeOfDay(value: Date): string {
  return `${String(value.getHours()).padStart(2, "0")}:${String(
    value.getMinutes(),
  ).padStart(2, "0")}`;
}

function calendarEntry(idea: Idea, now: Date | null): CalendarEntry | null {
  // `someday` is the icebox: a date on it does not schedule it. Focus shows it
  // in Later; the calendar and the ICS export deliberately stay clear of it.
  if (!isOpenIdeaStatus(idea.status)) {
    return null;
  }
  if (!ideaDueDay(idea)) {
    return null;
  }
  const markers = {
    overdue: now !== null && dueState(idea, now) === "overdue",
    high: idea.priority === "high",
  };
  if (idea.dueAt) {
    const due = new Date(idea.dueAt);
    if (Number.isNaN(due.getTime())) {
      return null;
    }
    return {
      idea,
      timed: true,
      timeLabel: timeOfDay(due),
      startMinutes: due.getHours() * 60 + due.getMinutes(),
      ...markers,
    };
  }
  return {
    idea,
    timed: false,
    timeLabel: null,
    startMinutes: 24 * 60,
    ...markers,
  };
}

function compareEntries(left: CalendarEntry, right: CalendarEntry): number {
  if (left.timed !== right.timed) {
    return left.timed ? -1 : 1;
  }
  if (left.startMinutes !== right.startMinutes) {
    return left.startMinutes - right.startMinutes;
  }
  return left.idea.title.localeCompare(right.idea.title);
}

/**
 * Moves the just-dragged idea to the front so a crowded day still shows the
 * result without expanding it. Returns a copy; `+N` counts stay truthful.
 */
export function prioritizeCalendarEntries(
  entries: readonly CalendarEntry[],
  ideaId: string,
): CalendarEntry[] {
  const index = entries.findIndex((entry) => entry.idea.id === ideaId);
  if (index <= 0) {
    return entries.slice();
  }
  const next = entries.slice();
  const [entry] = next.splice(index, 1);
  next.unshift(entry);
  return next;
}

/**
 * Buckets due ideas by local date key for the supplied grid days. `now` sets
 * the overdue marker; without it no entry is marked.
 */
export function placeIdeasOnDays(
  ideas: readonly Idea[],
  days: readonly Date[],
  now: Date | null = null,
): Map<string, CalendarEntry[]> {
  const known = new Set(days.map((day) => localDateKey(day)));
  const byKey = new Map<string, CalendarEntry[]>();
  for (const idea of ideas) {
    const entry = calendarEntry(idea, now);
    const dueDay = entry ? ideaDueDay(idea) : null;
    if (!entry || !dueDay) {
      continue;
    }
    const key = localDateKey(dueDay);
    if (!known.has(key)) {
      continue;
    }
    const list = byKey.get(key);
    if (list) {
      list.push(entry);
    } else {
      byKey.set(key, [entry]);
    }
  }
  for (const list of byKey.values()) {
    list.sort(compareEntries);
  }
  return byKey;
}

/** The 42 cells of the month grid, each with its due ideas. */
export function buildMonthGrid(
  year: number,
  month: number,
  ideas: readonly Idea[],
  now: Date,
): CalendarDay[] {
  const days = monthGridDays(year, month);
  const byKey = placeIdeasOnDays(ideas, days, now);
  const first = new Date(year, month, 1);
  const targetYear = first.getFullYear();
  const targetMonth = first.getMonth();
  const todayKey = localDateKey(now);
  return days.map((date) => {
    const key = localDateKey(date);
    return {
      date,
      key,
      inMonth: date.getFullYear() === targetYear && date.getMonth() === targetMonth,
      isToday: key === todayKey,
      entries: byKey.get(key) ?? [],
    };
  });
}

export function groupCalendarWeeks(
  days: readonly CalendarDay[],
): CalendarDay[][] {
  const weeks: CalendarDay[][] = [];
  for (let index = 0; index < days.length; index += 7) {
    weeks.push(days.slice(index, index + 7));
  }
  return weeks;
}

/** Day, then all-day before timed, then time, then title. */
function compareAgenda(left: CalendarEntry, right: CalendarEntry): number {
  const leftDay = left.idea.dueAt
    ? localDateKey(new Date(left.idea.dueAt))
    : (left.idea.dueDate ?? "");
  const rightDay = right.idea.dueAt
    ? localDateKey(new Date(right.idea.dueAt))
    : (right.idea.dueDate ?? "");
  if (leftDay !== rightDay) {
    return leftDay < rightDay ? -1 : 1;
  }
  if (left.timed !== right.timed) {
    return left.timed ? 1 : -1;
  }
  if (left.startMinutes !== right.startMinutes) {
    return left.startMinutes - right.startMinutes;
  }
  return left.idea.title.localeCompare(right.idea.title);
}

/**
 * Dated open ideas of the visible six-week grid (leading and trailing days
 * included), grouped by the shared `dueState` rule: a timed due earlier today
 * is overdue, like in the list. All-day ideas lead each day, so "today" shows
 * them before the timed ones. Matching the grid range keeps the agenda and the
 * chips on screen in agreement.
 */
export function calendarAgenda(
  ideas: readonly Idea[],
  now: Date,
  year: number,
  month: number,
): CalendarAgendaGroup[] {
  const grid = monthGridDays(year, month);
  const byKey = placeIdeasOnDays(ideas, grid, now);
  const buckets: Record<CalendarAgendaKey, CalendarEntry[]> = {
    overdue: [],
    today: [],
    upcoming: [],
  };
  for (const entries of byKey.values()) {
    for (const entry of entries) {
      const state = dueState(entry.idea, now);
      if (state === "overdue") {
        buckets.overdue.push(entry);
      } else if (state === "today") {
        buckets.today.push(entry);
      } else if (state !== "none") {
        buckets.upcoming.push(entry);
      }
    }
  }
  return (["overdue", "today", "upcoming"] as const)
    .map((key) => ({
      key,
      ideas: buckets[key].sort(compareAgenda).map((entry) => entry.idea),
    }))
    .filter((group) => group.ideas.length > 0);
}

/**
 * Keyboard reschedule: Alt+Left/Right moves a chip by a day, Alt+Up/Down by a
 * week. Returns the target date key, or null for other keys or a bad key.
 */
export function rescheduleKeyTarget(
  dateKey: string,
  key: string,
): string | null {
  const steps: Record<string, number> = {
    ArrowLeft: -1,
    ArrowRight: 1,
    ArrowUp: -7,
    ArrowDown: 7,
  };
  const step = steps[key];
  const day = parseLocalDateKey(dateKey);
  if (step === undefined || !day) {
    return null;
  }
  return localDateKey(addLocalDays(day, step));
}

/**
 * Patch that moves an idea to `dateKey` and keeps its local time of day.
 * All-day ideas stay all-day; timed ideas keep hours and minutes and get the
 * offset that is correct for the target date (including DST changes).
 * Undated ideas and no-op moves return null.
 */
export function reschedulePatch(
  idea: Pick<Idea, "dueAt" | "dueDate">,
  dateKey: string,
): IdeaUpdateInput | null {
  const target = parseLocalDateKey(dateKey);
  if (!target) {
    return null;
  }
  if (idea.dueAt) {
    const due = new Date(idea.dueAt);
    if (Number.isNaN(due.getTime())) {
      return null;
    }
    if (localDateKey(due) === dateKey) {
      return null;
    }
    const dueAt = localDateTimeToIso(dateKey, timeOfDay(due));
    return dueAt ? { dueAt } : null;
  }
  if (idea.dueDate) {
    return idea.dueDate === dateKey ? null : { dueDate: dateKey };
  }
  return null;
}

export interface CalendarMove {
  ideaId: string;
  dayKey: string;
}

/** How a drag or Alt+arrow move ended. */
export type CalendarMoveOutcome = "skipped" | "moved" | "failed";

/**
 * Saves a reschedule patch. `skipped` (no patch: an undated idea or a no-op
 * move) sends nothing. A save that resolves `false` failed; a save without a
 * result (`void`) counts as landed.
 */
export async function runCalendarMove(
  patch: IdeaUpdateInput | null,
  save: (patch: IdeaUpdateInput) => void | Promise<boolean>,
): Promise<CalendarMoveOutcome> {
  if (!patch) {
    return "skipped";
  }
  try {
    return (await save(patch)) === false ? "failed" : "moved";
  } catch {
    return "failed";
  }
}

/** Clears the pending chip focus only when it still belongs to `move`. */
export function clearPendingMove(
  pending: CalendarMove | null,
  move: CalendarMove,
): CalendarMove | null {
  return pending && pending.ideaId === move.ideaId && pending.dayKey === move.dayKey
    ? null
    : pending;
}

/**
 * True once the moved idea is on its target day. A keyboard move waits for
 * the save to land, because the chip remounts in the new cell only then; the
 * caller focuses it at that point.
 */
export function movedChipLanded(
  days: readonly CalendarDay[],
  move: CalendarMove,
): boolean {
  const day = days.find((item) => item.key === move.dayKey);
  return Boolean(day?.entries.some((entry) => entry.idea.id === move.ideaId));
}

/** macOS calls the Alt key Option; the hint names the key the user sees. */
export function rescheduleModifierKey(
  platform: string | undefined,
): "Alt" | "Option" {
  return platform && /^mac/i.test(platform) ? "Option" : "Alt";
}

export interface CalendarDragState {
  ideaId: string | null;
  fromKey: string | null;
  overKey: string | null;
}

export type CalendarDragAction =
  | { type: "start"; ideaId: string; fromKey: string }
  | { type: "over"; dateKey: string | null }
  | { type: "end" }
  | { type: "cancel" };

export const IDLE_CALENDAR_DRAG: CalendarDragState = Object.freeze({
  ideaId: null,
  fromKey: null,
  overKey: null,
});

/** Pure drag state for the chip-to-day interaction. */
export function calendarDragReducer(
  state: CalendarDragState,
  action: CalendarDragAction,
): CalendarDragState {
  switch (action.type) {
    case "start":
      return {
        ideaId: action.ideaId,
        fromKey: action.fromKey,
        overKey: action.fromKey,
      };
    case "over":
      return state.ideaId ? { ...state, overKey: action.dateKey } : state;
    case "end":
    case "cancel":
      return IDLE_CALENDAR_DRAG;
  }
}

/**
 * Roving focus for the grid: arrows move by one day/week, Home/End jump to
 * Monday/Sunday of the current row. Returns null at a grid edge so the caller
 * leaves focus alone.
 */
export function calendarFocusKey(
  currentKey: string,
  key: CalendarNavigationKey,
  firstKey: string,
  lastKey: string,
): string | null {
  const current = parseLocalDateKey(currentKey);
  const first = parseLocalDateKey(firstKey);
  const last = parseLocalDateKey(lastKey);
  if (!current || !first || !last) {
    return null;
  }
  const index = dayDifference(current, first);
  const total = dayDifference(last, first) + 1;
  if (index < 0 || index >= total) {
    return null;
  }
  let next = index;
  switch (key) {
    case "ArrowLeft":
      next = index - 1;
      break;
    case "ArrowRight":
      next = index + 1;
      break;
    case "ArrowUp":
      next = index - 7;
      break;
    case "ArrowDown":
      next = index + 7;
      break;
    case "Home":
      next = index - (index % 7);
      break;
    case "End":
      next = index - (index % 7) + 6;
      break;
  }
  if (next < 0 || next >= total) {
    return null;
  }
  return localDateKey(addLocalDays(first, next));
}

export type CalendarDateFormat = "long" | "short";

/** Localized day label for cell accessibility and the quick-add chip. */
export function formatCalendarDate(
  key: string,
  locale: string,
  style: CalendarDateFormat = "long",
): string {
  const date = parseLocalDateKey(key);
  if (!date) {
    return key;
  }
  return date.toLocaleDateString(
    locale,
    style === "long"
      ? { weekday: "long", month: "long", day: "numeric" }
      : { month: "short", day: "numeric" },
  );
}

/** Monday-first weekday headers; `Intl` localizes both widths. */
export function weekdayLabels(
  locale: string,
  style: "long" | "short",
): string[] {
  // 2024-01-01 was a Monday; noon keeps the sample away from DST edges.
  const monday = new Date(2024, 0, 1, 12);
  return Array.from({ length: 7 }, (_, index) =>
    addLocalDays(monday, index).toLocaleDateString(locale, {
      weekday: style,
    }),
  );
}
