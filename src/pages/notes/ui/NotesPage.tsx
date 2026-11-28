import { useEffect, type KeyboardEvent } from "react";
import { observer } from "mobx-react-lite";
import { useI18n } from "@/shared/i18n";
import { Button } from "@/shared/ui/Button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { useFeedback } from "@/shared/ui/Feedback";
import { Input } from "@/shared/ui/Input";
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

  return (
    <div className="notes-page" data-testid="notes-page-root" onKeyDown={onKeyDown}>
      <div className="notes-toolbar">
        <p className="notes-context" data-testid="notes-context">
          {contextLabel(store.context, store.contextTitle, t)}
        </p>
        <div className="notes-filters" role="group" aria-label={t("notes.filters")}>
          {visibleFilters(store).map((filter) => (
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
        <div className="notes-toolbar-row">
          <Input
            type="search"
            className="notes-search"
            value={store.query}
            onChange={(event) => store.setQuery(event.target.value)}
            placeholder={t("notes.search")}
            aria-label={t("notes.search")}
            data-testid="notes-search"
          />
          <Button onClick={() => void store.newNote()} data-testid="notes-new">
            {t("notes.new")}
          </Button>
        </div>
        <NoteListSelect store={store} />
      </div>
      <div className="notes-layout">
        <NoteList store={store} />
        <NoteEditor store={store} />
      </div>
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
