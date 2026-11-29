import { observer } from "mobx-react-lite";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { useI18n, type MessageKey } from "@/shared/i18n";
import { CAPTURE_TITLE_MAX, type CapturePhase, type CaptureStore } from "../model/CaptureStore";
import "./capture.css";

const STATUS_KEYS: Record<CapturePhase, MessageKey> = {
  idle: "capture.hint",
  saving: "capture.saving",
  captured: "capture.captured",
  error: "capture.failed",
};

const STATUS_ID = "capture-status";

/** The 480×64 frameless quick-capture bar. */
export const CapturePage = observer(function CapturePage({
  store,
}: {
  store: CaptureStore;
}) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // Every hotkey press shows and focuses the window: put the caret back.
    const onFocus = (): void => {
      store.reveal();
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [store]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    const composing = event.nativeEvent.isComposing || event.keyCode === 229;
    if (store.handleKey({ key: event.key, composing })) {
      event.preventDefault();
    }
  };

  return (
    <main
      className={`capture-page capture-page--${store.phase}`}
      data-testid="capture-page-root"
    >
      <label className="sr-only" htmlFor="capture-input">
        {t("capture.label")}
      </label>
      <input
        ref={input}
        id="capture-input"
        className="capture-input"
        data-testid="capture-input"
        type="text"
        autoFocus
        autoComplete="off"
        spellCheck
        maxLength={CAPTURE_TITLE_MAX}
        placeholder={t("capture.placeholder")}
        value={store.text}
        readOnly={store.phase === "saving"}
        aria-invalid={store.phase === "error"}
        aria-describedby={STATUS_ID}
        onChange={(event) => store.setText(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <p
        id={STATUS_ID}
        className="capture-status"
        data-testid="capture-status"
        role="status"
        aria-live="polite"
      >
        <span>{t(STATUS_KEYS[store.phase])}</span>
        {/* The engine parses the date on save; the desktop has no parser of
            its own, so this is a static hint, not a live preview. */}
        {store.phase === "idle" ? (
          <span className="capture-due-hint" data-testid="capture-due-hint">
            {t("capture.dueHint")}
          </span>
        ) : null}
      </p>
    </main>
  );
});
