/** What the notes list is anchored to; `global` means no anchor. */
export type NotesContextKind = "idea" | "project" | "record" | "global";

export interface NotesContext {
  kind: NotesContextKind;
  id?: string;
}

export interface ParsedNotesContext {
  context: NotesContext;
  /** `memo:<id>` selects that memo in the global context. */
  memoId?: string;
}

const ANCHORED = new Set(["idea", "project", "record"]);

/**
 * Maps a context string from the notes window inbox (`idea:idea-…`,
 * `memo:memo-…`, `record:<kind>-…`, `project:<id>`). Unknown or empty
 * strings return null and are ignored.
 */
export function parseNotesContext(raw: string): ParsedNotesContext | null {
  const separator = raw.indexOf(":");
  if (separator <= 0) return null;
  const kind = raw.slice(0, separator);
  const id = raw.slice(separator + 1).trim();
  if (!id) return null;
  if (kind === "memo") return { context: { kind: "global" }, memoId: id };
  if (ANCHORED.has(kind)) {
    return { context: { kind: kind as Exclude<NotesContextKind, "global">, id } };
  }
  return null;
}
