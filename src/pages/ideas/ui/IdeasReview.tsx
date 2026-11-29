import { observer } from "mobx-react-lite";
import { useEffect, useId, useRef, useState } from "react";
import { ideasApi } from "@/entities/ideas/api/ideasApi";
import {
  IDEA_STATUS_LABEL_KEYS,
  formatIdeaDue,
  ideaDueLabel,
  type Idea,
} from "@/entities/ideas";
import { useI18n, type MessageKey } from "@/shared/i18n";
import { Button } from "@/shared/ui/Button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Field } from "@/shared/ui/Field";
import { useFeedback } from "@/shared/ui/Feedback";
import { Loading } from "@/shared/ui/Loading";
import { Notice } from "@/shared/ui/Notice";
import { Select } from "@/shared/ui/Select";
import type { IdeasStore } from "../model/IdeasStore";
import {
  bulkSnoozeChoices,
  canMoveToSomeday,
  IdeasReviewStore,
  keepDropDialog,
  REVIEW_OLD_SOMEDAY_DAYS,
  REVIEW_STALE_DAY_OPTIONS,
  reviewOutcomeMessage,
  type IdeaReviewFetcher,
  type ReviewAction,
  type ReviewOutcome,
  type ReviewSectionKey,
} from "../model/review";
import { snoozeChoices } from "../model/snooze";
import { IdeaSnoozeMenu } from "./IdeaSnoozeMenu";

const DAY_MS = 86_400_000;

const SECTION_LABEL_KEYS: Record<ReviewSectionKey, MessageKey> = {
  overdue: "ideas.review.section.overdue",
  stale: "ideas.review.section.stale",
  undated: "ideas.review.section.undated",
  oldSomeday: "ideas.review.section.oldSomeday",
};

const SECTION_TEST_IDS: Record<ReviewSectionKey, string> = {
  overdue: "ideas-review-section-overdue",
  stale: "ideas-review-section-stale",
  undated: "ideas-review-section-undated",
  oldSomeday: "ideas-review-section-old-someday",
};

/** Whole days since the last edit (creation when never edited). */
function untouchedDays(idea: Idea, now: Date): number | null {
  const stamp = Date.parse(idea.updatedAt || idea.createdAt);
  if (Number.isNaN(stamp)) {
    return null;
  }
  return Math.max(0, Math.floor((now.getTime() - stamp) / DAY_MS));
}

interface DropTarget {
  ids: string[];
  /** Named in the title when one idea is dropped. */
  title?: string;
}

