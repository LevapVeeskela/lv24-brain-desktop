import { ideaNotesContext, projectNotesContext } from "@/entities/memo";
import type { MessageKey } from "@/shared/i18n";

/** A palette command that opens the Notes window instead of navigating. */
export interface PaletteNotesCommand {
  id: "notes-open" | "notes-idea";
  label: string;
  keywords: string[];
  notes: { context?: string };
}

export interface NotesCommandInput {
  t: (key: MessageKey) => string;
  pathname: string;
  /** Id of the idea open in the Ideas drawer, if any. */
  ideaDrawerId: string | null;
  selectedProjectId: string | null;
}

const NOTE_KEYWORDS = ["notes", "memo", "note", "scratchpad"];

function routeProjectId(pathname: string): string | null {
  const [section, id] = pathname.split("/").filter(Boolean);
  if (section !== "projects" || !id) return null;
  try {
    return decodeURIComponent(id);
  } catch {
    return null;
  }
}

/**
 * One notes command. While an idea drawer is open on the Ideas page it is the
 * specific "Notes for this idea"; otherwise "Open notes" takes the project of
 * the route or the selection, else no context. Two commands with the same
 * context would only duplicate each other.
 */
export function notesCommands({
  t,
  pathname,
  ideaDrawerId,
  selectedProjectId,
}: NotesCommandInput): PaletteNotesCommand[] {
  const onIdeas = pathname === "/ideas" || pathname.startsWith("/ideas/");
  const idea = onIdeas ? ideaNotesContext(ideaDrawerId) : undefined;
  if (idea) {
    return [
      {
        id: "notes-idea",
        label: t("palette.notesForIdea"),
        keywords: NOTE_KEYWORDS,
        notes: { context: idea },
      },
    ];
  }
  const project =
    projectNotesContext(routeProjectId(pathname)) ??
    projectNotesContext(selectedProjectId);
  return [
    {
      id: "notes-open",
      label: t("palette.openNotes"),
      keywords: NOTE_KEYWORDS,
      notes: { context: project },
    },
  ];
}
