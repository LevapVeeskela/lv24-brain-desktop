export type NotesKeyAction = "save" | "hide";

export interface NotesKeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
}

/** Ctrl+Enter (Cmd+Enter on macOS) saves now; Esc hides the window. */
export function notesKeyAction(event: NotesKeyLike): NotesKeyAction | null {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) return "save";
  if (event.key === "Escape") return "hide";
  return null;
}

/**
 * Esc: flush the pending text first, then hide. A failed flush still hides:
 * the window is only hidden, so the draft and its error state stay in memory.
 */
export async function hideAfterFlush(
  store: { flush(): Promise<void> },
  windowApi: { hide(): Promise<void> },
): Promise<void> {
  try {
    await store.flush();
  } catch {
    // The store keeps the draft and shows the error when the window returns.
  }
  await windowApi.hide();
}