export interface ReviewDropDialogProps {
  open: boolean;
  count: number;
  title?: string;
  reason: string;
  busy: boolean;
  onReasonChange: (reason: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Drop is a status change with an optional reason; always confirmed. */
export function ReviewDropDialog({
  open,
  count,
  title,
  reason,
  busy,
  onReasonChange,
  onConfirm,
  onCancel,
}: ReviewDropDialogProps) {
  const { t } = useI18n();
  const reasonId = useId();
  return (
    <ConfirmDialog
      open={open}
      title={
        count === 1 && title !== undefined
          ? t("ideas.review.dropTitleOne", { title })
          : t("ideas.review.dropTitleMany", { count })
      }
      confirmLabel={t("ideas.review.dropConfirm")}
      cancelLabel={t("common.cancel")}
      danger
      busy={busy}
      testId="ideas-review-drop-dialog"
      confirmTestId="ideas-review-drop-confirm-btn"
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <p>{t("ideas.review.dropBody")}</p>
      <Field id={reasonId} label={t("ideas.review.dropReason")}>
        <textarea
          id={reasonId}
          className="input idea-review-drop-reason"
          rows={2}
          value={reason}
          disabled={busy}
          placeholder={t("ideas.review.dropReasonPlaceholder")}
          data-testid="ideas-review-drop-reason"
          onChange={(event) => onReasonChange(event.target.value)}
        />
      </Field>
    </ConfirmDialog>
  );
}

interface ReviewRowProps {
  idea: Idea;
  now: Date;
  projectName?: string;
  selected: boolean;
  busy: boolean;
  onToggle: () => void;
  onOpen: () => void;
  onSnooze: (until: string) => void;
  onSomeday: () => void;
  onDrop: () => void;
}

function ReviewRow({
  idea,
  now,
  projectName,
  selected,
  busy,
  onToggle,
  onOpen,
  onSnooze,
  onSomeday,
  onDrop,
}: ReviewRowProps) {
  const { t, locale } = useI18n();
  const due = ideaDueLabel(idea, now, locale, t);
  const fullDue = formatIdeaDue(idea, locale);
  const days = untouchedDays(idea, now);
  const metaId = `idea-review-meta-${idea.id}`;
  const meta = [projectName || idea.projectId];
  if (due && !due.overdue) {
    meta.push(due.text);
  }
  // An overdue row already says how late it is; a second age is noise.
  if (days !== null && days > 0 && !due?.overdue) {
    meta.push(t("ideas.review.untouched", { days }));
  }
  const classes = ["idea-row", "idea-review-row"];
  if (selected) classes.push("is-selected");

  return (
    <li
      className={classes.join(" ")}
      data-idea-id={idea.id}
      data-testid="ideas-review-row"
    >
      <input
        type="checkbox"
        className="idea-check"
        checked={selected}
        data-testid="ideas-review-row-select"
        aria-label={t("ideas.review.select", { title: idea.title })}
        onChange={onToggle}
      />
      <button
        type="button"
        className="idea-title"
        aria-label={idea.title}
        aria-describedby={metaId}
        title={fullDue ?? undefined}
        data-testid="ideas-review-row-title"
        onClick={onOpen}
      >
        <span className="idea-title-text">{idea.title}</span>
        <span className="idea-meta-line" id={metaId}>
          {meta.join(" · ")}
        </span>
      </button>
      {due?.overdue || idea.status !== "open" ? (
        <span className="idea-chips">
          {due?.overdue ? (
            <span className="idea-chip idea-due is-overdue">{due.text}</span>
          ) : null}
          {idea.status !== "open" ? (
            <span className={`idea-chip idea-status is-${idea.status}`}>
              {t(IDEA_STATUS_LABEL_KEYS[idea.status])}
            </span>
          ) : null}
        </span>
      ) : (
        <span aria-hidden="true" />
      )}
      <div
        className="idea-review-actions"
        role="group"
        aria-label={t("ideas.review.rowActions", { title: idea.title })}
      >
        <IdeaSnoozeMenu
          choices={snoozeChoices(idea)}
          testIdPrefix="ideas-review-snooze"
          variant="ghost"
          ariaLabel={`${t("ideas.snooze")}: ${idea.title}`}
          disabled={busy}
          onPick={onSnooze}
        />
        {canMoveToSomeday(idea) ? (
          <Button
            variant="ghost"
            disabled={busy}
            data-testid="ideas-review-someday-btn"
            onClick={onSomeday}
          >
            {t("ideas.review.someday")}
          </Button>
        ) : null}
        <Button
          variant="ghost"
          disabled={busy}
          data-testid="ideas-review-drop-btn"
          onClick={onDrop}
        >
          {t("ideas.review.drop")}
        </Button>
        <Button
          variant="ghost"
          data-testid="ideas-review-open-btn"
          onClick={onOpen}
        >
          {t("ideas.review.open")}
        </Button>
      </div>
    </li>
  );
}

export interface IdeasReviewProps {
  store: IdeasReviewStore;
  now: Date;
  projectNames: ReadonlyMap<string, string>;
  onOpen: (ideaId: string) => void;
}

/** K6 weekly review: read-only sections with explicit per-row and bulk actions. */
export const IdeasReview = observer(function IdeasReview({
  store,
  now,
  projectNames,
  onOpen,
}: IdeasReviewProps) {
  const { t } = useI18n();
  const { notify } = useFeedback();
  const [drop, setDrop] = useState<DropTarget | null>(null);
  const [reason, setReason] = useState("");
  const selectedIdeas = store.selectedIdeas;
  const bulkChoices = bulkSnoozeChoices(selectedIdeas);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const someSelected = store.someSelected;

  // `indeterminate` is a DOM property only; it also gives AT the mixed state.
  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someSelected;
    }
  }, [someSelected]);

