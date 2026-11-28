import { getCurrentWindow } from "@tauri-apps/api/window";
import { tauriInvoke } from "@/shared/api/tauri";

/**
 * Commands of the notes window. It has no event permission, so the context it
 * should show is pulled once with `notes_window_take_context`.
 */
export interface NotesWindowApi {
  takeContext(): Promise<string | null>;
  setAlwaysOnTop(on: boolean): Promise<boolean>;
  isAlwaysOnTop(): Promise<boolean>;
  hide(): Promise<void>;
}

export const notesWindowApi: NotesWindowApi = {
  takeContext: async () =>
    (await tauriInvoke<string | null>("notes_window_take_context")) ?? null,
  setAlwaysOnTop: (on) =>
    tauriInvoke<boolean>("notes_window_set_always_on_top", { on }),
  isAlwaysOnTop: () => getCurrentWindow().isAlwaysOnTop(),
  hide: () => tauriInvoke<void>("notes_window_hide"),
};
