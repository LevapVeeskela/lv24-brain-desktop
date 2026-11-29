import { observer } from "mobx-react-lite";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type { Project } from "@/entities/project/model/types";
import type { ProjectsStore } from "@/entities/project/model/ProjectsStore";
import { isClosedIdeaStatus } from "@/entities/ideas";
import { ideaNotesContext, useOpenNotes } from "@/features/open-notes";
import {
  createFakeIdeaExportSource,
  type IdeaExportSource,
} from "@/features/ideas-export";
import { useI18n, type MessageKey } from "@/shared/i18n";
import { isInsideBlockingModal } from "@/shared/lib/shortcuts";
import { Button } from "@/shared/ui/Button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Loading } from "@/shared/ui/Loading";
import { Notice } from "@/shared/ui/Notice";
import { useFeedback } from "@/shared/ui/Feedback";
import { Select } from "@/shared/ui/Select";
import { formatCalendarDate } from "../model/calendar";
import {
  IDEAS_VIEWS,
  type IdeaScope,
  type IdeasStore,
} from "../model/IdeasStore";
import type { IdeaReviewFetcher } from "../model/review";
import {
  doneConfirmTarget,
  focusDrawerTarget,
  isNewIdeaRequest,
  keepFocusOnClose,
} from "../model/focus";
import {
  isTypingTarget,
  resolveIdeasShortcut,
  rovingTabIndex,
} from "../model/keyboard";
import { IdeaDrawer, type IdeaProjectOption } from "./IdeaDrawer";
import { IdeaRow } from "./IdeaRow";
import { IdeasCalendar } from "./IdeasCalendar";
import { IdeasReviewPanel } from "./IdeasReview";
import { useActionErrorToast } from "./useActionErrorToast";

/** How long the one-shot completion fade class stays on a row. */
const JUST_DONE_MS = 600;

const groupKeys: Record<string, MessageKey> = {
  overdue: "ideas.group.overdue",
  today: "ideas.group.today",
  week: "ideas.group.week",
  later: "ideas.group.later",
  done: "ideas.group.done",
};

function projectOptions(projects: readonly Project[]): IdeaProjectOption[] {
  return projects.map((project) => ({
    id: project.id,
    name: project.name || project.id,
  }));
}

/**
 * Default 1.8 export source: the same visible scope the calendar renders, so
 * project/search filters are honored. WS7 swaps the fake for `/v1/ideas/ical`.
 */
export function createIdeasPageExportSource(
  ideas: IdeasStore,
): IdeaExportSource {
  return createFakeIdeaExportSource({
    ideas: () => ideas.scoped,
    now: () => ideas.nowDate(),
  });
}

