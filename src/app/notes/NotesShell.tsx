import { useEffect, useState } from "react";
import {
  NotesWindowControls,
  startContextPull,
  type ContextInbox,
  type NotesWindowApi,
} from "@/features/notes-window";
import { useI18n } from "@/shared/i18n";

/**
 * Chrome of the notes window: header controls and the body. The notes UI
 * (Task 19) replaces the placeholder and receives `context`.
 */
export function NotesShell({
  api,
  inbox,
}: {
  api: NotesWindowApi;
  inbox: ContextInbox;
}) {
  const { t } = useI18n();
  const [context, setContext] = useState<string | null>(null);

  useEffect(
    () => startContextPull(inbox, setContext, { window, document }),
    [inbox],
  );

  return (
    <div
      className="notes-shell"
      data-testid="notes-shell-root"
      data-context={context ?? undefined}
    >
      <header className="notes-shell-header">
        <NotesWindowControls api={api} />
      </header>
      <main className="notes-shell-body" data-testid="notes-shell-body">
        <h1 className="notes-shell-placeholder">{t("notesWindow.placeholder")}</h1>
      </main>
    </div>
  );
}
