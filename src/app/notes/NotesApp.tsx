import { useCallback, useEffect, useState } from "react";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";
import { notesContextInbox, notesWindowApi } from "@/features/notes-window";
import {
  I18nProvider,
  LOCALE_STORAGE_KEY,
  detectLocale,
  persistLocale,
  type Locale,
} from "@/shared/i18n";
import { FeedbackProvider } from "@/shared/ui/Feedback";
import { NotesShell } from "./NotesShell";

/**
 * Lightweight entry of the `notes` window. It never builds the RootStore: the
 * shared stores call Tauri `listen()`, and this window has no event
 * permission. The locale comes from the same storage the main window writes;
 * a change there arrives as a DOM `storage` event.
 */
export function NotesApp() {
  const [locale, setLocale] = useState<Locale>(() => detectLocale());

  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (event.key === LOCALE_STORAGE_KEY) {
        setLocale(detectLocale());
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const changeLocale = useCallback((next: Locale) => {
    persistLocale(next);
    setLocale(next);
  }, []);

  return (
    <I18nProvider locale={locale} onLocaleChange={changeLocale}>
      <FeedbackProvider>
        <HashRouter>
          <Routes>
            <Route path="notes" element={<NotesShell api={notesWindowApi} inbox={notesContextInbox} />} />
            <Route path="*" element={<Navigate to="/notes" replace />} />
          </Routes>
        </HashRouter>
      </FeedbackProvider>
    </I18nProvider>
  );
}
