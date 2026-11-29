import { makeAutoObservable, runInAction } from "mobx";
import {
  MEMO_BODY_MAX_BYTES,
  MEMO_TITLE_MAX,
  MemoConflictError,
  MemoProblemError,
  requireRevision,
  memoBodyBytes,
  type Memo,
  type MemoCreateInput,
  type MemoFilter,
  type MemoProblem,
  type MemosSource,
} from "@/entities/memo";
import { LocalApiError } from "@/shared/api/client";
import { errorMessage } from "@/shared/lib/errors";
import { parseNotesContext, type NotesContext } from "./context";

/** Autosave debounce after the last edit. */
export const NOTES_AUTOSAVE_MS = 800;
/** Search debounce after the last keystroke in the search field. */
export const NOTES_SEARCH_MS = 300;
/** How long the trash undo toast stays. */
export const NOTES_UNDO_MS = 8000;
/** The engine's page maximum; the widget has no pager. */
export const NOTES_LIST_LIMIT = 200;
/** Show the size counter from this share of the 64 KiB body limit. */
export const NOTES_NEAR_LIMIT_RATIO = 0.9;

export const NOTES_FILTERS = ["all", "context", "project", "pinned", "trash"] as const;
export type NotesFilter = (typeof NOTES_FILTERS)[number];
export type NotesSaveState = "idle" | "saving" | "saved" | "conflict" | "error";
/** Why `saveState` is `error` (a problem file has its own `problem` field). */
export type NotesErrorKind = "missingRevision" | "noProject" | "failed";
/** What the status line shows: the save state, or unsaved edits. */
export type NotesStatus = NotesSaveState | "dirty";

export interface NotesDraft {
  title: string;
  body: string;
}

/** The request that hit the conflict; "Keep mine" replays exactly this one. */
export type NotesConflictOp = { kind: "text" } | { kind: "pin"; pinned: boolean };

export interface NotesConflict {
  /** The stored memo; undefined when it could not be read back. */
  theirs?: Memo;
  /** The stored `updated_at` that "Keep mine" sends. */
  currentRevision?: string;
  op: NotesConflictOp;
}

/** Idea lookup for the context header (`GET /v1/ideas/{id}` only). */
export interface NotesIdeaLookup {
  get(id: string): Promise<{ title: string; projectId: string }>;
}

export interface NotesStoreDeps {
  source: MemosSource;
  ideas?: NotesIdeaLookup;
  autosaveMs?: number;
  searchMs?: number;
}

/** Links a new memo gets on create; fixed when its draft starts. */
interface DraftAnchor {
  ideaId?: string;
  recordId?: string;
  projectId?: string;
}

interface SaveJob {
  memoId: string | null;
  draftKey: number;
  version: number;
  title: string;
  body: string;
  anchor: DraftAnchor;
}

type PrivateKeys =
  | "deps"
  | "chain"
  | "saveTimer"
  | "searchTimer"
  | "createdIds"
  | "revisions"
  | "saved"
  | "lastRaw"
  | "listSeq"
  | "selectSeq"
  | "draftKey"
  | "version"
  | "createPersonal"
  | "draftAnchor";

/**
 * State of the notes widget. Edits stay in an in-memory draft; a debounced
 * save chain sends one request at a time, each PATCH with the latest
 * `updatedAt` the store saw. Text that cannot be saved (conflict, problem
 * file, unconfirmed personal project) is never dropped: the store refuses to
 * switch away from it. Memo bodies are never logged.
 */
export class NotesStore {
  context: NotesContext = { kind: "global" };
  /** Header label of the context (the idea title, the project id). */
  contextTitle: string | null = null;
  /** Project of the context, used by the `project` filter. */
  projectId: string | null = null;
  filter: NotesFilter = "all";
  query = "";

  items: Memo[] = [];
  problems: MemoProblem[] = [];
  total = 0;
  loading = false;
  loaded = false;
  listError: string | null = null;

  selectedId: string | null = null;
  selected: Memo | null = null;
  draft: NotesDraft = { title: "", body: "" };
  dirty = false;
  saveState: NotesSaveState = "idle";
  errorKind: NotesErrorKind | null = null;
  saveError: string | null = null;
  conflict: NotesConflict | null = null;
  problem: MemoProblem | null = null;
  personalConfirm = false;
  limitHit = false;
  preview = false;
  lastTrashed: Memo | null = null;
  /** Trash or undo was refused because the current text cannot be saved yet. */
  trashBlocked = false;

