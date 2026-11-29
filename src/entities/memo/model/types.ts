import { LocalApiError } from "@/shared/api/client";

export const MEMO_AUTHORS = ["human", "agent"] as const;
export type MemoAuthor = (typeof MEMO_AUTHORS)[number];

export const MEMO_SOURCES = ["desktop", "cli", "mcp", "api"] as const;
export type MemoSource = (typeof MEMO_SOURCES)[number];

export const MEMO_STATUSES = ["active", "trashed"] as const;
export type MemoStatus = (typeof MEMO_STATUSES)[number];

/** Engine limits: title 200 characters, body 64 KiB. */
export const MEMO_TITLE_MAX = 200;
export const MEMO_BODY_MAX_BYTES = 64 * 1024;

/** UTF-8 size of a memo body, the unit of the engine's 64 KiB limit. */
/**
 * The CAS token every memo write needs (`expected_updated_at`). `null` when
 * the engine sent none: such a memo cannot be edited, and every caller treats
 * it the same way through this one check.
 */
export function requireRevision(memo: Pick<Memo, "updatedAt">): string | null {
  const revision = memo.updatedAt?.trim();
  return revision ? revision : null;
}

export function memoBodyBytes(body: string): number {
  return new TextEncoder().encode(body).length;
}

export interface MemoLinks {
  /** Anchored idea id; empty when the memo is not anchored to an idea. */
  ideaId: string;
  /** Anchored record id; empty when not anchored to a record. */
  recordId: string;
}

export interface Memo {
  id: string;
  projectId: string;
  /** Empty when the memo has no explicit title. */
  title: string;
  /** The title, or one derived from the first body line. */
  effectiveTitle: string;
  body: string;
  author: MemoAuthor;
  /** The agent harness of an agent memo; empty otherwise. */
  harness: string;
  source: MemoSource;
  links: MemoLinks;
  pinned: boolean;
  createdAt?: string;
  /** The compare-and-swap token `update` sends as `expectedUpdatedAt`. */
  updatedAt?: string;
  updatedBy: MemoAuthor;
  /** Logical storage path; under `trash/memos` for a trashed memo. */
  path: string;
}

export interface MemoFilter {
  /** A registered project id; omitted lists every project. */
  projectId?: string;
  ideaId?: string;
  recordId?: string;
  /** `true` only pinned, `false` only unpinned, omitted both. */
  pinned?: boolean;
  query?: string;
  /** Defaults to `active` on the engine. */
  status?: MemoStatus;
  /** 1..200; the engine defaults to 100. */
  limit?: number;
  cursor?: string;
}

/** An unreadable or conflicted memo file; the rest of the list stays usable. */
export interface MemoProblem {
  path: string;
  reason: string;
}

export interface MemoListResult {
  items: Memo[];
  /** Matches before paging. */
  total: number;
  /** Present only when another page exists; opaque and filter-bound. */
  nextCursor?: string;
  problems: MemoProblem[];
}

export interface MemoCreateInput {
  /** May be empty when `title` is set. */
  body: string;
  title?: string;
  /** Without it the memo goes to the anchored idea's project, else `personal`. */
  projectId?: string;
  ideaId?: string;
  recordId?: string;
  pinned?: boolean;
  /** Confirms creating the `personal` project when it does not exist yet. */
  createPersonal?: boolean;
}

export interface MemoUpdateInput {
  /** The `updatedAt` the caller read. Required: the engine never overwrites blindly. */
  expectedUpdatedAt: string;
  title?: string;
  body?: string;
  pinned?: boolean;
}

/**
 * A stale-revision 409 on update. `current` is the stored memo so the caller
 * can resolve the conflict without another read; it is undefined when the
 * engine could not re-read the memo (or returned a row that does not parse).
 * `currentRevision` still carries the stored `updated_at` when the engine sent it.
 */
export class MemoConflictError extends LocalApiError {
  constructor(
    message: string,
    currentRevision: string | undefined,
    readonly current?: Memo,
  ) {
    super(409, "conflict", message, currentRevision);
    this.name = "MemoConflictError";
  }
}

/**
 * A 409 for a memo file the engine cannot read (git conflict markers,
 * malformed frontmatter). It is NOT a revision conflict: resolve the file in
 * git, a refetch and retry cannot succeed.
 */
export class MemoProblemError extends LocalApiError {
  constructor(
    message: string,
    readonly problem: MemoProblem,
  ) {
    super(409, "conflict", message);
    this.name = "MemoProblemError";
  }
}

/** The injectable data source for the notes UI. */
export interface MemosSource {
  list(filter: MemoFilter): Promise<MemoListResult>;
  get(id: string): Promise<Memo>;
  create(input: MemoCreateInput): Promise<Memo>;
  update(id: string, patch: MemoUpdateInput): Promise<Memo>;
  trash(id: string): Promise<void>;
  restore(id: string): Promise<Memo>;
}
