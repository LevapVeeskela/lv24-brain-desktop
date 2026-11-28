import { ideaNotesContext, projectNotesContext } from "@/features/open-notes";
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
 * "Open notes" takes the context of the current page: the open idea, else the
 * project of the route or the selection, else none. "Notes for this idea" is
 * offered only while an idea drawer is open on the Ideas page.
 */
export function notesCommands({
  t,
  pathname,
  ideaDrawerId,
  selectedProjectId,
}: NotesCommandInput): PaletteNotesCommand[] {
  const onIdeas = pathname === "/ideas" || pathname.startsWith("/ideas/");
  const idea = onIdeas ? ideaNotesContext(ideaDrawerId) : undefined;
  const project =
    projectNotesContext(routeProjectId(pathname)) ??
    projectNotesContext(selectedProjectId);
  const commands: PaletteNotesCommand[] = [
    {
      id: "notes-open",
      label: t("palette.openNotes"),
      keywords: NOTE_KEYWORDS,
      notes: { context: idea ?? project },
    },
  ];
  if (idea) {
    commands.push({
      id: "notes-idea",
      label: t("palette.notesForIdea"),
      keywords: NOTE_KEYWORDS,
      notes: { context: idea },
    });
  }
  return commands;
}