  private readonly deps: NotesStoreDeps;
  private chain: Promise<void> = Promise.resolve();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  /** Memo id a new-draft key turned into after its create. */
  private readonly createdIds = new Map<number, string>();
  /** Latest known `updatedAt` per memo id: the CAS token of the next PATCH. */
  private readonly revisions = new Map<string, string>();
  private saved = { draftKey: -1, version: -1 };
  private lastRaw: string | null = null;
  private listSeq = 0;
  /** The latest select() call; an older one that resolves later is dropped. */
  private selectSeq = 0;
  private draftKey = 0;
  private version = 0;
  private createPersonal = false;
  /** The context the current draft was started in; a create uses it. */
  private draftAnchor: DraftAnchor = {};
  /** A context that arrived while the draft could not be saved (observable for the status line). */
  private deferredRaw: string | null = null;

  constructor(deps: NotesStoreDeps) {
    this.deps = deps;
    makeAutoObservable<this, PrivateKeys>(
      this,
      {
        deps: false,
        chain: false,
        saveTimer: false,
        searchTimer: false,
        createdIds: false,
        revisions: false,
        saved: false,
        lastRaw: false,
        listSeq: false,
        selectSeq: false,
        draftKey: false,
        version: false,
        createPersonal: false,
        draftAnchor: false,
      },
      { autoBind: true },
    );
  }

  // ---- derived -----------------------------------------------------------

  /** The context the store will switch to once the current text is saved. */
  get pendingContext(): NotesContext | null {
    return this.deferredRaw ? (parseNotesContext(this.deferredRaw)?.context ?? null) : null;
  }

  get missingRevision(): boolean {
    return this.selected !== null && requireRevision(this.selected) === null;
  }

  get trashedSelected(): boolean {
    return this.selected?.path.includes("/trash/") ?? false;
  }

  /** False for a problem file, a memo without revision and a trashed memo. */
  get editable(): boolean {
    return !this.problem && !this.missingRevision && !this.trashedSelected;
  }

  get bodyBytes(): number {
    return memoBodyBytes(this.draft.body);
  }

  get nearLimit(): boolean {
    return this.bodyBytes >= MEMO_BODY_MAX_BYTES * NOTES_NEAR_LIMIT_RATIO;
  }

  get status(): NotesStatus {
    if (this.saveState === "saving" || this.saveState === "conflict" || this.saveState === "error") {
      return this.saveState;
    }
    return this.dirty ? "dirty" : this.saveState;
  }

  /** The `context` filter only exists for idea and record anchors. */
  get hasAnchor(): boolean {
    return this.context.kind === "idea" || this.context.kind === "record";
  }

  get listFilter(): MemoFilter {
    const query = this.query.trim();
    const filter: MemoFilter = {
      status: this.filter === "trash" ? "trashed" : "active",
      limit: NOTES_LIST_LIMIT,
      ...(query ? { query } : {}),
    };
    if (this.filter === "pinned") return { ...filter, pinned: true };
    if (this.filter === "project") {
      return this.projectId ? { ...filter, projectId: this.projectId } : filter;
    }
    if (this.filter !== "context") return filter;
    const { kind, id } = this.context;
    if (kind === "idea") return { ...filter, ideaId: id };
    if (kind === "record") return { ...filter, recordId: id };
    if (kind === "project") return { ...filter, projectId: id };
    return filter;
  }

  private get blocked(): boolean {
    return (
      this.conflict !== null ||
      this.problem !== null ||
      this.personalConfirm ||
      this.missingRevision
    );
  }

  // ---- context and list --------------------------------------------------

