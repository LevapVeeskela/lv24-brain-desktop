import type { Memo } from "@/entities/memo";
import type { MessageKey, MessageParams } from "@/shared/i18n";
import type { NotesFilter, NotesStatus } from "../model/NotesStore";
import type { NotesContext } from "../model/context";

type Translate = (key: MessageKey, params?: MessageParams) => string;

export const STATUS_LABEL: Record<NotesStatus, MessageKey> = {
  idle: "notes.status.idle",
  dirty: "notes.status.dirty",
  saving: "notes.status.saving",
  saved: "notes.status.saved",
  conflict: "notes.status.conflict",
  error: "notes.status.error",
};

export function filterLabel(filter: NotesFilter, context: NotesContext, t: Translate): string {
  switch (filter) {
    case "context":
      return t(context.kind === "record" ? "notes.filter.contextRecord" : "notes.filter.contextIdea");
    case "project":
      return t("notes.filter.project");
    case "pinned":
      return t("notes.filter.pinned");
    case "trash":
      return t("notes.filter.trash");
    default:
      return t("notes.filter.all");
  }
}

export function contextLabel(context: NotesContext, title: string | null, t: Translate): string {
  switch (context.kind) {
    case "idea":
      return title ? t("notes.contextIdea", { title }) : t("notes.contextIdeaUnknown");
    case "record":
      return t("notes.contextRecord", { id: context.id ?? "" });
    case "project":
      return t("notes.contextProject", { id: context.id ?? "" });
    default:
      return t("notes.contextGlobal");
  }
}

export function memoTitle(memo: Memo, t: Translate): string {
  return memo.effectiveTitle.trim() || t("notes.untitled");
}

export function authorLabel(memo: Memo, t: Translate): string {
  return t(memo.author === "agent" ? "notes.author.agent" : "notes.author.human");
}

/** `via desktop app`, `via MCP`; technical source names stay untranslated. */
export function sourceLabel(memo: Memo, t: Translate): string {
  const source = memo.source === "desktop" ? t("notes.source.desktop") : memo.source.toUpperCase();
  return t("notes.source", { source });
}
