import { notesWindowApi } from "../api/notesWindowApi";
import { ContextInbox } from "./contextPull";

/** One inbox per notes webview; it outlives NotesShell remounts. */
export const notesContextInbox = new ContextInbox(() =>
  notesWindowApi.takeContext(),
);
