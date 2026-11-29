import { apiClient, toApiError, type LocalApiError } from "@/shared/api/client";
import type { components } from "@/shared/api/generated/schema";
import {
  asArray,
  asBoolean,
  asEnum,
  asNumber,
  asObject,
  asOptionalString,
  asOptionalTimestamp,
  asString,
} from "@/shared/api/validate";
import {
  MEMO_AUTHORS,
  MEMO_SOURCES,
  MemoConflictError,
  MemoProblemError,
  type Memo,
  type MemoCreateInput,
  type MemoFilter,
  type MemoListResult,
  type MemoProblem,
  type MemosSource,
  type MemoUpdateInput,
} from "../model/types";

export { MemoConflictError, MemoProblemError };

type MemoCreateBody = components["schemas"]["MemoCreate"];

/** The create body; the generated schema marks the two defaults required. */
export type MemoCreateWire = Omit<MemoCreateBody, "pinned" | "create_personal"> & {
  pinned?: boolean;
  create_personal?: boolean;
};
type MemoPatchBody = components["schemas"]["MemoPatch"];

/** One row mapped to the camelCase entity; the body may be absent on old rows. */
export function parseMemo(value: unknown, what = "memo"): Memo {
  try {
    const row = asObject(value, what);
    const links = asObject(row.links, `${what}.links`);
    return {
      id: asString(row.id, `${what}.id`),
      projectId: asString(row.project_id, `${what}.project_id`),
      title: asOptionalString(row.title, `${what}.title`) ?? "",
      effectiveTitle: asString(row.effective_title, `${what}.effective_title`),
      body: asOptionalString(row.body, `${what}.body`) ?? "",
      author: asEnum(row.author, MEMO_AUTHORS, `${what}.author`),
      harness: asOptionalString(row.harness, `${what}.harness`) ?? "",
      source: asEnum(row.source, MEMO_SOURCES, `${what}.source`),
      links: {
        ideaId: asOptionalString(links.idea, `${what}.links.idea`) ?? "",
        recordId: asOptionalString(links.record, `${what}.links.record`) ?? "",
      },
      pinned: asBoolean(row.pinned, `${what}.pinned`),
      ...optional("createdAt", asOptionalTimestamp(row.created_at, `${what}.created_at`)),
      ...optional("updatedAt", asOptionalTimestamp(row.updated_at, `${what}.updated_at`)),
      updatedBy: asEnum(row.updated_by, MEMO_AUTHORS, `${what}.updated_by`),
      path: asString(row.path, `${what}.path`),
    };
  } catch (cause) {
    throw new Error(
      `local API returned an invalid memo: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    );
  }
}

export function parseMemoList(value: unknown): MemoListResult {
  const page = asObject(value, "memos");
  const nextCursor = asOptionalString(page.next_cursor, "memos.next_cursor");
  return {
    items: asArray(page.items, "memos.items", (item, where) =>
      parseMemo(item, where),
    ),
    total: asNumber(page.total, "memos.total"),
    problems: asArray(
      page.problems === undefined || page.problems === null ? [] : page.problems,
      "memos.problems",
      parseMemoProblem,
    ),
    ...(nextCursor ? { nextCursor } : {}),
  };
}

function parseMemoProblem(value: unknown, what: string): MemoProblem {
  const row = asObject(value, what);
  return {
    path: asString(row.path, `${what}.path`),
    reason: asString(row.reason, `${what}.reason`),
  };
}

/** Wire body for `POST /v1/memos`; empty or absent optionals are not sent. */
export function memoCreateBody(input: MemoCreateInput): MemoCreateWire {
  return {
    body: input.body,
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(input.projectId ? { project_id: input.projectId } : {}),
    ...(input.ideaId ? { idea_id: input.ideaId } : {}),
    ...(input.recordId ? { record_id: input.recordId } : {}),
    ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
    ...(input.createPersonal === undefined
      ? {}
      : { create_personal: input.createPersonal }),
  };
}

/** Wire body for `PATCH /v1/memos/{id}`; only the fields the caller set. */
export function memoPatchBody(patch: MemoUpdateInput): MemoPatchBody {
  return {
    expected_updated_at: patch.expectedUpdatedAt,
    ...(patch.title === undefined ? {} : { title: patch.title }),
    ...(patch.body === undefined ? {} : { body: patch.body }),
    ...(patch.pinned === undefined ? {} : { pinned: patch.pinned }),
  };
}

export function memoListQuery(filter: MemoFilter): {
  project?: string;
  idea?: string;
  record?: string;
  pinned?: boolean;
  q?: string;
  status?: "active" | "trashed";
  limit?: number;
  cursor?: string;
} {
  const query = filter.query?.trim();
  return {
    project: filter.projectId,
    idea: filter.ideaId,
    record: filter.recordId,
    pinned: filter.pinned,
    q: query ? query : undefined,
    status: filter.status,
    limit: filter.limit,
    cursor: filter.cursor,
  };
}

interface ConflictEnvelope {
  error?: {
    problem?: { path?: unknown; reason?: unknown };
    memo?: unknown;
  };
}

/**
 * Convert a failed memo call. A 409 with `error.problem` is an unreadable file
 * (`MemoProblemError`); with `revisionConflict` a remaining 409 is a stale
 * revision (`MemoConflictError`, `current` only when the engine sent a memo
 * that parses). Everything else is the generic `LocalApiError`.
 */
function memoError(
  response: Response,
  body: unknown,
  revisionConflict: boolean,
): LocalApiError {
  const base = toApiError(response, body);
  if (response.status !== 409) {
    return base;
  }
  const detail = (body as ConflictEnvelope | undefined)?.error;
  const problem = detail?.problem;
  // The engine sends a problem file as a 409 with code `conflict`; another
  // code carrying a `problem` field is not that contract.
  if (problem && base.code === "conflict") {
    return new MemoProblemError(base.message, {
      path: typeof problem.path === "string" ? problem.path : "",
      reason: typeof problem.reason === "string" ? problem.reason : "",
    });
  }
  if (!revisionConflict) {
    return base;
  }
  return new MemoConflictError(
    base.message,
    base.currentRevision,
    readConflictMemo(detail?.memo),
  );
}

function readConflictMemo(value: unknown): Memo | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  try {
    return parseMemo(value, "conflict memo");
  } catch {
    // A malformed stored memo must not mask the conflict itself.
    return undefined;
  }
}

function emptyResponse(what: string): Error {
  return new Error(`local API returned an empty ${what} response`);
}

export async function listMemos(filter: MemoFilter): Promise<MemoListResult> {
  const { data, error, response } = await apiClient.GET("/v1/memos", {
    params: { query: memoListQuery(filter) },
  });
  if (error) {
    throw memoError(response, error, false);
  }
  if (!data) {
    throw emptyResponse("memos");
  }
  return parseMemoList(data);
}

export async function getMemo(id: string): Promise<Memo> {
  const { data, error, response } = await apiClient.GET("/v1/memos/{id}", {
    params: { path: { id } },
  });
  if (error) {
    throw memoError(response, error, false);
  }
  if (!data) {
    throw emptyResponse("memo");
  }
  return parseMemo(data.memo);
}

export async function createMemo(input: MemoCreateInput): Promise<Memo> {
  const { data, error, response } = await apiClient.POST("/v1/memos", {
    body: { pinned: false, create_personal: false, ...memoCreateBody(input) },
  });
  if (error) {
    throw memoError(response, error, false);
  }
  if (!data) {
    throw emptyResponse("memo");
  }
  return parseMemo(data.memo);
}

export async function updateMemo(
  id: string,
  patch: MemoUpdateInput,
): Promise<Memo> {
  const { data, error, response } = await apiClient.PATCH("/v1/memos/{id}", {
    params: { path: { id } },
    body: memoPatchBody(patch),
  });
  if (error) {
    throw memoError(response, error, true);
  }
  if (!data) {
    throw emptyResponse("memo");
  }
  return parseMemo(data.memo);
}

/** Moves the memo to the trash. The engine answers 204 with no body. */
export async function trashMemo(id: string): Promise<void> {
  const { error, response } = await apiClient.DELETE("/v1/memos/{id}", {
    params: { path: { id } },
  });
  if (error) {
    throw memoError(response, error, false);
  }
}

export async function restoreMemo(id: string): Promise<Memo> {
  const { data, error, response } = await apiClient.POST(
    "/v1/memos/{id}/restore",
    { params: { path: { id } } },
  );
  if (error) {
    throw memoError(response, error, false);
  }
  if (!data) {
    throw emptyResponse("memo");
  }
  return parseMemo(data.memo);
}

/** The real memo source; the notes store receives it explicitly. */
export const memoApi: MemosSource = {
  list: listMemos,
  get: getMemo,
  create: createMemo,
  update: updateMemo,
  trash: trashMemo,
  restore: restoreMemo,
};

function optional<K extends string, V>(
  key: K,
  value: V | undefined,
): { [P in K]?: V } {
  return value === undefined ? {} : ({ [key]: value } as { [P in K]?: V });
}
