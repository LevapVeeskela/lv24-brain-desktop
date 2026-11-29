import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  IDEA_PRIORITIES,
  IDEA_TAGS_MAX,
  IDEA_TITLE_MAX,
  ideaStatusOptions,
  isReminderLeadPreset,
  REMINDER_LEAD_LABEL_KEYS,
  REMINDER_LEAD_PRESETS,
  type Idea,
  type IdeaUpdateInput,
} from "@/entities/ideas";
import { NotesIcon } from "@/features/open-notes";
import { useI18n } from "@/shared/i18n";
import {
  FOCUSABLE_SELECTOR,
  restoreFocusIfConnected,
  wrappedFocusableIndex,
} from "@/shared/lib/focus";
import { formatDateTime } from "@/shared/lib/format";
import { Button } from "@/shared/ui/Button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { useFeedback } from "@/shared/ui/Feedback";
import { Field, FormRow } from "@/shared/ui/Field";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import {
  applyDraftPatch,
  draftFieldPatch,
  draftIsDirty,
  draftPatch,
  statusChange,
  toIdeaDraft,
  type IdeaDraft,
} from "../model/draft";
import {
  applySnoozedDue,
  drawerCloseAction,
  drawerStatus,
  reseedDraft,
  revertDraftField,
  type DrawerTextField,
} from "../model/drawer";
import { ideaSourceText } from "../model/format";
import { snoozeChoices, type IdeaSnoozeResult } from "../model/snooze";
import { IDEA_PRIORITY_LABEL_KEYS, IDEA_STATUS_LABEL_KEYS } from "./labels";

export interface IdeaProjectOption {
  id: string;
  name: string;
}

export interface IdeaDrawerProps {
  idea: Idea;
  projects: readonly IdeaProjectOption[];
  saving: boolean;
  error: string | null;
  onSave: (patch: IdeaUpdateInput) => Promise<boolean> | void;
  /** Absent when the source cannot snooze; the menu is then hidden. */
  onSnooze?: (until: string) => Promise<IdeaSnoozeResult>;
  onTrash: () => void;
  onClose: () => void;
  /** Opens the Notes window for this idea; the button is hidden when absent. */
  onOpenNotes?: () => void;
}

/** The completion note grows with its text, from two up to six rows. */
const NOTE_ROWS_MIN = 2;
const NOTE_ROWS_MAX = 6;

function noteRows(text: string): number {
  const lines = text.split("\n").length;
  return Math.min(NOTE_ROWS_MAX, Math.max(NOTE_ROWS_MIN, lines));
}

/** A lead that is not one of the Settings presets stays selectable as-is. */
function customLead(reminder: string): number | null {
  const minutes = Number.parseInt(reminder, 10);
  return Number.isFinite(minutes) && minutes > 0 && !isReminderLeadPreset(minutes)
    ? minutes
    : null;
}

/**
 * Side drawer for one idea. One save model: every field autosaves on blur or
 * Enter (selects on change) and a quiet status line reports it; there is no
 * Save button. Closing commits a pending edit; only an edit whose save failed
 * asks before it is discarded. Delete moves the idea to trash and the toast
 * above the drawer offers undo.
 */
