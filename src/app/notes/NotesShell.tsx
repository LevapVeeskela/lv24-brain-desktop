import { useEffect, useState } from "react";
import { getIdea } from "@/entities/ideas";
import { memoApi } from "@/entities/memo";
import {
  NotesWindowControls,
  startContextPull,
  type ContextInbox,
  type NotesWindowApi,
} from "@/features/notes-window";
import { NotesPage, NotesStore, flushOnUnload, type NotesIdeaLookup } from "@/pages/notes";
import { useI18n } from "@/shared/i18n";

/** The idea title for the context header: `GET /v1/ideas/{id}` only. */
const ideaLookup: NotesIdeaLookup = {
  get: async (id) => {
    const idea = await getIdea(id);
    return { title: idea.title, projectId: idea.projectId };
  },
};

function createNotesStore(): NotesStore {
  return new NotesStore({ source: memoApi, ideas: ideaLookup });
}

/**
 * Chrome of the notes window: header controls and the notes widget. The
 * store uses only `/v1/memos*`, `GET /v1/ideas/{id}` and no Tauri events.
 */
export function NotesShell({
  api,
  inbox,
  store: injected,
}: {
  api: NotesWindowApi;
  inbox: ContextInbox;
  store?: NotesStore;
}) {
  const { t } = useI18n();
  const [store] = useState(() => injected ?? createNotesStore());
  const [context, setContext] = useState<string | null>(null);

  useEffect(() => {
    void store.load();
    // Quit or reload: start saving debounced text (dispose flushes too).
    const stopUnloadFlush = flushOnUnload(store.flush, window);
    return () => {
      stopUnloadFlush();
      store.dispose();
    };
  }, [store]);

  useEffect(
    () =>
      startContextPull(
        inbox,
        (next, fresh) => {
          setContext(next);
          void store.applyContext(next, { fresh });
        },
        { window, document },
      ),
    [inbox, store],
  );

  return (
    <div
      className="notes-shell"
      data-testid="notes-shell-root"
      data-context={context ?? undefined}
    >
      <header className="notes-shell-header">
        <h1 className="notes-shell-title">{t("notesWindow.title")}</h1>
        <NotesWindowControls api={api} />
      </header>
      <main className="notes-shell-body" data-testid="notes-shell-body">
        <NotesPage store={store} windowApi={api} />
      </main>
    </div>
  );
}
