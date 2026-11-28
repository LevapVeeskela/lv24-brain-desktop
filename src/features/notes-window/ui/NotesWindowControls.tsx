import { useEffect, useState } from "react";
import { useI18n } from "@/shared/i18n";
import { Button } from "@/shared/ui/Button";
import type { NotesWindowApi } from "../api/notesWindowApi";

/** Pin (always on top) and hide for the notes window header. */
export function NotesWindowControls({ api }: { api: NotesWindowApi }) {
  const { t } = useI18n();
  const [pinned, setPinned] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    api.isAlwaysOnTop().then(
      (value) => {
        if (active) setPinned(value);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [api]);

  const togglePin = async (): Promise<void> => {
    setBusy(true);
    try {
      setPinned(await api.setAlwaysOnTop(!pinned));
    } catch (cause) {
      console.warn("notes window pin failed", cause);
    } finally {
      setBusy(false);
    }
  };

  const hide = (): void => {
    api.hide().catch((cause: unknown) => {
      console.warn("notes window hide failed", cause);
    });
  };

  return (
    <div
      className="notes-window-controls"
      role="toolbar"
      aria-label={t("notesWindow.controls")}
    >
      <Button
        variant="ghost"
        aria-pressed={pinned}
        disabled={busy}
        onClick={() => void togglePin()}
        data-testid="notes-window-pin"
      >
        {t("notesWindow.pin")}
      </Button>
      <Button variant="ghost" onClick={hide} data-testid="notes-window-hide">
        {t("notesWindow.hide")}
      </Button>
    </div>
  );
}
