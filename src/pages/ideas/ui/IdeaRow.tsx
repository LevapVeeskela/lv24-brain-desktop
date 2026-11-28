import {
  formatIdeaDue,
  IDEA_STATUS_LABEL_KEYS,
  ideaDueLabel,
  isClosedIdeaStatus,
  type Idea,
} from "@/entities/ideas";
import { NotesIcon } from "@/features/open-notes";
import { useI18n } from "@/shared/i18n";

export interface IdeaRowProps {
  idea: Idea;
  now: Date;
  locale: string;
  /** Registry name of the idea's project; the raw id is the fallback. */
  projectName?: string;
  cursor?: boolean;
  busy?: boolean;
  /** Set by the page for the row that was just completed; one-shot fade. */
  justDone?: boolean;
  onOpen: () => void;
  onToggle: () => void;
  /** Opens the Notes window for this idea; the action is hidden when absent. */
  onOpenNotes?: () => void;
}

/**
 * One dense row: checkbox, then the title with one muted meta line
 * (`project · due`). Pills are reserved for an overdue due and a non-open
 * status, so a row carries at most two. The title opens the drawer for every
 * status; only the checkbox completes or reopens.
 */
export function IdeaRow({
  idea,
  now,
  locale,
  projectName,
  cursor = false,
  busy = false,
  justDone = false,
  onOpen,
  onToggle,
  onOpenNotes,
}: IdeaRowProps) {
  const { t } = useI18n();
  const closed = isClosedIdeaStatus(idea.status);
  const due = ideaDueLabel(idea, now, locale, t);
  const fullDue = formatIdeaDue(idea, locale);
  const high = idea.priority === "high" && !closed;
  const metaId = `idea-meta-${idea.id}`;
  const meta = [projectName || idea.projectId];
  if (due && !due.overdue) {
    meta.push(due.text);
  }
  const classes = ["idea-row"];
  if (high) classes.push("idea-row--high");
  if (closed) classes.push("is-done");
  if (justDone) classes.push("is-just-done");
  if (cursor) classes.push("is-cursor");

  return (
    <li
      className={classes.join(" ")}
      data-idea-id={idea.id}
      data-testid="ideas-row"
    >
      <input
        type="checkbox"
        className="idea-check"
        checked={closed}
        disabled={busy}
        data-testid="ideas-row-check"
        aria-label={t(closed ? "ideas.reopen" : "ideas.complete", {
          title: idea.title,
        })}
        onChange={onToggle}
      />
      <button
        type="button"
        className="idea-title"
        aria-label={idea.title}
        aria-describedby={metaId}
        title={fullDue ?? undefined}
        data-testid="ideas-row-open"
        onClick={onOpen}
      >
        <span className="idea-title-text">
          {closed ? <s>{idea.title}</s> : idea.title}
        </span>
        <span className="idea-meta-line" id={metaId}>
          {high ? (
            <span className="sr-only">{t("ideas.highPriority")}. </span>
          ) : null}
          {meta.join(" · ")}
        </span>
      </button>
      {due?.overdue || idea.status !== "open" ? (
        <span className="idea-chips">
          {due?.overdue ? (
            <span
              className="idea-chip idea-due is-overdue"
              title={fullDue ?? undefined}
            >
              {due.text}
            </span>
          ) : null}
          {idea.status !== "open" ? (
            <span className={`idea-chip idea-status is-${idea.status}`}>
              {t(IDEA_STATUS_LABEL_KEYS[idea.status])}
            </span>
          ) : null}
        </span>
      ) : null}
      {onOpenNotes ? (
        <button
          type="button"
          className="idea-notes-btn"
          aria-label={t("ideas.notesFor", { title: idea.title })}
          title={t("notes.open")}
          data-testid="ideas-row-notes"
          onClick={onOpenNotes}
        >
          <NotesIcon />
        </button>
      ) : null}
    </li>
  );
}
