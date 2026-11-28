import { tauriInvoke } from "@/shared/api/tauri";
import type { Locale } from "@/shared/i18n";
import type { UpdateInfo } from "../model/types";

export const settingsApi = {
  checkUpdate: () => tauriInvoke<UpdateInfo>("update_check"),
  installUpdate: () => tauriInvoke<void>("update_install"),
  secretNames: () => tauriInvoke<string[]>("engine_secrets"),
  /** Tells Rust the UI language, used for the reminder toast buttons. */
  setLocale: (locale: Locale) => tauriInvoke<void>("app_locale_set", { locale }),
};
