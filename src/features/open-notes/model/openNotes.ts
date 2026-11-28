import { notesWindowOpen } from "@/shared/api/window";

/** Mirrors `src-tauri/src/notes_window.rs` `validate_context`; keep in sync. */
const MAX_CONTEXT_LEN = 200;
const MAX_ID_LEN = 128;
const MAX_PROJECT_ID_LEN = 100;
const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const PROJECT_ID_PATTERN = /^[A-Za-z0-9._-]+$/;
const RECORD_KIND_PATTERN = /^[a-z]+$/;

function isRecordId(id: string): boolean {
  return id.length <= MAX_ID_LEN && ID_PATTERN.test(id);
}

function hasKindPrefix(id: string, kind: string): boolean {
  return id.startsWith(`${kind}-`) && id.length > kind.length + 1;
}

function isRecordShaped(id: string): boolean {
  const dash = id.indexOf("-");
  return (
    dash > 0 &&
    dash < id.length - 1 &&
    RECORD_KIND_PATTERN.test(id.slice(0, dash))
  );
}

function isProjectId(id: string): boolean {
  return (
    id.length <= MAX_PROJECT_ID_LEN &&
    !id.includes("..") &&
    PROJECT_ID_PATTERN.test(id)
  );
}

/** True for exactly the shapes the `notes_window_open` command accepts. */
export function isValidNotesContext(context: string): boolean {
  if (context.length > MAX_CONTEXT_LEN) return false;
  const colon = context.indexOf(":");
  if (colon < 0) return false;
  const kind = context.slice(0, colon);
  const id = context.slice(colon + 1);
  switch (kind) {
    case "idea":
    case "memo":
      return isRecordId(id) && hasKindPrefix(id, kind);
    case "record":
      return isRecordId(id) && isRecordShaped(id);
    case "project":
      return isProjectId(id);
    default:
      return false;
  }
}

function build(kind: string, id: string | null | undefined): string | undefined {
  if (!id) return undefined;
  const context = `${kind}:${id}`;
  return isValidNotesContext(context) ? context : undefined;
}

/** `idea:<id>`, or undefined when the id would be rejected. */
export function ideaNotesContext(id: string | null | undefined): string | undefined {
  return build("idea", id);
}

/** `project:<id>`, or undefined when the id would be rejected. */
export function projectNotesContext(id: string | null | undefined): string | undefined {
  return build("project", id);
}

/** `record:<id>` (ids look like `note-…`), or undefined when rejected. */
export function recordNotesContext(id: string | null | undefined): string | undefined {
  return build("record", id);
}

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