  /**
   * Idempotent "select this context": the inbox replays the last context to
   * every subscriber, so the same string twice is a no-op and never creates
   * a note.
   */
  /**
   * Switches to the context `raw`. A replay of the current one is ignored;
   * `fresh` (a new open request from Rust) re-applies it, so reopening notes
   * from the same idea returns to that idea after a filter or note change.
   */
  async applyContext(raw: string, options: { fresh?: boolean } = {}): Promise<void> {
    if (raw === this.lastRaw && !options.fresh) return;
    const parsed = parseNotesContext(raw);
    if (!parsed) return;
    // Save the current draft in ITS context before anything switches. Text
    // that cannot be saved yet keeps the old context; the new one is applied
    // once the conflict or the personal-project question is resolved.
    if (!(await this.leaveDraft())) {
      this.deferredRaw = raw;
      return;
    }
    this.deferredRaw = null;
    this.lastRaw = raw;
    const { context, memoId } = parsed;
    this.context = context;
    this.contextTitle = context.kind === "project" ? (context.id ?? null) : null;
    this.projectId = context.kind === "project" ? (context.id ?? null) : null;
    this.filter = context.kind === "global" ? "all" : context.kind === "project" ? "project" : "context";
    this.query = "";
    if (context.kind === "idea" && context.id && this.deps.ideas) {
      const ideaId = context.id;
      try {
        const idea = await this.deps.ideas.get(ideaId);
        runInAction(() => {
          if (this.context.id !== ideaId) return;
          this.contextTitle = idea.title;
          this.projectId = idea.projectId || null;
        });
      } catch {
        // The header falls back to the generic label; the list still works.
      }
    }
    if (memoId) {
      await this.select(memoId);
    } else {
      await this.newNote();
    }
    await this.load();
  }

  async load(): Promise<void> {
    const seq = ++this.listSeq;
    this.loading = true;
    try {
      const page = await this.deps.source.list(this.listFilter);
      runInAction(() => {
        if (seq !== this.listSeq) return;
        this.items = page.items;
        this.problems = page.problems;
        this.total = page.total;
        this.loaded = true;
        this.listError = null;
      });
    } catch (cause) {
      runInAction(() => {
        if (seq === this.listSeq) this.listError = errorMessage(cause);
      });
    } finally {
      runInAction(() => {
        if (seq === this.listSeq) this.loading = false;
      });
    }
  }

  async setFilter(filter: NotesFilter): Promise<void> {
    if (this.filter === filter && this.loaded) return;
    this.filter = filter;
    await this.load();
  }

