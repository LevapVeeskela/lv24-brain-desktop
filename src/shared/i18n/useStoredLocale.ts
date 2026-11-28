import { useCallback, useEffect, useState } from "react";
import {
  LOCALE_STORAGE_KEY,
  detectLocale,
  persistLocale,
  type Locale,
} from "./index";

/**
 * Locale for a secondary window that has no SettingsStore: read from the
 * storage the main window writes; a change there arrives as a DOM `storage`
 * event.
 */
export function useStoredLocale(): [Locale, (next: Locale) => void] {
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

  return [locale, changeLocale];
}
