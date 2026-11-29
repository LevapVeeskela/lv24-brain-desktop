import {
  useEffect,
  useId,
  useReducer,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import type { Idea, IdeaUpdateInput } from "@/entities/ideas/model/types";
import {
  ExportIcsButton,
  type IdeaExportSource,
} from "@/features/ideas-export";
import { useI18n, type MessageKey } from "@/shared/i18n";
import { Button } from "@/shared/ui/Button";
import {
  buildMonthGrid,
  calendarAgenda,
  calendarDragReducer,
  calendarFocusKey,
  clearPendingMove,
  calendarMonth,
  CALENDAR_CHIP_LIMIT,
  formatCalendarDate,
  groupCalendarWeeks,
  IDLE_CALENDAR_DRAG,
  isCalendarNavigationKey,
  movedChipLanded,
  prioritizeCalendarEntries,
  reschedulePatch,
  rescheduleKeyTarget,
  rescheduleModifierKey,
  runCalendarMove,
  shiftCalendarMonth,
  weekdayLabels,
  type CalendarAgendaKey,
  type CalendarDay,
  type CalendarEntry,
  type CalendarMove,
} from "../model/calendar";
import {
  formatIdeaDue,
  localDateKey,
  parseLocalDateKey,
} from "../model/format";

/** ARIA names the modifier Alt on every platform (Option on macOS). */
const RESCHEDULE_SHORTCUTS =
  "Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown";

function platformName(): string | undefined {
  return typeof navigator === "undefined" ? undefined : navigator.platform;
}

const agendaKeys: Record<CalendarAgendaKey, MessageKey> = {
  overdue: "ideas.calendar.agenda.overdue",
  today: "ideas.calendar.agenda.today",
  upcoming: "ideas.calendar.agenda.upcoming",
};

export interface IdeasCalendarProps {
  /** Already filtered by the page scope and search. */
  ideas: readonly Idea[];
  now: Date;
  exportSource: IdeaExportSource;
  onCreateForDay: (dateKey: string) => void;
  onOpenIdea: (ideaId: string) => void;
  /** Resolves `false` when the save failed (the chip stays and a failure is announced). */
  onReschedule: (ideaId: string, patch: IdeaUpdateInput) => void | Promise<boolean>;
}

/**
 * Zero-dependency month view: Monday-first six-week grid, chips on due days,
 * drag or Alt+arrow reschedule, a dated agenda (all-day first) and an
 * injectable `.ics` export.
 */
export function IdeasCalendar({
  ideas,
  now,
  exportSource,
  onCreateForDay,
  onOpenIdea,
  onReschedule,
}: IdeasCalendarProps) {
  const { t, locale } = useI18n();
  const [month, setMonth] = useState(() => calendarMonth(now));
  const [focusKey, setFocusKey] = useState(() => localDateKey(now));
  const [drag, dispatch] = useReducer(calendarDragReducer, IDLE_CALENDAR_DRAG);
  const [expandedDays, setExpandedDays] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [recentMove, setRecentMove] = useState<CalendarMove | null>(null);
  /** A keyboard move whose chip should take focus once it lands. */
  const [pendingFocus, setPendingFocus] = useState<CalendarMove | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const gridRef = useRef<HTMLDivElement>(null);
  const agendaTitleId = useId();

  const days = buildMonthGrid(month.year, month.month, ideas, now);
  const weeks = groupCalendarWeeks(days);
  const agenda = calendarAgenda(ideas, now, month.year, month.month);
  const monthLabel = new Date(month.year, month.month, 1).toLocaleDateString(
    locale,
    { month: "long", year: "numeric" },
  );
  const gridFirstKey = days[0]?.key ?? "";
  const gridLastKey = days[days.length - 1]?.key ?? "";
  const weekdays = weekdayLabels(locale, "short");
  const weekdaysLong = weekdayLabels(locale, "long");

  const focusCell = (key: string): void => {
    if (typeof requestAnimationFrame !== "function") {
      return;
    }
    requestAnimationFrame(() => {
      gridRef.current
        ?.querySelector<HTMLElement>(`[data-date-key="${key}"]`)
        ?.focus();
    });
  };

  // The chip remounts in its new cell only after the save lands; focus it then
  // so a second Alt+arrow keeps working. Until it lands focus stays put.
  useEffect(() => {
    if (!pendingFocus || !movedChipLanded(days, pendingFocus)) {
      return;
    }
    const move = pendingFocus;
    setPendingFocus(null);
    if (typeof requestAnimationFrame !== "function") {
      return;
    }
    requestAnimationFrame(() => {
      const cell = gridRef.current?.querySelector<HTMLElement>(
        `[data-date-key="${move.dayKey}"]`,
      );
      const chip = cell?.querySelector<HTMLElement>(
        `[data-idea-id="${move.ideaId}"]`,
      );
      (chip ?? cell)?.focus();
    });
  }, [days, pendingFocus]);

  const goToMonth = (delta: number): void => {
    const next = shiftCalendarMonth(month, delta);
    setMonth(next);
    setFocusKey(localDateKey(new Date(next.year, next.month, 1)));
  };

  const goToToday = (): void => {
    setMonth(calendarMonth(now));
    const key = localDateKey(now);
    setFocusKey(key);
    focusCell(key);
  };

  const setDayExpanded = (key: string, expanded: boolean): void => {
    setExpandedDays((current) => {
      const next = new Set(current);
      if (expanded) {
        next.add(key);
      } else {
        next.delete(key);
      }
      return next;
    });
  };

  const handleDayKeyDown = (
    event: KeyboardEvent<HTMLDivElement>,
    day: CalendarDay,
  ): void => {
    if (event.target !== event.currentTarget) {
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onCreateForDay(day.key);
      return;
    }
    if (!isCalendarNavigationKey(event.key)) {
      return;
    }
    event.preventDefault();
    const next = calendarFocusKey(
      day.key,
      event.key,
      gridFirstKey,
      gridLastKey,
    );
    if (!next) {
      return;
    }
    setFocusKey(next);
    focusCell(next);
  };

  /**
   * Saves the move. "Moved to …" is announced only once the save landed; a
   * failure is announced instead, and a keyboard move's pending chip focus is
   * dropped when nothing will land (no patch, or the save failed).
   */
  const moveIdea = (idea: Idea, dayKey: string, focusChip = false): void => {
    const move: CalendarMove = { ideaId: idea.id, dayKey };
    const patch = reschedulePatch(idea, dayKey);
    if (patch) {
      setRecentMove(move);
      if (focusChip) {
        setPendingFocus(move);
      }
    }
    void runCalendarMove(patch, (next) => onReschedule(idea.id, next)).then(
      (outcome) => {
        if (outcome === "moved") {
          setAnnouncement(
            t("ideas.calendar.moved", {
              date: formatCalendarDate(dayKey, locale),
            }),
          );
          return;
        }
        setPendingFocus((pending) => clearPendingMove(pending, move));
        if (outcome === "failed") {
          setAnnouncement(t("ideas.calendar.moveFailed"));
        }
      },
    );
  };

  /** Alt+arrows on a focused chip: the keyboard twin of drag-to-reschedule. */
  const handleChipKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    entry: CalendarEntry,
    day: CalendarDay,
  ): void => {
    if (!event.altKey) {
      return;
    }
    const target = rescheduleKeyTarget(day.key, event.key);
    const targetDay = target ? parseLocalDateKey(target) : null;
    if (!target || !targetDay) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    moveIdea(entry.idea, target, true);
    if (target < gridFirstKey || target > gridLastKey) {
      setMonth(calendarMonth(targetDay));
    }
    setFocusKey(target);
  };

  const chipLabel = (entry: CalendarEntry): string => {
    const parts = [
      entry.idea.title,
      entry.timed && entry.timeLabel ? entry.timeLabel : t("ideas.dueAllDay"),
    ];
    if (entry.overdue) parts.push(t("ideas.calendar.agenda.overdue"));
    if (entry.high) parts.push(t("ideas.highPriority"));
    return parts.join(", ");
  };

  const handleDrop = (
    event: DragEvent<HTMLDivElement>,
    day: CalendarDay,
  ): void => {
    event.preventDefault();
    const ideaId = drag.ideaId;
    dispatch({ type: "end" });
    if (!ideaId) {
      return;
    }
    const idea = ideas.find((item) => item.id === ideaId);
    if (idea) {
      moveIdea(idea, day.key);
    }
  };

  return (
    <section
      className="ideas-calendar"
      aria-label={t("ideas.calendar.label")}
      data-testid="ideas-calendar-root"
    >
      <header className="calendar-header">
        <div className="calendar-nav">
          <Button
            variant="ghost"
            aria-label={t("ideas.calendar.previous")}
            onClick={() => goToMonth(-1)}
          >
            ‹
          </Button>
          <h3 className="calendar-month" aria-live="polite">
            {monthLabel}
          </h3>
          <Button
            variant="ghost"
            aria-label={t("ideas.calendar.next")}
            onClick={() => goToMonth(1)}
          >
            ›
          </Button>
          <Button variant="secondary" onClick={goToToday}>
            {t("ideas.calendar.today")}
          </Button>
        </div>
        <ExportIcsButton source={exportSource} now={() => now} />
      </header>

      <div
        ref={gridRef}
        className="calendar-grid"
        role="grid"
        aria-label={t("ideas.calendar.label")}
        data-testid="ideas-calendar-grid"
        onDragLeave={(event) => {
          // Only leaving the whole grid clears the highlight; per-cell leave
          // arrives after the next cell's dragover and would wipe it.
          if (
            !event.currentTarget.contains(event.relatedTarget as Node | null)
          ) {
            dispatch({ type: "over", dateKey: null });
          }
        }}
      >
        <div role="row" className="calendar-weekdays">
          {weekdays.map((label, index) => (
            <div
              key={weekdaysLong[index] ?? label}
              role="columnheader"
              aria-label={weekdaysLong[index]}
              className="calendar-weekday"
            >
              {label}
            </div>
          ))}
        </div>
        {weeks.map((week) => (
          <div
            role="row"
            className="calendar-week"
            key={week[0]?.key ?? "week"}
          >
            {week.map((day) => {
              // The just-moved chip goes first so a crowded target day shows
              // the result without expanding; the `+N` count stays truthful.
              const ordered =
                recentMove?.dayKey === day.key
                  ? prioritizeCalendarEntries(day.entries, recentMove.ideaId)
                  : day.entries;
              const expanded = expandedDays.has(day.key);
              const visible = expanded
                ? ordered
                : ordered.slice(0, CALENDAR_CHIP_LIMIT);
              const hidden = expanded
                ? []
                : ordered.slice(CALENDAR_CHIP_LIMIT);
              const hiddenTitles = hidden
                .map((entry) => entry.idea.title)
                .join(", ");
              const classes = ["calendar-day"];
              if (!day.inMonth) classes.push("is-outside");
              if (day.isToday) classes.push("is-today");
              if (drag.ideaId && drag.overKey === day.key) {
                classes.push("is-drop");
              }
              return (
                <div
                  key={day.key}
                  role="gridcell"
                  className={classes.join(" ")}
                  tabIndex={day.key === focusKey ? 0 : -1}
                  data-date-key={day.key}
                  aria-label={t("ideas.calendar.dayLabel", {
                    date: formatCalendarDate(day.key, locale),
                    count: day.entries.length,
                  })}
                  aria-current={day.isToday ? "date" : undefined}
                  onKeyDown={(event) => handleDayKeyDown(event, day)}
                  onDragOver={(event) => {
                    // dragover, not dragenter: it repeats on the actually
                    // hovered cell and cannot be cleared by the previous one.
                    if (!drag.ideaId) {
                      return;
                    }
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    if (drag.overKey !== day.key) {
                      dispatch({ type: "over", dateKey: day.key });
                    }
                  }}
                  onDrop={(event) => handleDrop(event, day)}
                >
                  <div className="calendar-day-head">
                    {/* Mouse twin of Enter on the cell, so it skips the tab order. */}
                    <button
                      type="button"
                      className="calendar-day-add"
                      tabIndex={-1}
                      aria-label={t("ideas.calendar.quickDate", {
                        date: formatCalendarDate(day.key, locale, "short"),
                      })}
                      data-testid="ideas-calendar-day-add"
                      onClick={(event) => {
                        event.stopPropagation();
                        onCreateForDay(day.key);
                      }}
                    >
                      +
                    </button>
                    <span className="calendar-day-number" aria-hidden="true">
                      {day.date.getDate()}
                    </span>
                  </div>
                  <div className="calendar-chips">
                    {visible.map((entry) => (
                      <button
                        key={entry.idea.id}
                        type="button"
                        className={[
                          "calendar-chip",
                          entry.timed ? "is-timed" : "is-all-day",
                          entry.overdue ? "is-overdue" : "",
                          entry.high ? "is-high" : "",
                          drag.ideaId === entry.idea.id ? "is-dragging" : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        draggable
                        title={formatIdeaDue(entry.idea, locale) ?? entry.idea.title}
                        aria-label={chipLabel(entry)}
                        aria-keyshortcuts={RESCHEDULE_SHORTCUTS}
                        data-idea-id={entry.idea.id}
                        data-testid="ideas-calendar-chip"
                        onKeyDown={(event) =>
                          handleChipKeyDown(event, entry, day)
                        }
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpenIdea(entry.idea.id);
                        }}
                        onDragStart={(event) => {
                          event.stopPropagation();
                          event.dataTransfer.effectAllowed = "move";
                          event.dataTransfer.setData(
                            "text/plain",
                            entry.idea.id,
                          );
                          dispatch({
                            type: "start",
                            ideaId: entry.idea.id,
                            fromKey: day.key,
                          });
                        }}
                        onDragEnd={() => dispatch({ type: "end" })}
                      >
                        {entry.overdue ? (
                          <span
                            className="calendar-chip-mark is-overdue"
                            aria-hidden="true"
                            data-testid="ideas-calendar-chip-overdue-icon"
                          >
                            !
                          </span>
                        ) : null}
                        {entry.high ? (
                          <span
                            className="calendar-chip-mark is-high"
                            aria-hidden="true"
                            data-testid="ideas-calendar-chip-high-icon"
                          >
                            ↑
                          </span>
                        ) : null}
                        {entry.timeLabel ? (
                          <span className="calendar-chip-time">
                            {entry.timeLabel}
                          </span>
                        ) : null}
                        <span className="calendar-chip-title">
                          {entry.idea.title}
                        </span>
                      </button>
                    ))}
                    {hidden.length > 0 ||
                    (expanded && ordered.length > CALENDAR_CHIP_LIMIT) ? (
                      <button
                        type="button"
                        className="calendar-more"
                        data-testid="ideas-calendar-more-btn"
                        aria-expanded={expanded}
                        aria-label={
                          expanded
                            ? t("ideas.calendar.less")
                            : t("ideas.calendar.moreLabel", {
                                count: hidden.length,
                                titles: hiddenTitles,
                              })
                        }
                        title={expanded ? undefined : hiddenTitles}
                        onClick={(event) => {
                          event.stopPropagation();
                          setDayExpanded(day.key, !expanded);
                        }}
                      >
                        {expanded
                          ? t("ideas.calendar.less")
                          : t("ideas.calendar.more", {
                              count: hidden.length,
                            })}
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <p className="muted small calendar-hint">
        {t("ideas.calendar.hint", {
          key: rescheduleModifierKey(platformName()),
        })}
      </p>
      <p
        className="sr-only"
        role="status"
        aria-live="polite"
        data-testid="ideas-calendar-announcer"
      >
        {announcement}
      </p>

      <section
        className="calendar-agenda"
        aria-labelledby={agendaTitleId}
        data-testid="ideas-calendar-agenda"
      >
        <h3 id={agendaTitleId}>{t("ideas.calendar.agenda")}</h3>
        {agenda.length === 0 ? (
          <p className="muted small">{t("ideas.calendar.agenda.empty")}</p>
        ) : (
          agenda.map((group) => (
            <div className="calendar-agenda-group" key={group.key}>
              <h4>{t(agendaKeys[group.key])}</h4>
              <ul className="calendar-agenda-list">
                {group.ideas.map((idea) => (
                  <li key={idea.id}>
                    <button
                      type="button"
                      className="calendar-agenda-item"
                      onClick={() => onOpenIdea(idea.id)}
                    >
                      <span className="calendar-agenda-time">
                        {formatIdeaDue(idea, locale)}
                      </span>
                      <span className="calendar-agenda-title">
                        {idea.title}
                      </span>
                      <span className="idea-chip idea-project">
                        {idea.projectId}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </section>
    </section>
  );
}