  setQuery(query: string): void {
    this.query = query;
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      void this.load();
    }, this.deps.searchMs ?? NOTES_SEARCH_MS);
  }

  // ---- selection ---------------------------------------------------------

  /**
   * Opens a memo; refuses while the current draft holds text it cannot save.
   * Text typed while the memo loads is saved first (or the switch is
   * abandoned), and only the latest of several quick picks is shown.
   */
  async select(id: string): Promise<void> {
    // Bump first: going back to the note still shown cancels a pick that is
    // still loading, so select(B) then select(A) ends on A.
    const seq = ++this.selectSeq;
    if (id === this.selectedId) return;
    if (!(await this.leaveDraft())) return;
    if (seq !== this.selectSeq) return;
    const local = this.items.find((memo) => memo.id === id) ?? null;
    if (local && (this.filter === "trash" || local.path.includes("/trash/"))) {
      this.showMemo(local);
      return;
    }
    try {
      const memo = await this.deps.source.get(id);
      if (!(await this.mayReplaceDraft(seq))) return;
      runInAction(() => this.showMemo(memo));
    } catch (cause) {
      if (!(await this.mayReplaceDraft(seq))) return;
      runInAction(() => {
        this.resetEditorState();
        this.selectedId = id;
        this.selected = local;
        this.draft = local ? { title: local.title, body: local.body } : { title: "", body: "" };
        this.draftKey += 1;
        if (cause instanceof MemoProblemError) {
          this.problem = cause.problem;
          this.saveState = "error";
          return;
        }
        this.saveState = "error";
        this.errorKind = "failed";
        this.saveError = errorMessage(cause);
      });
    }
  }

  /** A blank draft; the first save creates the memo in the current context. */
  async newNote(): Promise<void> {
    if (!(await this.leaveDraft())) return;
    this.resetEditorState();
    this.selectedId = null;
    this.selected = null;
    this.draft = { title: "", body: "" };
    this.draftKey += 1;
    this.draftAnchor = this.currentAnchor();
    this.saveState = "idle";
  }

  togglePreview(): void {
    this.preview = !this.preview;
  }

  // ---- editing and saving ------------------------------------------------

  editTitle(value: string): void {
    if (!this.editable) return;
    this.draft = { ...this.draft, title: value.slice(0, MEMO_TITLE_MAX) };
    this.markDirty();
  }

  /** Refuses (and flags `limitHit`) a body above the 64 KiB engine limit. */
  editBody(value: string): void {
    if (!this.editable) return;
    if (memoBodyBytes(value) > MEMO_BODY_MAX_BYTES) {
      this.limitHit = true;
      return;
    }
    this.limitHit = false;
    this.draft = { ...this.draft, body: value };
    this.markDirty();
  }

  /** Sends pending text now (Ctrl+Enter, Esc, switching notes). */
  flush(): Promise<void> {
    this.clearSaveTimer();
    if (this.dirty && !this.blocked) this.enqueueSave();
    return this.settled();
  }

  saveNow(): Promise<void> {
    return this.flush();
  }

  /** Resolves once every queued request has finished. */
  async settled(): Promise<void> {
    let current: Promise<void>;
    do {
      current = this.chain;
      await current;
    } while (current !== this.chain);
  }

  /** Conflict: overwrite the stored memo with the local text. */
  async keepMine(): Promise<void> {
    const conflict = this.conflict;
    const id = this.selectedId;
    if (!conflict || !id) return;
    const revision =
      conflict.currentRevision ?? (conflict.theirs ? requireRevision(conflict.theirs) : null);
    if (!revision) {
      this.saveError = null;
      this.errorKind = "missingRevision";
      return;
    }
    this.revisions.set(id, revision);
    this.conflict = null;
    this.trashBlocked = false;
    this.saveState = "idle";
    if (conflict.op.kind === "pin") {
      await this.sendPin(id, conflict.op.pinned);
    }
    await this.flush();
    await this.resumeDeferredContext();
  }

  /** Conflict: drop the local text in favour of the stored memo. */
  takeTheirs(): void {
    const theirs = this.conflict?.theirs;
    if (!theirs) return;
    this.showMemo(theirs);
    this.upsertItem(theirs);
    void this.resumeDeferredContext();
  }

  async confirmCreatePersonal(): Promise<void> {
    this.personalConfirm = false;
    this.createPersonal = true;
    this.errorKind = null;
    this.trashBlocked = false;
    await this.flush();
    await this.resumeDeferredContext();
  }

  cancelCreatePersonal(): void {
    this.personalConfirm = false;
    this.saveState = "error";
    this.errorKind = "noProject";
  }

  async togglePin(): Promise<void> {
    const memo = this.selected;
    if (!memo || !this.editable || this.blocked) return;
    await this.sendPin(memo.id, !memo.pinned);
  }

  /** Queues a pin change; a memo without pending text also takes the stored text. */
  private sendPin(id: string, pinned: boolean): Promise<void> {
    this.chain = this.chain.then(async () => {
      const revision = this.revisions.get(id);
      if (!revision) return;
      try {
        const next = await this.deps.source.update(id, { expectedUpdatedAt: revision, pinned });
        runInAction(() => {
          this.rememberRevision(next);
          this.upsertItem(next);
          if (this.selectedId !== next.id) return;
          this.selected = next;
          // Pending text keeps its "unsaved" status; its own save follows.
          if (this.dirty) return;
          this.draft = { title: next.title, body: next.body };
          this.saveState = "saved";
        });
      } catch (cause) {
        await this.handleSaveError(id, cause, { kind: "pin", pinned });
      }
    });
    return this.settled();
  }

  // ---- trash -------------------------------------------------------------

  /** Saves pending text, then moves the memo to the trash (undo for 8 s). */
  async trashSelected(): Promise<void> {
    const id = this.selectedId;
    if (!id) {
      await this.newNote();
      return;
    }
    await this.flush();
    if (this.dirty) {
      this.trashBlocked = true;
      return;
    }
    this.trashBlocked = false;
    const memo = this.selected;
    try {
      await this.deps.source.trash(id);
      runInAction(() => {
        this.items = this.items.filter((item) => item.id !== id);
        this.lastTrashed = memo ?? this.lastTrashed;
        this.resetEditorState();
        this.selectedId = null;
        this.selected = null;
        this.draft = { title: "", body: "" };
        this.draftKey += 1;
        this.draftAnchor = this.currentAnchor();
        this.saveState = "idle";
      });
    } catch (cause) {
      runInAction(() => this.failWith(cause));
    }
  }

  async undoTrash(): Promise<void> {
    const memo = this.lastTrashed;
    if (!memo) return;
    if (!(await this.leaveDraft())) {
      this.trashBlocked = true;
      return;
    }
    this.lastTrashed = null;
    await this.restore(memo.id);
  }

  clearLastTrashed(): void {
    this.lastTrashed = null;
  }

  /** Restores a trashed memo; pending text in the editor is saved first. */
  async restore(id: string): Promise<void> {
    if (!(await this.leaveDraft())) {
      this.trashBlocked = true;
      return;
    }
    try {
      const memo = await this.deps.source.restore(id);
      runInAction(() => this.showMemo(memo));
      await this.load();
    } catch (cause) {
      runInAction(() => this.failWith(cause));
    }
  }

  /**
   * Best effort on quit or unmount: starts saving pending text (the request
   * is not awaited) instead of dropping the debounce timer with it.
   */
  dispose(): void {
    void this.flush();
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = null;
  }

  // ---- internals ---------------------------------------------------------

  private markDirty(): void {
    this.version += 1;
    this.dirty = true;
    if (this.saveState === "error" && this.errorKind === "failed") this.saveState = "idle";
    if (this.blocked) return;
    this.clearSaveTimer();
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.enqueueSave();
    }, this.deps.autosaveMs ?? NOTES_AUTOSAVE_MS);
  }

  private clearSaveTimer(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
  }

  /**
   * After an awaited load: true when select `seq` is still the latest and the
   * draft holds nothing unsaved. Text typed meanwhile is flushed first; text
   * that cannot be saved keeps the current memo (the switch is abandoned).
   */
  private async mayReplaceDraft(seq: number): Promise<boolean> {
    if (seq !== this.selectSeq) return false;
    if (!this.dirty) return true;
    if (!(await this.leaveDraft())) return false;
    return seq === this.selectSeq;
  }

  /** Flushes and reports whether the current draft may be replaced. */
  private async leaveDraft(): Promise<boolean> {
    await this.flush();
    return !this.dirty;
  }

  private enqueueSave(): void {
    const job: SaveJob = {
      memoId: this.selectedId,
      draftKey: this.draftKey,
      version: this.version,
      title: this.draft.title,
      body: this.draft.body,
      anchor: this.draftAnchor,
    };
    if (!job.memoId && !this.createdIds.has(job.draftKey) && !job.title.trim() && !job.body.trim()) {
      this.dirty = false;
      this.onClean();
      return;
    }
    this.chain = this.chain.then(() => this.runSave(job));
  }

  private async runSave(job: SaveJob): Promise<void> {
    if (this.saved.draftKey === job.draftKey && this.saved.version >= job.version) {
      runInAction(() => {
        if (job.draftKey !== this.draftKey || job.version !== this.version) return;
        this.dirty = false;
        this.onClean();
      });
      return;
    }
    if (this.blocked || job.draftKey !== this.draftKey) return;
    const id = job.memoId ?? this.createdIds.get(job.draftKey) ?? null;
    runInAction(() => {
      this.saveState = "saving";
    });
    try {
      let memo: Memo;
      if (id) {
        const revision = this.revisions.get(id);
        if (!revision) {
          runInAction(() => {
            this.saveState = "error";
            this.errorKind = "missingRevision";
          });
          return;
        }
        memo = await this.deps.source.update(id, {
          expectedUpdatedAt: revision,
          title: job.title,
          body: job.body,
        });
      } else {
        memo = await this.deps.source.create(this.createInput(job));
        this.createdIds.set(job.draftKey, memo.id);
        // The confirmation covered this create only; the project exists now.
        this.createPersonal = false;
      }
      runInAction(() => this.applySaved(job, memo));
    } catch (cause) {
      await this.handleSaveError(id, cause);
    }
  }

  private createInput(job: SaveJob): MemoCreateInput {
    const { ideaId, recordId, projectId } = job.anchor;
    return {
      body: job.body,
      ...(job.title.trim() ? { title: job.title } : {}),
      ...(ideaId ? { ideaId } : {}),
      ...(recordId ? { recordId } : {}),
      ...(projectId ? { projectId } : {}),
      ...(this.createPersonal ? { createPersonal: true } : {}),
    };
  }

  private currentAnchor(): DraftAnchor {
    const { kind, id } = this.context;
    if (kind === "idea") return { ideaId: id };
    if (kind === "record") return { recordId: id, ...(this.projectId ? { projectId: this.projectId } : {}) };
    if (kind === "project") return { projectId: id };
    return {};
  }

  /** Applies a context that arrived while the draft could not be saved. */
  private async resumeDeferredContext(): Promise<void> {
    const raw = this.deferredRaw;
    if (!raw || this.dirty || this.blocked) return;
    await this.applyContext(raw);
  }

  private applySaved(job: SaveJob, memo: Memo): void {
    this.rememberRevision(memo);
    this.upsertItem(memo);
    if (job.draftKey !== this.draftKey) return;
    this.selectedId = memo.id;
    this.selected = memo;
    this.saved = { draftKey: job.draftKey, version: job.version };
    this.errorKind = null;
    this.saveError = null;
    if (job.version === this.version) this.dirty = false;
    if (requireRevision(memo)) {
      this.saveState = "saved";
    } else {
      this.markMissingRevision();
    }
    if (!this.dirty) this.onClean();
  }

  /**
   * The editor holds nothing unsaved any more: a refused trash no longer
   * applies, and a context that waited for this text is applied now.
   */
  private onClean(): void {
    this.trashBlocked = false;
    if (this.deferredRaw) void this.resumeDeferredContext();
  }

  private async handleSaveError(
    id: string | null,
    cause: unknown,
    op: NotesConflictOp = { kind: "text" },
  ): Promise<void> {
    if (cause instanceof MemoConflictError) {
      let theirs = cause.current;
      if (!theirs && id) {
        try {
          theirs = await this.deps.source.get(id);
        } catch {
          // "Keep mine" still works with the revision from the 409.
        }
      }
      runInAction(() => {
        this.conflict = { theirs, currentRevision: cause.currentRevision ?? theirs?.updatedAt, op };
        this.saveState = "conflict";
      });
      return;
    }
    runInAction(() => {
      if (cause instanceof MemoProblemError) {
        this.problem = cause.problem;
        this.saveState = "error";
        return;
      }
      if (isPersonalProjectMissing(cause)) {
        this.personalConfirm = true;
        this.saveState = "idle";
        return;
      }
      this.failWith(cause);
    });
  }

  private failWith(cause: unknown): void {
    this.saveState = "error";
    this.errorKind = "failed";
    this.saveError = errorMessage(cause);
  }

  private showMemo(memo: Memo): void {
    this.resetEditorState();
    this.rememberRevision(memo);
    this.selectedId = memo.id;
    this.selected = memo;
    this.draft = { title: memo.title, body: memo.body };
    this.draftKey += 1;
    this.saved = { draftKey: this.draftKey, version: this.version };
    if (requireRevision(memo)) {
      this.saveState = "idle";
    } else {
      this.markMissingRevision();
    }
  }

  /** A memo without a revision can never be written; say so once, the same way. */
  private markMissingRevision(): void {
    this.saveState = "error";
    this.errorKind = "missingRevision";
  }

  private resetEditorState(): void {
    this.clearSaveTimer();
    this.dirty = false;
    this.conflict = null;
    this.problem = null;
    this.errorKind = null;
    this.saveError = null;
    this.limitHit = false;
    this.trashBlocked = false;
  }

  private rememberRevision(memo: Memo): void {
    const revision = requireRevision(memo);
    if (revision) this.revisions.set(memo.id, revision);
  }

  private upsertItem(memo: Memo): void {
    const index = this.items.findIndex((item) => item.id === memo.id);
    if (index === -1) {
      if (this.filter !== "trash") this.items = [memo, ...this.items];
      return;
    }
    const next = [...this.items];
    next[index] = memo;
    this.items = next;
  }
}

/** The engine's 400 when a memo has no project and `personal` does not exist. */
function isPersonalProjectMissing(cause: unknown): boolean {
  return (
    cause instanceof LocalApiError &&
    cause.status === 400 &&
    cause.code === "validation" &&
    /\bmemo\.project\b/.test(cause.message)
  );
}
