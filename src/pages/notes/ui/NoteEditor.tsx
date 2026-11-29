import { observer } from "mobx-react-lite";
import { useRef } from "react";
import { MEMO_BODY_MAX_BYTES, MEMO_TITLE_MAX } from "@/entities/memo";
import { useI18n } from "@/shared/i18n";
import { formatRelativeTime } from "@/shared/lib/format";
import { useBottomInset } from "@/shared/lib/useBottomInset";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { MarkdownBody } from "@/shared/ui/markdown";
import { Notice } from "@/shared/ui/Notice";
import type { NotesStore } from "../model/NotesStore";
import { STATUS_LABEL, authorLabel, sourceLabel } from "./labels";

const KIB = 1024;

function kib(bytes: number): string {
  return (bytes / KIB).toFixed(1);
}

const ConflictPanel = observer(function ConflictPanel({ store }: { store: NotesStore }) {
  const { t } = useI18n();
  const conflict = store.conflict;
  if (!conflict) return null;
  return (
    <section className="notes-conflict" data-testid="notes-conflict" aria-label={t("notes.status.conflict")}>
      <p className="notes-conflict-title" role="alert">
        {t(conflict.op.kind === "pin" ? "notes.conflict.titlePin" : "notes.conflict.title")}
      </p>
      <div className="notes-conflict-columns">
        <div className="notes-conflict-side">
          <h2 className="notes-conflict-heading">{t("notes.conflict.mine")}</h2>
          <pre className="notes-conflict-text">{store.draft.body}</pre>
        </div>
        <div className="notes-conflict-side">
          <h2 className="notes-conflict-heading">{t("notes.conflict.theirs")}</h2>
          <pre className="notes-conflict-text">
            {conflict.theirs ? conflict.theirs.body : t("notes.conflict.unavailable")}
          </pre>
        </div>
      </div>
      <div className="notes-conflict-actions">
        <Button variant="primary" onClick={() => void store.keepMine()} data-testid="notes-keep-mine">
          {t("notes.conflict.keepMine")}
        </Button>
        <Button disabled={!conflict.theirs} onClick={store.takeTheirs} data-testid="notes-take-theirs">
          {t("notes.conflict.takeTheirs")}
        </Button>
      </div>
    </section>
  );
});

const EditorNotices = observer(function EditorNotices({ store }: { store: NotesStore }) {
  const { t } = useI18n();
  return (
    <>
      {store.problem ? (
        <div data-testid="notes-problem">
          <Notice variant="warning">{t("notes.problem")}</Notice>
        </div>
      ) : null}
      {store.missingRevision ? <Notice variant="error">{t("notes.error.missingRevision")}</Notice> : null}
      {store.trashedSelected ? (
        <Notice
          variant="info"
          action={
            <Button onClick={() => void store.restore(store.selectedId ?? "")} data-testid="notes-restore">
              {t("notes.restore")}
            </Button>
          }
        >
          {t("notes.readOnlyTrash")}
        </Notice>
      ) : null}
      {store.errorKind === "noProject" ? <Notice variant="error">{t("notes.error.noProject")}</Notice> : null}
      {store.errorKind === "failed" && store.saveError ? (
        <Notice variant="error">{t("notes.error.failed", { error: store.saveError })}</Notice>
      ) : null}
      {store.trashBlocked ? (
        <div data-testid="notes-trash-blocked">
          <Notice variant="warning">{t("notes.trashBlocked")}</Notice>
        </div>
      ) : null}
      {store.limitHit ? (
        <div data-testid="notes-limit-hit">
          <Notice variant="error">{t("notes.limitHit")}</Notice>
        </div>
      ) : null}
    </>
  );
});

