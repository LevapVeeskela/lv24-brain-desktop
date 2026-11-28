import { useEffect, useState } from "react";
import { useI18n } from "@/shared/i18n";
import { Button } from "@/shared/ui/Button";
import type { NotesWindowApi } from "../api/notesWindowApi";

function PinIcon() {
  return (
    <svg className="notes-window-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M9 3h6l-1 6 3 3H7l3-3-1-6zM12 12v9" />
    </svg>
  );
}

function HideIcon() {
  return (
    <svg className="notes-window-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M5 12h14" />
    </svg>
  );
}

/**
 * Pin (always on top) and hide for the notes window header. In very narrow
 * windows (200 % zoom) the labels are visually hidden and the icons remain;
 * the label stays the accessible name and the tooltip.
 */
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
        title={t("notesWindow.pin")}
      >
        <PinIcon />
        <span className="notes-window-label">{t("notesWindow.pin")}</span>
      </Button>
      <Button
        variant="ghost"
        onClick={hide}
        data-testid="notes-window-hide"
        title={t("notesWindow.hide")}
      >
        <HideIcon />
        <span className="notes-window-label">{t("notesWindow.hide")}</span>
      </Button>
    </div>
  );
}