export function IdeaDrawer({
  idea,
  projects,
  saving,
  error,
  onSave,
  onSnooze,
  onTrash,
  onClose,
  onOpenNotes,
}: IdeaDrawerProps) {
  const { t, locale } = useI18n();
  const { notify } = useFeedback();
  const headingId = useId();
  const snoozeMenuId = useId();
  const titleRef = useRef<HTMLInputElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const snoozeRef = useRef<HTMLDivElement>(null);
  const savesInFlight = useRef(0);
  const baselineRef = useRef<Idea>(idea);
  const [draft, setDraft] = useState<IdeaDraft>(() => toIdeaDraft(idea));
  const [pendingDraft, setPendingDraft] = useState<IdeaDraft | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [savedOnce, setSavedOnce] = useState(false);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [snoozeBusy, setSnoozeBusy] = useState(false);
  const [snoozeText, setSnoozeText] = useState("");
  const [snoozeConflict, setSnoozeConflict] = useState(false);
  /** Own outcomes; `error` is page-wide and may come from another action. */
  const [fieldSaveFailed, setFieldSaveFailed] = useState(false);
  const [snoozeFailed, setSnoozeFailed] = useState(false);
  const dirty = draftIsDirty(draft, idea, pendingDraft);
  const source = ideaSourceText(idea);
  const choices = onSnooze ? snoozeChoices(idea) : [];
  const showSnooze = choices.length > 0;
  const custom = customLead(draft.reminder);

  useEffect(() => {
    const previous = baselineRef.current;
    baselineRef.current = idea;
    // Keep the pending baseline while a second save is still in flight.
    if (savesInFlight.current === 0) {
      setPendingDraft(null);
    }
    setDraft((current) => reseedDraft(current, previous, idea));
  }, [idea]);

  // The drawer is modal; open on the title and hand focus back to the row.
  useEffect(() => {
    const target =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    titleRef.current?.focus();
    return () => restoreFocusIfConnected(target);
  }, []);

  // Toasts must not cover the footer: the channel lifts while a drawer is open.
  useEffect(() => {
    document.body.classList.add("has-idea-drawer");
    return () => document.body.classList.remove("has-idea-drawer");
  }, []);

  // The snooze menu closes on a pointer press outside it.
  useEffect(() => {
    if (!snoozeOpen) {
      return;
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (!snoozeRef.current?.contains(event.target as Node | null)) {
        setSnoozeOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [snoozeOpen]);

  const update = (patch: Partial<IdeaDraft>): void => {
    setDraft((current) => ({ ...current, ...patch }));
  };

  const send = (patch: IdeaUpdateInput): void => {
    savesInFlight.current += 1;
    setSnoozeConflict(false);
    setPendingDraft((current) =>
      applyDraftPatch(current ?? toIdeaDraft(idea), patch),
    );
    void Promise.resolve(onSave(patch)).then((ok) => {
      savesInFlight.current = Math.max(0, savesInFlight.current - 1);
      setFieldSaveFailed(!ok);
      if (!ok) {
        setPendingDraft(null);
        return;
      }
      setSavedOnce(true);
    });
  };

  const commit = (field: keyof IdeaDraft): void => {
    const patch = draftFieldPatch(draft, idea, field);
    if (!patch) {
      if (field === "title" && !draft.title.trim()) {
        setDraft((current) => ({ ...current, title: idea.title }));
      }
      if (field === "projectId" && !draft.projectId.trim()) {
        setDraft((current) => ({ ...current, projectId: idea.projectId }));
      }
      return;
    }
    setDraft((current) => applyDraftPatch(current, patch));
    send(patch);
  };

  /** Commits whatever is still unsaved, as the blur would have. */
  const commitAll = (): void => {
    const patch = draftPatch(draft, idea);
    if (!patch) {
      setDraft(toIdeaDraft(idea));
      return;
    }
    send(patch);
  };

  const requestClose = (): void => {
    const action = drawerCloseAction({ dirty, fieldSaveFailed });
    if (action === "confirm-discard") {
      setDiscardOpen(true);
      return;
    }
    if (action === "commit-and-close") {
      commitAll();
    }
    onClose();
  };

  /** Esc reverts the field's uncommitted text (no save); a clean field lets it close the drawer. */
  const onEscape = (field: DrawerTextField) =>
    (event: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>): void => {
      if (event.key !== "Escape") {
        return;
      }
      const reverted = revertDraftField(draft, pendingDraft ?? toIdeaDraft(idea), field);
      if (reverted) {
        event.preventDefault();
        event.stopPropagation();
        setDraft(reverted);
      }
    };

  const onEnter = (field: DrawerTextField) =>
    (event: ReactKeyboardEvent<HTMLInputElement>): void => {
      if (event.key === "Enter") {
        event.preventDefault();
        commit(field);
        return;
      }
      onEscape(field)(event);
    };

  const closeSnoozeMenu = (): void => {
    setSnoozeOpen(false);
    snoozeRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  };

  const snooze = async (until: string): Promise<void> => {
    const phrase = until.trim();
    if (!onSnooze || !phrase || snoozeBusy) {
      return;
    }
    setSnoozeBusy(true);
    setSnoozeConflict(false);
    setSnoozeFailed(false);
    const result = await onSnooze(phrase);
    setSnoozeBusy(false);
    if (result.status === "ok") {
      // Take the snoozed due into the draft so closing (commitAll) cannot
      // resend a stale due from an earlier failed field save.
      const snoozed = result.idea;
      setDraft((current) => applySnoozedDue(current, snoozed));
      setPendingDraft((current) =>
        current ? applySnoozedDue(current, snoozed) : current,
      );
      setSnoozeText("");
      closeSnoozeMenu();
      notify(t("ideas.snooze.done", { title: idea.title }), "success");
      return;
    }
    // A conflict refetched the idea: say so quietly. A failure keeps its own
    // text; the reason arrives through `error`.
    setSnoozeConflict(result.status === "conflict");
    setSnoozeFailed(result.status === "error");
  };

  const onSnoozeSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void snooze(snoozeText);
  };

  const onDrawerKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      // The page also listens for Escape; one press must close one layer.
      event.stopPropagation();
      if (discardOpen) {
        setDiscardOpen(false);
        return;
      }
      if (snoozeOpen) {
        closeSnoozeMenu();
        return;
      }
      requestClose();
      return;
    }
    if (event.key !== "Tab") {
      return;
    }
    const container = drawerRef.current;
    if (!container) {
      return;
    }
    const focusable = [
      ...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
    ].filter((element) => !element.closest("[hidden]"));
    const current = focusable.indexOf(document.activeElement as HTMLElement);
    const next = wrappedFocusableIndex(
      focusable.length,
      current,
      event.shiftKey,
    );
    if (next !== null) {
      event.preventDefault();
      focusable[next]?.focus();
    }
  };

  const status = drawerStatus({
    saving,
    snoozeBusy,
    fieldSaveFailed,
    snoozeFailed,
    snoozeConflict,
    error,
    savedOnce,
  });
  const statusClasses = ["idea-drawer-status", "small"];
  statusClasses.push(status.problem ? "is-problem" : "muted");

  return (
    <>
      <div
        className="idea-drawer-backdrop"
        aria-hidden="true"
        onClick={requestClose}
      />
      <aside
        ref={drawerRef}
        className="idea-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        data-testid="idea-drawer-root"
        onKeyDown={onDrawerKeyDown}
      >
        <div className="idea-drawer-header">
          <div className="idea-drawer-heading">
            <p className="eyebrow">{t("nav.ideas")}</p>
            <h2
              id={headingId}
              className="idea-drawer-title"
              data-testid="idea-drawer-title"
            >
              {idea.title}
            </h2>
          </div>
          <div className="idea-drawer-actions">
            {onOpenNotes ? (
              <Button
                icon={<NotesIcon />}
                data-testid="idea-drawer-notes-btn"
                onClick={onOpenNotes}
              >
                {t("notes.open")}
              </Button>
            ) : null}
            <Button
              aria-label={t("common.close")}
              data-testid="idea-drawer-close-btn"
              onClick={requestClose}
            >
              {t("common.close")}
            </Button>
          </div>
        </div>

        <div className="idea-drawer-body">
          <Field id="idea-title" label={t("ideas.titleLabel")}>
            <input
              id="idea-title"
              ref={titleRef}
              className="input"
              maxLength={IDEA_TITLE_MAX}
              value={draft.title}
              onChange={(event) => update({ title: event.target.value })}
              onBlur={() => commit("title")}
              onKeyDown={onEnter("title")}
            />
          </Field>

          <FormRow>
            <Field id="idea-status" label={t("ideas.statusLabel")}>
              <Select
                id="idea-status"
                value={draft.status}
                onChange={(event) => {
                  const change = statusChange(
                    draft,
                    idea,
                    event.target.value as IdeaDraft["status"],
                  );
                  setDraft(change.draft);
                  if (change.patch) {
                    send(change.patch);
                  }
                }}
              >
                {ideaStatusOptions(draft.status).map((status) => (
                  <option key={status} value={status}>
                    {t(IDEA_STATUS_LABEL_KEYS[status])}
                  </option>
                ))}
              </Select>
            </Field>
            <Field id="idea-priority" label={t("ideas.priorityLabel")}>
              <Select
                id="idea-priority"
                value={draft.priority}
                onChange={(event) => {
                  const priority = event.target.value as IdeaDraft["priority"];
                  update({ priority });
                  const patch = draftFieldPatch(
                    { ...draft, priority },
                    idea,
                    "priority",
                  );
                  if (patch) {
                    send(patch);
                  }
                }}
              >
                {IDEA_PRIORITIES.map((priority) => (
                  <option key={priority} value={priority}>
                    {t(IDEA_PRIORITY_LABEL_KEYS[priority])}
                  </option>
                ))}
              </Select>
            </Field>
          </FormRow>

          {draft.status === "done" || draft.status === "dropped" ? (
            <Field
              id="idea-completion-note"
              label={t("ideas.completionNote")}
              hint={t("ideas.completionNoteHint")}
            >
              <textarea
                id="idea-completion-note"
                className="input idea-note-input"
                aria-describedby="idea-completion-note-hint"
                data-testid="idea-drawer-completion-note"
                rows={noteRows(draft.completionNote)}
                value={draft.completionNote}
                onChange={(event) =>
                  update({ completionNote: event.target.value })
                }
                onBlur={() => commit("completionNote")}
                onKeyDown={onEscape("completionNote")}
              />
            </Field>
          ) : null}

          <Field id="idea-project" label={t("common.project")} hint={t("ideas.projectHint")}>
            <Input
              id="idea-project"
              list="idea-project-options"
              aria-describedby="idea-project-hint"
              value={draft.projectId}
              onChange={(event) => update({ projectId: event.target.value })}
              onBlur={() => commit("projectId")}
              onKeyDown={onEnter("projectId")}
            />
            <datalist id="idea-project-options">
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name || project.id}
                </option>
              ))}
            </datalist>
          </Field>

          <FormRow>
            <Field id="idea-due-date" label={t("ideas.dueDate")}>
              <Input
                id="idea-due-date"
                type="date"
                value={draft.dueDate}
                onChange={(event) => update({ dueDate: event.target.value })}
                onBlur={() => commit("dueDate")}
                onKeyDown={onEnter("dueDate")}
              />
            </Field>
            <Field id="idea-due-time" label={t("ideas.dueTime")}>
              <Input
                id="idea-due-time"
                type="time"
                value={draft.dueTime}
                onChange={(event) => update({ dueTime: event.target.value })}
                onBlur={() => commit("dueTime")}
                onKeyDown={onEnter("dueTime")}
              />
            </Field>
          </FormRow>

          <Field
            id="idea-reminder"
            label={t("ideas.reminderLabel")}
            hint={t("ideas.reminderHint")}
          >
            <Select
              id="idea-reminder"
              aria-describedby="idea-reminder-hint"
              data-testid="idea-drawer-reminder-select"
              value={draft.reminder}
              onChange={(event) => {
                const reminder = event.target.value;
                update({ reminder });
                const patch = draftFieldPatch(
                  { ...draft, reminder },
                  idea,
                  "reminder",
                );
                if (patch) {
                  send(patch);
                }
              }}
            >
              {REMINDER_LEAD_PRESETS.map((lead) => (
                // Lead 0 is "at the due time", which an idea stores as no lead.
                <option key={lead} value={lead === 0 ? "" : String(lead)}>
                  {t(REMINDER_LEAD_LABEL_KEYS[lead])}
                </option>
              ))}
              {custom !== null ? (
                <option value={String(custom)}>
                  {t("ideas.reminderCustom", { count: custom })}
                </option>
              ) : null}
            </Select>
          </Field>

          <Field
            id="idea-tags"
            label={t("ideas.tagsLabel")}
            hint={t("ideas.tagsHint", { count: IDEA_TAGS_MAX })}
          >
            <Input
              id="idea-tags"
              aria-describedby="idea-tags-hint"
              value={draft.tags}
              onChange={(event) => update({ tags: event.target.value })}
              onBlur={() => commit("tags")}
              onKeyDown={onEnter("tags")}
            />
          </Field>

          <Field id="idea-body" label={t("ideas.bodyLabel")}>
            <textarea
              id="idea-body"
              className="input idea-body-input"
              rows={6}
              value={draft.body}
              onChange={(event) => update({ body: event.target.value })}
              onBlur={() => commit("body")}
              onKeyDown={onEscape("body")}
            />
          </Field>

          <dl className="details idea-meta">
            <dt>{t("ideas.sourceLabel")}</dt>
            <dd>{source ?? t("common.none")}</dd>
            <dt>{t("ideas.createdLabel")}</dt>
            <dd>{formatDateTime(idea.createdAt, locale)}</dd>
            <dt>{t("ideas.updatedLabel")}</dt>
            <dd>{formatDateTime(idea.updatedAt, locale)}</dd>
          </dl>
        </div>

        <div className="idea-drawer-footer" data-testid="idea-drawer-footer">
          <span
            className={statusClasses.join(" ")}
            role="status"
            data-testid="idea-drawer-status"
          >
            {t(status.key, status.params)}
          </span>
          {showSnooze ? (
            <div className="idea-snooze" ref={snoozeRef}>
              <Button
                aria-expanded={snoozeOpen}
                aria-controls={snoozeMenuId}
                disabled={saving}
                loading={snoozeBusy}
                data-testid="idea-drawer-snooze-btn"
                onClick={() => setSnoozeOpen((open) => !open)}
              >
                {t("ideas.snooze")}
              </Button>
              <div
                id={snoozeMenuId}
                className="idea-snooze-menu"
                role="group"
                aria-label={t("ideas.snooze.menu")}
                data-testid="idea-drawer-snooze-menu"
                hidden={!snoozeOpen}
              >
                {choices.map((choice) => (
                  <button
                    key={choice.until}
                    type="button"
                    className="idea-snooze-option"
                    data-until={choice.until}
                    data-testid={choice.testId}
                    disabled={snoozeBusy}
                    onClick={() => void snooze(choice.until)}
                  >
                    {t(choice.labelKey)}
                  </button>
                ))}
                <form className="idea-snooze-custom" onSubmit={onSnoozeSubmit}>
                  <label htmlFor={`${snoozeMenuId}-custom`} className="small muted">
                    {t("ideas.snooze.custom")}
                  </label>
                  <div className="idea-snooze-custom-row">
                    <Input
                      id={`${snoozeMenuId}-custom`}
                      value={snoozeText}
                      placeholder={t("ideas.snooze.customPlaceholder")}
                      data-testid="idea-drawer-snooze-custom-input"
                      onChange={(event) => setSnoozeText(event.target.value)}
                    />
                    <Button
                      type="submit"
                      variant="primary"
                      disabled={!snoozeText.trim() || snoozeBusy}
                      data-testid="idea-drawer-snooze-apply-btn"
                    >
                      {t("ideas.snooze.apply")}
                    </Button>
                  </div>
                </form>
              </div>
            </div>
          ) : null}
          <Button
            variant="danger"
            disabled={saving}
            title={t("ideas.deleteHint")}
            data-testid="idea-drawer-delete-btn"
            onClick={onTrash}
          >
            {t("common.delete")}
          </Button>
        </div>
      </aside>

      <ConfirmDialog
        open={discardOpen}
        title={t("ideas.discardTitle")}
        confirmLabel={t("ideas.discard")}
        cancelLabel={t("common.cancel")}
        danger
        busy={saving}
        onConfirm={() => {
          setDraft(toIdeaDraft(idea));
          setDiscardOpen(false);
          onClose();
        }}
        onCancel={() => setDiscardOpen(false)}
      >
        <p>{t("ideas.discardBody")}</p>
      </ConfirmDialog>
    </>
  );
}
