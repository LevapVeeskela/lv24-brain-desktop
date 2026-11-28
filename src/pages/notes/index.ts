export { NotesPage, type NotesPageWindow } from "./ui/NotesPage";
export {
  NOTES_AUTOSAVE_MS,
  NOTES_UNDO_MS,
  NotesStore,
  type NotesIdeaLookup,
  type NotesStoreDeps,
} from "./model/NotesStore";
export { flushOnUnload, type UnloadTarget } from "./model/flushOnUnload";
export { parseNotesContext, type NotesContext } from "./model/context";