const EditorMeta = observer(function EditorMeta({ store }: { store: NotesStore }) {
  const { t, locale } = useI18n();
  const memo = store.selected;
  if (!memo) return <span className="notes-meta muted">{t("notes.newDraft")}</span>;
  const when = memo.updatedAt ?? memo.createdAt;
  return (
    <span className="notes-meta">
      <Badge tone={memo.author === "agent" ? "info" : "neutral"}>{authorLabel(memo, t)}</Badge>
      <span>{sourceLabel(memo, t)}</span>
      {when ? (
        <time dateTime={when}>{t("notes.updated", { time: formatRelativeTime(when, locale) })}</time>
      ) : null}
    </span>
  );
});

/** Plain textarea with Markdown source, a safe preview and the save status. */
export const NoteEditor = observer(function NoteEditor({ store }: { store: NotesStore }) {
  const { t } = useI18n();
  const readOnly = !store.editable;
  const memo = store.selected;
  const actionsRef = useRef<HTMLDivElement>(null);
  // The undo toast sits above this row, never on top of it.
  useBottomInset(actionsRef, "--notes-actions-inset");
  return (
    <section className="notes-editor-pane" aria-label={t("notes.editor")}>
      <EditorNotices store={store} />
      <ConflictPanel store={store} />
      <Input
        className="notes-title-input"
        value={store.draft.title}
        onChange={(event) => store.editTitle(event.target.value)}
        maxLength={MEMO_TITLE_MAX}
        readOnly={readOnly}
        placeholder={t("notes.titlePlaceholder")}
        aria-label={t("notes.titleLabel")}
        data-testid="notes-title"
      />
      {store.conflict ? null : store.preview ? (
        // While a conflict is open its "Your text" column shows the draft; a
        // second copy in the textarea below would only repeat it.
        <div className="notes-preview" data-testid="notes-preview" tabIndex={0} aria-label={t("notes.preview")}>
          <MarkdownBody body={store.draft.body} className="record-body notes-markdown" />
        </div>
      ) : (
        <textarea
          className="input notes-textarea"
          value={store.draft.body}
          onChange={(event) => store.editBody(event.target.value)}
          readOnly={readOnly}
          spellCheck
          placeholder={t("notes.bodyPlaceholder")}
          aria-label={t("notes.bodyLabel")}
          data-testid="notes-editor"
        />
      )}
      <div className="notes-editor-footer">
        <EditorMeta store={store} />
        <span
          className={`notes-status notes-status-${store.status}`}
          role="status"
          aria-live="polite"
          data-testid="notes-save-status"
        >
          {t(STATUS_LABEL[store.status])}
        </span>
        {store.nearLimit ? (
          <span className="notes-limit" data-testid="notes-limit">
            {t("notes.limit", { used: kib(store.bodyBytes), max: kib(MEMO_BODY_MAX_BYTES) })}
          </span>
        ) : null}
      </div>
      <div className="notes-editor-actions" ref={actionsRef} role="toolbar" aria-label={t("notes.toolbar")}>
        <Button variant="ghost" aria-pressed={store.preview} onClick={store.togglePreview} data-testid="notes-preview-toggle">
          {t("notes.preview")}
        </Button>
        <Button
          variant="primary"
          disabled={readOnly || !store.dirty}
          onClick={() => void store.saveNow()}
          data-testid="notes-save"
          title={t("notes.shortcuts")}
        >
          {t("notes.save")}
        </Button>
        <Button
          variant="ghost"
          aria-pressed={memo?.pinned ?? false}
          disabled={!memo || readOnly}
          onClick={() => void store.togglePin()}
          data-testid="notes-pin"
        >
          {t(memo?.pinned ? "notes.unpin" : "notes.pin")}
        </Button>
        <Button
          variant="ghost"
          disabled={!memo || store.trashedSelected}
          onClick={() => void store.trashSelected()}
          data-testid="notes-trash"
        >
          {t("notes.trash")}
        </Button>
      </div>
      <p className="notes-shortcuts muted">{t("notes.shortcuts")}</p>
    </section>
  );
});