  const run = async (
    ids: string[],
    action: ReviewAction,
  ): Promise<ReviewOutcome> => {
    const outcome = await store.apply(ids, action);
    if (outcome.total > 0) {
      const { variant, message } = reviewOutcomeMessage(outcome, action, t);
      notify(message, variant);
    }
    return outcome;
  };

  const openDrop = (target: DropTarget): void => {
    setReason("");
    setDrop(target);
  };

  const confirmDrop = (): void => {
    if (!drop) {
      return;
    }
    // When every id failed, the dialog and the typed reason stay for a retry.
    void run(drop.ids, { kind: "drop", reason }).then((outcome) => {
      if (keepDropDialog(outcome)) {
        return;
      }
      setDrop(null);
      setReason("");
    });
  };

  const review = store.review;

  return (
    <div className="idea-review" data-testid="ideas-review-root">
      <div className="idea-review-toolbar">
        <label className="idea-review-select-all">
          <input
            ref={selectAllRef}
            type="checkbox"
            className="idea-check"
            checked={store.allSelected}
            disabled={store.rows.length === 0 || store.busy}
            data-state={store.someSelected ? "mixed" : undefined}
            data-testid="ideas-review-select-all"
            onChange={() =>
              store.allSelected ? store.clearSelection() : store.selectAll()
            }
          />
          <span className="small">{t("ideas.review.selectAll")}</span>
        </label>
        <label className="idea-review-stale">
          <span className="sr-only">{t("ideas.review.staleAfter")}</span>
          <Select
            data-testid="ideas-review-stale-select"
            value={String(store.staleDays)}
            title={t("ideas.review.staleAfter")}
            disabled={store.busy}
            onChange={(event) => void store.setStaleDays(Number(event.target.value))}
          >
            {REVIEW_STALE_DAY_OPTIONS.map((days) => (
              <option key={days} value={days}>
                {t("ideas.review.staleOption", { days })}
              </option>
            ))}
          </Select>
        </label>
      </div>

      {selectedIdeas.length > 0 ? (
        <section
          className="idea-review-bulk"
          aria-label={t("ideas.review.bulkActions")}
          data-testid="ideas-review-bulk-bar"
        >
          <span className="idea-review-bulk-count" role="status">
            {t("ideas.review.selectedCount", { count: selectedIdeas.length })}
          </span>
          <IdeaSnoozeMenu
            choices={bulkChoices}
            testIdPrefix="ideas-review-bulk-snooze"
            align="start"
            busy={store.busy}
            onPick={(until) =>
              void run(store.selected, { kind: "snooze", until })
            }
          />
          <Button
            disabled={store.busy || !selectedIdeas.some(canMoveToSomeday)}
            data-testid="ideas-review-bulk-someday-btn"
            onClick={() => void run(store.selected, { kind: "someday" })}
          >
            {t("ideas.review.someday")}
          </Button>
          <Button
            variant="danger"
            disabled={store.busy}
            data-testid="ideas-review-bulk-drop-btn"
            onClick={() => openDrop({ ids: [...store.selected] })}
          >
            {t("ideas.review.drop")}
          </Button>
          <Button
            variant="link"
            disabled={store.busy}
            data-testid="ideas-review-bulk-clear-btn"
            onClick={store.clearSelection}
          >
            {t("ideas.review.clearSelection")}
          </Button>
        </section>
      ) : null}

      {store.error ? (
        <Notice
          variant="error"
          action={
            <Button variant="link" onClick={() => void store.load()}>
              {t("actions.retry")}
            </Button>
          }
        >
          <span>{store.error}</span>
        </Notice>
      ) : null}

      {!review ? (
        store.error ? null : <Loading label={t("ideas.review.loading")} />
      ) : store.empty ? (
        <div data-testid="ideas-review-empty">
          <EmptyState
            title={t("ideas.review.empty")}
            hint={t("ideas.review.emptyHint")}
          />
        </div>
      ) : (
        <div className="idea-groups">
          {store.sections.map((section) => (
            <section
              className="idea-group"
              key={section.key}
              data-testid={SECTION_TEST_IDS[section.key]}
            >
              <h3 className="idea-group-header">
                {t(SECTION_LABEL_KEYS[section.key], {
                  days:
                    section.key === "oldSomeday"
                      ? REVIEW_OLD_SOMEDAY_DAYS
                      : review.staleDays,
                })}
                <span className="idea-group-count">
                  ({section.ideas.length})
                </span>
              </h3>
              <ul className="idea-list idea-review-list">
                {section.ideas.map((idea) => (
                  <ReviewRow
                    key={idea.id}
                    idea={idea}
                    now={now}
                    projectName={projectNames.get(idea.projectId)}
                    selected={store.isSelected(idea.id)}
                    busy={store.busy}
                    onToggle={() => store.toggle(idea.id)}
                    onOpen={() => onOpen(idea.id)}
                    onSnooze={(until) =>
                      void run([idea.id], { kind: "snooze", until })
                    }
                    onSomeday={() => void run([idea.id], { kind: "someday" })}
                    onDrop={() => openDrop({ ids: [idea.id], title: idea.title })}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {review && review.problems.length > 0 ? (
        <Notice variant="warning" testId="ideas-review-problems">
          <details className="idea-problems-details">
            <summary>
              <strong>{t("ideas.problemTitle")}</strong>{" "}
              <span className="muted small">({review.problems.length})</span>
            </summary>
            <p className="muted small">{t("ideas.problemHint")}</p>
            <ul className="idea-problems">
              {review.problems.map((problem) => (
                <li key={problem.path}>
                  <code>{problem.path}</code>
                  <span className="muted small"> · {problem.reason}</span>
                </li>
              ))}
            </ul>
          </details>
        </Notice>
      ) : null}

      <ReviewDropDialog
        open={drop !== null}
        count={drop?.ids.length ?? 0}
        title={drop?.title}
        reason={reason}
        busy={store.busy}
        onReasonChange={setReason}
        onConfirm={confirmDrop}
        onCancel={() => setDrop(null)}
      />
    </div>
  );
});

export interface IdeasReviewPanelProps {
  ideas: IdeasStore;
  /** `GET /v1/ideas/review`; tests and previews inject a fake. */
  fetchReview?: IdeaReviewFetcher;
  /** Project filter for the review; null reviews every project. */
  projectId: string | null;
  now: Date;
  projectNames: ReadonlyMap<string, string>;
}

/**
 * Owns the review store for the tab's lifetime and refetches when the scope
 * changes or the drawer closes (an edit there can move a row between sections).
 */
export const IdeasReviewPanel = observer(function IdeasReviewPanel({
  ideas,
  fetchReview = ideasApi.review,
  projectId,
  now,
  projectNames,
}: IdeasReviewPanelProps) {
  const [store] = useState(() => new IdeasReviewStore(fetchReview, ideas));
  const drawerOpen = ideas.drawerOpen;

  useEffect(() => {
    store.setProject(projectId);
    void store.load();
  }, [store, projectId]);

  useEffect(() => {
    if (!drawerOpen && store.loaded) {
      void store.load();
    }
    // `store.loaded` only gates the first read; the mount effect loads.
  }, [store, drawerOpen]);

  return (
    <IdeasReview
      store={store}
      now={now}
      projectNames={projectNames}
      onOpen={(ideaId) => ideas.openDrawer(ideaId)}
    />
  );
});
