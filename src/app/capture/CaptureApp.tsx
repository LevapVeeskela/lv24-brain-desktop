import { useState } from "react";
import { CapturePage, CaptureStore, captureApi } from "@/pages/capture";
import { I18nProvider, useStoredLocale } from "@/shared/i18n";

/**
 * Entry of the `capture` window. Like the notes window it never builds the
 * RootStore (the shared stores call Tauri `listen()`, and this window has no
 * event permission) and it needs no router: it is one input.
 */
export function CaptureApp() {
  const [locale, changeLocale] = useStoredLocale();
  const [store] = useState(() => new CaptureStore({ api: captureApi }));

  return (
    <I18nProvider locale={locale} onLocaleChange={changeLocale}>
      <CapturePage store={store} />
    </I18nProvider>
  );
}