export const IdeasPage = observer(function IdeasPage({
  ideas,
  projects,
  exportSource,
  reviewSource,
}: {
  ideas: IdeasStore;
  projects: ProjectsStore;
  /** K6: `GET /v1/ideas/review`; the panel defaults to the local API. */
  reviewSource?: IdeaReviewFetcher;
  /**
   * WS9 integration point: the calendar tab's export button consumes this.
   * WS7 injects the real `GET /v1/ideas/ical` source from `RootStore`; the
   * fake default keeps tests and stories on the visible scope.
   */
  exportSource?: IdeaExportSource;
}) {
  const { t, locale } = useI18n();
  const { notify, dismiss } = useFeedback();
  const openNotes = useOpenNotes();
  const [params, setParams] = useSearchParams();
  const [justDoneId, setJustDoneId] = useState<string | null>(null);
  const [quickTitle, setQuickTitle] = useState("");
  const [quickDate, setQuickDate] = useState<string | null>(null);
  const quickRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const dismissedFocusRef = useRef<string | null>(null);
  const toggleRef = useRef<(ideaId: string) => void>(() => undefined);
  const focusId = params.get("focus");
  const confirmParam = params.get("confirm");
  const newIdeaParam = params.get("new");
  const now = ideas.nowDate();
  const defaultExportSource = useMemo(
    () => createIdeasPageExportSource(ideas),
    [ideas],
  );
  const calendarExportSource = exportSource ?? defaultExportSource;

  useEffect(() => {
    void ideas.load();
    void projects.load();
  }, [ideas, projects]);

  useEffect(() => {
    ideas.setProject(projects.selectedId);
  }, [ideas, projects.selectedId]);

  useEffect(() => {
    if (!focusId) {
      dismissedFocusRef.current = null;
      return;
    }
    // One drawer at a time: a new ?focus waits while another is open, because
    // replacing it could discard unsaved edits in the current drawer.
    const target = focusDrawerTarget({
      focusId,
      loaded: ideas.loaded,
      drawerId: ideas.drawerId,
      dismissedFocusId: dismissedFocusRef.current,
    });
    if (!target) {
      return;
    }
    // Consumed once. An id beyond the loaded list is fetched by id; a failed
    // read (a stale or deleted idea) is toasted and leaves the URL.
    dismissedFocusRef.current = target;
    void ideas.openDrawer(target).then(() => {
      if (ideas.drawerId !== target) {
        setParams(
          (current) => {
            const next = new URLSearchParams(current);
            next.delete("focus");
            next.delete("confirm");
            return next;
          },
          { replace: true },
        );
      }
    });
  }, [focusId, ideas, ideas.loaded, ideas.drawerId, setParams]);

  useEffect(() => {
    if (!isNewIdeaRequest(newIdeaParam)) {
      return;
    }
    const next = new URLSearchParams(params);
    next.delete("new");
    setParams(next, { replace: true });
    if (!focusId) {
      quickRef.current?.focus();
    }
  }, [focusId, newIdeaParam, params, setParams]);

  useEffect(() => {
    const id = ideas.cursorId;
    if (!id) {
      return;
    }
    document
      .querySelector<HTMLElement>(`[data-idea-id="${id}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [ideas.cursorId]);

  // Completion, trash and action errors go to the global feedback channel so
  // the list never jumps; each undo is bound to the idea it reverts.
  const completed = ideas.lastCompleted;
  useEffect(() => {
    if (!completed) {
      return;
    }
    const id = notify(t("ideas.completed", { title: completed.title }), "success", {
      label: t("ideas.undo"),
      run: () => {
        if (ideas.lastCompleted?.id === completed.id) {
          void ideas.undoComplete();
        }
      },
    });
    return () => dismiss(id);
    // `t` follows `locale`; listing it would re-post on every provider render.
  }, [completed, ideas, notify, dismiss, locale]);

  const trashed = ideas.lastTrashed;
  useEffect(() => {
    if (!trashed) {
      return;
    }
    const id = notify(t("ideas.trashed", { title: trashed.title }), "success", {
      label: t("ideas.undo"),
      run: () => {
        if (ideas.lastTrashed?.id === trashed.id) {
          void ideas.restoreLast();
        }
      },
    });
    return () => dismiss(id);
  }, [trashed, ideas, notify, dismiss, locale]);

  const openError = ideas.openError;
  useEffect(() => {
    if (openError) {
      notify(
        t("ideas.openFailed", { error: openError }),
        "error",
        undefined,
        ideas.dismissError,
      );
    }
  }, [openError, ideas, notify, locale]);

  // The open drawer renders its own error; a closed one hands it to a toast.
  useActionErrorToast(ideas.actionError, ideas.drawerOpen, notify, ideas.dismissError);

  const quickAddError = ideas.quickAddError;
  useEffect(() => {
    if (quickAddError) {
      notify(
        `${t("ideas.quickAddFailed")} ${quickAddError}`,
        "error",
        undefined,
        ideas.dismissError,
      );
    }
  }, [quickAddError, ideas, notify, locale]);

  useEffect(() => {
    if (!justDoneId) {
      return;
    }
    const timer = setTimeout(() => setJustDoneId(null), JUST_DONE_MS);
    return () => clearTimeout(timer);
  }, [justDoneId]);

  const toggleIdea = (ideaId: string): void => {
    const current = ideas.items.find((idea) => idea.id === ideaId);
    if (current && !isClosedIdeaStatus(current.status)) {
      setJustDoneId(ideaId);
    }
    void ideas.toggleDone(ideaId);
  };
  toggleRef.current = toggleIdea;

  const projectNames = new Map(
    projects.items.map((project) => [project.id, project.name || project.id]),
  );

  const closeDrawer = (): void => {
    const closingId = ideas.drawerId;
    ideas.closeDrawer();
    if (keepFocusOnClose({ confirm: confirmParam, focusId, closingId })) {
      // A reminder's Done for another idea arrived meanwhile: open it next.
      return;
    }
    dismissedFocusRef.current = focusId;
    if (params.has("focus") || params.has("confirm")) {
      const next = new URLSearchParams(params);
      next.delete("focus");
      next.delete("confirm");
      setParams(next, { replace: true });
    }
  };

  // A reminder's "Done" lands here as `?focus=<id>&confirm=done`: the drawer
  // opens and this prompt asks first. Only Confirm completes the idea.
  const doneConfirm = doneConfirmTarget({
    confirm: confirmParam,
    focusId,
    ideas: ideas.items,
  });
  const clearConfirmParam = (): void => {
    if (!params.has("confirm")) {
      return;
    }
    const next = new URLSearchParams(params);
    next.delete("confirm");
    setParams(next, { replace: true });
  };
  const confirmDone = (): void => {
    if (doneConfirm) {
      toggleIdea(doneConfirm.id);
    }
    clearConfirmParam();
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const command = resolveIdeasShortcut({
        key: event.key,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        repeat: event.repeat,
        typing: isTypingTarget(event.target),
        drawerOpen: ideas.drawerOpen,
        modalOpen: isInsideBlockingModal(event.target),
      });
      if (!command) {
        return;
      }
      // The calendar owns arrows/Enter and the review has its own rows; list
      // actions would target an invisible cursor, so only capture, search and
      // Escape reach the page there.
      // Review hides the search box; "/" has nothing to focus there.
      if (ideas.view === "review" && command === "search") {
        return;
      }
      if (
        (ideas.view === "calendar" || ideas.view === "review") &&
        (command === "next" ||
          command === "previous" ||
          command === "toggle" ||
          command === "edit" ||
          command === "trash")
      ) {
        return;
      }
      switch (command) {
        case "capture":
          event.preventDefault();
          quickRef.current?.focus();
          break;
        case "search":
          event.preventDefault();
          searchRef.current?.focus();
          break;
        case "next":
          event.preventDefault();
          ideas.moveCursor(1);
          break;
        case "previous":
          event.preventDefault();
          ideas.moveCursor(-1);
          break;
        case "toggle":
          event.preventDefault();
          if (ideas.cursorId) {
            toggleRef.current(ideas.cursorId);
          }
          break;
        case "edit":
          if (ideas.cursorId) {
            event.preventDefault();
            ideas.openDrawer(ideas.cursorId);
          }
          break;
        case "trash":
          if (ideas.cursorId) {
            event.preventDefault();
            void ideas.trashCursor();
          }
          break;
        case "escape":
          event.preventDefault();
          if (ideas.query) {
            ideas.setQuery("");
          } else {
            ideas.setCursor(null);
          }
          break;
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [ideas]);

  const submitQuickAdd = (): void => {
    const value = quickTitle;
    void ideas
      .quickAdd(value, { dueDate: quickDate ?? undefined })
      .then((created) => {
        if (created) {
          setQuickTitle("");
          setQuickDate(null);
          quickRef.current?.focus();
        }
      });
  };

  const emptyScoped = ideas.scoped.length === 0;
  const showSearchEmpty = emptyScoped && ideas.query.trim().length > 0;
  const drawerIdea = ideas.drawerIdea;
  const drawerSaving =
    drawerIdea !== null &&
    ideas.action === "save" &&
    ideas.actionId === drawerIdea.id;

  return (
    <div className="page ideas-page" data-testid="ideas-page-root">
      {/* The shell top bar already shows the section title; keep the outline. */}
      <h2 className="sr-only">{t("ideas.title")}</h2>

      <div className="ideas-toolbar">
        <div
          className="tabs-list ideas-tabs"
          role="tablist"
          aria-label={t("ideas.views")}
        >
          {IDEAS_VIEWS.map((view) => (
            <button
              key={view}
              type="button"
              role="tab"
              aria-selected={ideas.view === view}
              aria-controls="ideas-list"
              tabIndex={ideas.view === view ? 0 : -1}
              onClick={() => {
                if (view !== "calendar") {
                  setQuickDate(null);
                }
                ideas.setView(view);
              }}
              onKeyDown={(event) => {
                const tabs = Array.from(
                  event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                    '[role="tab"]',
                  ) ?? [],
                );
                const nextIndex = rovingTabIndex(
                  event.key,
                  tabs.indexOf(event.currentTarget),
                  tabs.length,
                );
                if (nextIndex === null) {
                  return;
                }
                event.preventDefault();
                const nextView = IDEAS_VIEWS[nextIndex] ?? "focus";
                if (nextView !== "calendar") {
                  setQuickDate(null);
                }
                ideas.setView(nextView);
                tabs[nextIndex]?.focus();
              }}
            >
              {t(`ideas.view.${view}` as MessageKey)}
            </button>
          ))}
        </div>

        <label className="ideas-scope">
          <span className="sr-only">{t("ideas.scope")}</span>
          <Select
            data-testid="ideas-scope-select"
            value={ideas.scope}
            onChange={(event) =>
              ideas.setScope(event.target.value as IdeaScope)
            }
          >
            <option value="all">{t("ideas.scope.all")}</option>
            <option value="project" disabled={!projects.selectedId}>
              {t("ideas.scope.project")}
            </option>
          </Select>
        </label>

        {/* Search, counts and truncation describe the list, not the review. */}
        {ideas.view === "review" ? null : (
        <div className="ideas-search">
          <label className="sr-only" htmlFor="ideas-search">
            {t("ideas.searchLabel")}
          </label>
          <input
            id="ideas-search"
            ref={searchRef}
            className="input"
            type="search"
            data-testid="ideas-search-input"
            placeholder={t("ideas.searchPlaceholder")}
            value={ideas.query}
            onChange={(event) => ideas.setQuery(event.target.value)}
          />
          {ideas.query ? (
            <Button variant="link" onClick={() => ideas.setQuery("")}>
              {t("ideas.searchClear")}
            </Button>
          ) : null}
        </div>

        )}

        {ideas.view === "review" ? null : (
        <span className="idea-counts">
          <span className="idea-open-count">
            {t("ideas.openCount", { count: ideas.openCount })}
          </span>
          {ideas.dueTodayCount > 0 ? (
            <span className="idea-open-count is-today">
              {t("ideas.dueTodayCount", { count: ideas.dueTodayCount })}
            </span>
          ) : null}
        </span>
        )}
      </div>

      <form
        className="ideas-quick-add"
        data-testid="ideas-quick-add"
        onSubmit={(event) => {
          event.preventDefault();
          submitQuickAdd();
        }}
      >
        <label className="sr-only" htmlFor="ideas-quick-add">
          {t("ideas.quickAddLabel")}
        </label>
        {quickDate ? (
          <span className="idea-chip idea-quick-date">
            {t("ideas.calendar.quickDate", {
              date: formatCalendarDate(quickDate, locale, "short"),
            })}
            <button
              type="button"
              className="idea-quick-date-clear"
              aria-label={t("ideas.calendar.quickDateClear")}
              onClick={() => setQuickDate(null)}
            >
              ×
            </button>
          </span>
        ) : null}
        <input
          id="ideas-quick-add"
          ref={quickRef}
          className="input"
          placeholder={t("ideas.quickAddPlaceholder")}
          title={t("ideas.quickAddHint")}
          data-testid="ideas-quick-add-input"
          value={quickTitle}
          onChange={(event) => setQuickTitle(event.target.value)}
        />
        <Button
          type="submit"
          data-testid="ideas-quick-add-submit"
          variant="primary"
          loading={ideas.quickAddBusy}
          disabled={!quickTitle.trim()}
        >
          {t("ideas.quickAddSubmit")}
        </Button>
      </form>

      <div
        id="ideas-list"
        role="tabpanel"
        data-testid="ideas-list"
        aria-label={t(`ideas.view.${ideas.view}` as MessageKey)}
      >
        {ideas.error ? (
          <Notice
            variant="error"
            action={
              <Button variant="link" onClick={() => void ideas.refresh()}>
                {t("actions.retry")}
              </Button>
            }
          >
            <span>{ideas.error}</span>
          </Notice>
        ) : null}
        {!ideas.loaded ? (
          ideas.error ? null : <Loading label={t("ideas.loading")} />
        ) : ideas.view === "review" ? (
          <IdeasReviewPanel
            ideas={ideas}
            fetchReview={reviewSource}
            projectId={ideas.scope === "project" ? ideas.projectId : null}
            now={now}
            projectNames={projectNames}
          />
        ) : ideas.view === "calendar" ? (
          <IdeasCalendar
            ideas={ideas.scoped}
            now={now}
            exportSource={calendarExportSource}
            onCreateForDay={(key) => {
              setQuickDate(key);
              quickRef.current?.focus();
            }}
            onOpenIdea={(ideaId) => ideas.openDrawer(ideaId)}
            onReschedule={(ideaId, patch) => ideas.save(ideaId, patch)}
          />
        ) : emptyScoped ? (
          showSearchEmpty ? (
            <EmptyState
              title={t("ideas.noMatches")}
              hint={t("ideas.noMatchesHint")}
              action={
                <Button variant="link" onClick={() => ideas.setQuery("")}>
                  {t("ideas.searchClear")}
                </Button>
              }
            />
          ) : (
            <EmptyState
              title={
                ideas.scope === "project"
                  ? t("ideas.emptyProject")
                  : t("ideas.empty")
              }
              hint={t("ideas.subtitle")}
            />
          )
        ) : ideas.view === "focus" ? (
          <div className="idea-groups">
            {ideas.groups.map((group) => {
              const collapsible = group.key === "done" && !ideas.query.trim();
              const collapsed = collapsible && !ideas.showDone;
              return (
                <section className="idea-group" key={group.key}>
                  <h3 className="idea-group-header">
                    {collapsible ? (
                      <button
                        type="button"
                        className="idea-group-toggle"
                        aria-expanded={!collapsed}
                        onClick={() => ideas.setShowDone(!ideas.showDone)}
                      >
                        {t(groupKeys[group.key])}
                        <span className="idea-group-count">
                          ({group.ideas.length})
                        </span>
                        <span aria-hidden="true">
                          {collapsed ? "▸" : "▾"}
                        </span>
                      </button>
                    ) : (
                      <>
                        {t(groupKeys[group.key])}
                        <span className="idea-group-count">
                          ({group.ideas.length})
                        </span>
                      </>
                    )}
                  </h3>
                  {collapsed ? null : (
                    <ul className="idea-list" data-testid="ideas-group-list">
                      {group.ideas.map((idea) => (
                        <IdeaRow
                          key={idea.id}
                          idea={idea}
                          now={now}
                          locale={locale}
                          projectName={projectNames.get(idea.projectId)}
                          cursor={idea.id === ideas.cursorId}
                          justDone={idea.id === justDoneId}
                          busy={
                            ideas.actionId === idea.id &&
                            ideas.action !== null
                          }
                          onOpen={() => ideas.openDrawer(idea.id)}
                          onToggle={() => toggleIdea(idea.id)}
                          onOpenNotes={() => openNotes(ideaNotesContext(idea.id))}
                        />
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
        ) : (
          <ul className="idea-list idea-list-all" data-testid="ideas-all-list">
            {ideas.visible.map((idea) => (
              <IdeaRow
                key={idea.id}
                idea={idea}
                now={now}
                locale={locale}
                projectName={projectNames.get(idea.projectId)}
                cursor={idea.id === ideas.cursorId}
                justDone={idea.id === justDoneId}
                busy={ideas.actionId === idea.id && ideas.action !== null}
                onOpen={() => ideas.openDrawer(idea.id)}
                onToggle={() => toggleIdea(idea.id)}
                onOpenNotes={() => openNotes(ideaNotesContext(idea.id))}
              />
            ))}
          </ul>
        )}
      </div>

      {ideas.truncated && ideas.view !== "review" ? (
        <Notice variant="warning">
          <span>
            {t("ideas.truncated", {
              loaded: ideas.items.length,
              total: ideas.total ?? ideas.items.length,
            })}
          </span>
        </Notice>
      ) : null}

      {/* The review renders its own problem rows from the review response. */}
      {ideas.problems.length > 0 && ideas.view !== "review" ? (
        <Notice variant="warning">
          <details className="idea-problems-details" data-testid="ideas-problems">
            <summary>
              <strong>{t("ideas.problemTitle")}</strong>{" "}
              <span className="muted small">({ideas.problems.length})</span>
            </summary>
            <p className="muted small">{t("ideas.problemHint")}</p>
            <ul className="idea-problems">
              {ideas.problems.map((problem) => (
                <li key={problem.path}>
                  <code>{problem.path}</code>
                  <span className="muted small">
                    {" "}
                    · {problem.reason}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        </Notice>
      ) : null}

      {drawerIdea ? (
        <IdeaDrawer
          key={drawerIdea.id}
          idea={drawerIdea}
          projects={projectOptions(projects.items)}
          saving={drawerSaving}
          error={ideas.actionError}
          onSave={(patch) => ideas.save(drawerIdea.id, patch)}
          onSnooze={
            ideas.canSnooze
              ? (until) => ideas.snooze(drawerIdea.id, until)
              : undefined
          }
          onTrash={() => void ideas.trash(drawerIdea.id)}
          onClose={closeDrawer}
          onOpenNotes={() => openNotes(ideaNotesContext(drawerIdea.id))}
        />
      ) : null}
      {doneConfirm ? (
        <ConfirmDialog
          open
          title={t("ideas.doneConfirm.title")}
          confirmLabel={t("ideas.doneConfirm.confirm")}
          cancelLabel={t("common.cancel")}
          testId="ideas-done-confirm"
          confirmTestId="ideas-done-confirm-btn"
          onConfirm={confirmDone}
          onCancel={clearConfirmParam}
        >
          <p>{t("ideas.doneConfirm.body", { title: doneConfirm.title })}</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
});
