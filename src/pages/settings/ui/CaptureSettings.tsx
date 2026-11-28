import { observer } from "mobx-react-lite";
import { useEffect, useState, type FormEvent } from "react";
import { useI18n, type MessageKey } from "@/shared/i18n";
import { Button } from "@/shared/ui/Button";
import { Card } from "@/shared/ui/Card";
import { Field } from "@/shared/ui/Field";
import { Input } from "@/shared/ui/Input";
import { Loading } from "@/shared/ui/Loading";
import { Notice } from "@/shared/ui/Notice";
import type { CaptureErrorCode } from "../api/captureSettingsApi";
import { CaptureSettingsStore } from "../model/CaptureSettingsStore";

const ERROR_KEYS: Record<CaptureErrorCode, MessageKey> = {
  empty: "captureSettings.error.empty",
  invalid: "captureSettings.error.invalid",
  modifier: "captureSettings.error.modifier",
  conflict: "captureSettings.error.conflict",
};

const SHORTCUT_ID = "capture-shortcut";

/** Settings card of the global quick-capture hotkey (K2); off by default. */
export const CaptureSettings = observer(function CaptureSettings({
  store: provided,
}: {
  store?: CaptureSettingsStore;
}) {
  const { t } = useI18n();
  const [fallback] = useState(() => provided ?? new CaptureSettingsStore());
  const store = provided ?? fallback;
  const status = store.status;

  useEffect(() => {
    if (!store.status) {
      void store.load();
    }
  }, [store]);

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void store.applyShortcut();
  };

  // A refused Apply re-registers the previous shortcut: say that it still works.
  const keptPrevious = store.error === "conflict" && status?.enabled === true;
  const error = !store.error
    ? undefined
    : keptPrevious
      ? t("captureSettings.error.conflictKept", {
          shortcut: store.errorShortcut,
          current: status.shortcut,
        })
      : t(ERROR_KEYS[store.error], { shortcut: store.errorShortcut });

  return (
    <Card id="settings-capture" data-testid="capture-settings-card">
      <div className="card-header">
        <div>
          <h3>{t("captureSettings.title")}</h3>
          <p className="muted small">{t("captureSettings.subtitle")}</p>
        </div>
      </div>

      {store.loadError ? (
        <Notice variant="error">
          <span>{t("captureSettings.loadFailed", { error: store.loadError })}</span>
        </Notice>
      ) : null}

      {!status ? (
        store.loadError ? null : <Loading label={t("captureSettings.loading")} />
      ) : (
        <>
          <label className="toggle">
            <input
              type="checkbox"
              data-testid="capture-settings-toggle"
              checked={status.enabled}
              disabled={store.saving}
              onChange={(event) => void store.setEnabled(event.target.checked)}
            />
            <span>
              <strong>{t("captureSettings.enabled")}</strong>
              <small>{t("captureSettings.enabledHint")}</small>
            </span>
          </label>

          <form onSubmit={onSubmit}>
            <Field
              id={SHORTCUT_ID}
              label={t("captureSettings.shortcut")}
              hint={t("captureSettings.shortcutHint")}
              error={error}
            >
              <Input
                id={SHORTCUT_ID}
                data-testid="capture-settings-shortcut-input"
                autoComplete="off"
                spellCheck={false}
                maxLength={64}
                value={store.draft}
                disabled={store.saving}
                aria-invalid={store.error !== null}
                aria-describedby={`${SHORTCUT_ID}-hint${error ? ` ${SHORTCUT_ID}-error` : ""}`}
                onChange={(event) => store.setDraft(event.target.value)}
              />
            </Field>
            <div className="form-actions">
              <Button
                type="submit"
                variant="secondary"
                data-testid="capture-settings-apply-btn"
                disabled={store.saving || !store.dirty}
                aria-busy={store.saving}
              >
                {t("captureSettings.apply")}
              </Button>
            </div>
          </form>

          {status.enabled ? (
            <p className="muted small" data-testid="capture-settings-active">
              {t("captureSettings.active", { shortcut: status.shortcut })}
            </p>
          ) : null}
        </>
      )}
    </Card>
  );
});
