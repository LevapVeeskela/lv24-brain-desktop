import { isValidNotesContext } from "@/entities/memo";
import { notesWindowOpen } from "@/shared/api/window";

export type OpenNotesResult =
  | { ok: true }
  | { ok: false; reason: "invalid-context" | "failed" };

/**
 * Opens (or focuses) the Notes window, optionally scoped to a context. Never
 * throws: an invalid context is refused before the call, and a failed invoke
 * comes back as a result the caller can report.
 */
export async function openNotes(
  context?: string,
  invoke: (context?: string) => Promise<void> = notesWindowOpen,
): Promise<OpenNotesResult> {
  if (context !== undefined && !isValidNotesContext(context)) {
    return { ok: false, reason: "invalid-context" };
  }
  try {
    await invoke(context);
    return { ok: true };
  } catch {
    return { ok: false, reason: "failed" };
  }
}
