// The context builders live in entities/memo; re-exported for callers here.
export {
  ideaNotesContext,
  isValidNotesContext,
  projectNotesContext,
  recordNotesContext,
} from "@/entities/memo";
export { openNotes, type OpenNotesResult } from "./model/openNotes";
export { useOpenNotes } from "./model/useOpenNotes";
export { NotesIcon } from "./ui/NotesIcon";
