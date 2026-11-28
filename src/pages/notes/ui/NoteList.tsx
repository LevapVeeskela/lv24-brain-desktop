import type { KeyboardEvent } from "react";
import { observer } from "mobx-react-lite";
import type { Memo } from "@/entities/memo";
import { useI18n } from "@/shared/i18n";
import { formatRelativeTime } from "@/shared/lib/format";
import { Badge } from "@/shared/ui/Badge";
import { Loading } from "@/shared/ui/Loading";
import { Notice } from "@/shared/ui/Notice";
import { Select } from "@/shared/ui/Select";
import type { NotesStore } from "../model/NotesStore";
import { authorLabel, memoTitle, sourceLabel } from "./labels";

const NEW_DRAFT_VALUE = "";

/** Focus the previous/next option; Enter or Space opens it. */
function onOptionKey(event: KeyboardEvent<HTMLLIElement>, open: () => void): void {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    open();
    return;
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  const sibling =
    event.key === "ArrowDown"
      ? event.currentTarget.nextElementSibling
      : event.currentTarget.previousElementSibling;
  if (sibling instanceof HTMLElement) sibling.focus();
}

function NoteOption({
  memo,
  selected,
  focusable,
  onOpen,
}: {
  memo: Memo;
  selected: boolean;
  /** The one option in the Tab order: the selected one, else the first. */
  focusable: boolean;
  onOpen: () => void;
}) {
  const { t, locale } = useI18n();
  const when = memo.updatedAt ?? memo.createdAt;
  return (
    <li
      role="option"
      aria-selected={selected}
      tabIndex={focusable ? 0 : -1}
      className="notes-item"
      data-testid="notes-item"
      onClick={onOpen}
      onKeyDown={(event) => onOptionKey(event, onOpen)}
    >
      <span className="notes-item-title">{memoTitle(memo, t)}</span>
      <span className="notes-item-meta">
        <Badge tone={memo.author === "agent" ? "info" : "neutral"}>{authorLabel(memo, t)}</Badge>
        {memo.pinned ? <Badge tone="success">{t("notes.pinnedBadge")}</Badge> : null}
        {when ? <time dateTime={when}>{formatRelativeTime(when, locale)}</time> : null}
        <span>{sourceLabel(memo, t)}</span>
      </span>
    </li>
  );
}

/** The side list (wide windows) with problem rows and empty states. */
export const NoteList = observer(function NoteList({ store }: { store: NotesStore }) {
  const { t } = useI18n();
  const open = (id: string) => () => void store.select(id);
  const anySelected = store.items.some((memo) => memo.id === store.selectedId);
  return (
    <div className="notes-list-pane">
      {store.problems.length > 0 ? (
        <Notice variant="warning">{t("notes.problemRows", { count: store.problems.length })}</Notice>
      ) : null}
      {store.listError ? (
        <Notice variant="error">{t("notes.loadFailed", { error: store.listError })}</Notice>
      ) : null}
      {store.loading && !store.loaded ? <Loading label={t("notes.loading")} /> : null}
      <ul role="listbox" aria-label={t("notes.list")} className="notes-list" data-testid="notes-list">
        {store.items.map((memo, index) => (
          <NoteOption
            key={memo.id}
            memo={memo}
            selected={memo.id === store.selectedId}
            focusable={memo.id === store.selectedId || (!anySelected && index === 0)}
            onOpen={open(memo.id)}
          />
        ))}
      </ul>
      {store.loaded && store.items.length === 0 ? (
        <p className="notes-empty muted" data-testid="notes-list-empty">
          {t(store.filter === "trash" ? "notes.emptyTrash" : "notes.empty")}
        </p>
      ) : null}
    </div>
  );
});

/** Narrow windows (< 560 px): the list collapses into this header select. */
export const NoteListSelect = observer(function NoteListSelect({ store }: { store: NotesStore }) {
  const { t } = useI18n();
  const selectedInList = store.items.some((memo) => memo.id === store.selectedId);
  return (
    <label className="notes-list-select">
      <span className="sr-only">{t("notes.listSelect")}</span>
      <Select
        value={selectedInList ? (store.selectedId ?? NEW_DRAFT_VALUE) : NEW_DRAFT_VALUE}
        onChange={(event) => {
          const id = event.target.value;
          void (id === NEW_DRAFT_VALUE ? store.newNote() : store.select(id));
        }}
        data-testid="notes-list-select"
      >
        <option value={NEW_DRAFT_VALUE}>{store.selectedId && !selectedInList ? memoTitleOrUntitled(store, t) : t("notes.newDraft")}</option>
        {store.items.map((memo) => (
          <option key={memo.id} value={memo.id}>
            {memoTitle(memo, t)}
          </option>
        ))}
      </Select>
    </label>
  );
});

function memoTitleOrUntitled(store: NotesStore, t: ReturnType<typeof useI18n>["t"]): string {
  return store.selected ? memoTitle(store.selected, t) : t("notes.untitled");
}
