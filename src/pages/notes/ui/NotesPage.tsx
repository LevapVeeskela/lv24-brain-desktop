import { useEffect, type KeyboardEvent, type ReactNode } from "react";
import { observer } from "mobx-react-lite";
import { useI18n } from "@/shared/i18n";
import { useMediaQuery } from "@/shared/lib/useMediaQuery";
import { Button } from "@/shared/ui/Button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { useFeedback } from "@/shared/ui/Feedback";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { hideAfterFlush, notesKeyAction } from "../model/keyboard";
import { NOTES_FILTERS, NOTES_UNDO_MS, type NotesFilter, type NotesStore } from "../model/NotesStore";
import { contextLabel, filterLabel, memoTitle } from "./labels";
import { NoteEditor } from "./NoteEditor";
import { NoteList, NoteListSelect } from "./NoteList";
import "./notes.css";

export interface NotesPageWindow {
  hide(): Promise<void>;
}

function visibleFilters(store: NotesStore): NotesFilter[] {
  return NOTES_FILTERS.filter((filter) => {
    if (filter === "context") return store.hasAnchor;
    if (filter === "project") return store.projectId !== null;
    return true;
  });
}

/** Trash goes to the global feedback channel with an 8 s Undo. */
function useTrashUndo(store: NotesStore): void {
  const { t, locale } = useI18n();
  const { notify, dismiss } = useFeedback();
  const trashed = store.lastTrashed;
  useEffect(() => {
    if (!trashed) return;
    const id = notify(
      t("notes.trashed", { title: memoTitle(trashed, t) }),
      "success",
      {
        label: t("notes.undo"),
        run: () => {
          if (store.lastTrashed?.id === trashed.id) void store.undoTrash();
        },
      },
      store.clearLastTrashed,
    );
    const timer = setTimeout(() => {
      dismiss(id);
      if (store.lastTrashed?.id === trashed.id) store.clearLastTrashed();
    }, NOTES_UNDO_MS);
    return () => {
      clearTimeout(timer);
      dismiss(id);
    };
    // `t` follows `locale`; listing it would re-post on every provider render.
  }, [trashed, store, notify, dismiss, locale]);
}

/** Height below which the note picker and the editor come first. */
export const NOTES_SHORT_QUERY = "(max-height: 420px)";

export type NotesSection = "find" | "pick" | "layout";

/**
 * DOM order of the page sections; it is also the visual and the Tab order.
 * Short windows (320×360, 200 % zoom) put the picker and the editor first and
 * the context, filters and search after them.
 */
export function notesSectionOrder(short: boolean): NotesSection[] {
  return short ? ["pick", "layout", "find"] : ["find", "pick", "layout"];
}

/** K1 notes widget: filters + search, the list (or a select when narrow) and the editor. */
export const NotesPage = observer(function NotesPage({
  store,
  windowApi,
}: {
  store: NotesStore;
  windowApi: NotesPageWindow;
}) {
  const { t } = useI18n();
  useTrashUndo(store);
  const short = useMediaQuery(NOTES_SHORT_QUERY);
  const filters = visibleFilters(store);
  const context = contextLabel(store.context, store.contextTitle, t);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const action = notesKeyAction(event);
    if (!action || event.defaultPrevented) return;
    if (action === "save") {
      event.preventDefault();
      void store.saveNow();
      return;
    }
    // The open confirm dialog handles its own Esc.
    if (store.personalConfirm) return;
    event.preventDefault();
    void hideAfterFlush(store, windowApi);
  };

  const find = (
    <div className="notes-toolbar" key="find">
        <p className="notes-context" data-testid="notes-context" title={context}>
          {context}
        </p>
        {store.pendingContext ? (
          <p className="notes-switch-pending" role="status" data-testid="notes-switch-pending">
            {t("notes.switchPending", { context: contextLabel(store.pendingContext, null, t) })}
          </p>
        ) : null}
        <div className="notes-filters" role="group" aria-label={t("notes.filters")}>
          {filters.map((filter) => (
            <Button
              key={filter}
              variant="ghost"
              aria-pressed={store.filter === filter}
              onClick={() => void store.setFilter(filter)}
              data-testid={`notes-filter-${filter}`}
            >
              {filterLabel(filter, store.context, t)}
            </Button>
          ))}
        </div>
        <div className="notes-toolbar-row notes-search-row">
          {/* Narrow windows: the filter buttons collapse into this select. */}
          <label className="notes-filter-select">
            <span className="sr-only">{t("notes.filters")}</span>
            <Select
              value={store.filter}
              onChange={(event) => void store.setFilter(event.target.value as NotesFilter)}
              data-testid="notes-filter-select"
            >
              {filters.map((filter) => (
                <option key={filter} value={filter}>
                  {filterLabel(filter, store.context, t)}
                </option>
              ))}
            </Select>
          </label>
          <Input
            type="search"
            className="notes-search"
            value={store.query}
            onChange={(event) => store.setQuery(event.target.value)}
            placeholder={t("notes.search")}
            aria-label={t("notes.search")}
            data-testid="notes-search"
          />
        </div>
    </div>
  );
  const sections: Record<NotesSection, ReactNode> = {
    find,
    pick: (
      <div className="notes-toolbar-row notes-pick-row" key="pick">
        <NoteListSelect store={store} />
        {/* The visible label hides in very narrow windows; aria-label keeps the name. */}
        <Button
          className="notes-new"
          onClick={() => void store.newNote()}
          title={t("notes.new")}
          aria-label={t("notes.new")}
          data-testid="notes-new"
        >
          <span className="notes-new-icon" aria-hidden="true">+</span>
          <span className="notes-new-label" aria-hidden="true">{t("notes.new")}</span>
        </Button>
      </div>
    ),
    layout: (
      <div className="notes-layout" key="layout">
        <NoteList store={store} />
        <NoteEditor store={store} />
      </div>
    ),
  };

  return (
    <div className="notes-page" data-testid="notes-page-root" onKeyDown={onKeyDown}>
      {notesSectionOrder(short).map((section) => sections[section])}
      <ConfirmDialog
        open={store.personalConfirm}
        title={t("notes.personal.title")}
        confirmLabel={t("notes.personal.confirm")}
        cancelLabel={t("notes.personal.cancel")}
        onConfirm={() => void store.confirmCreatePersonal()}
        onCancel={store.cancelCreatePersonal}
      >
        <p>{t("notes.personal.body")}</p>
      </ConfirmDialog>
    </div>
  );
});
