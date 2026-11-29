import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiResponse } from "@/shared/api/types";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/tauri", () => ({ tauriInvoke: invoke }));

import { LocalApiError } from "@/shared/api/client";
import {
  MemoConflictError,
  MemoProblemError,
  memoApi,
  parseMemo,
} from "./memoApi";

const row = {
  id: "memo-2026-11-28-draft-01J8ZQ",
  project_id: "personal",
  title: "",
  effective_title: "Draft",
  body: "Draft body",
  author: "human",
  harness: "",
  source: "desktop",
  links: { idea: "idea-1", record: "" },
  pinned: true,
  created_at: "2026-11-28T08:00:00Z",
  updated_at: "2026-11-28T09:00:00Z",
  updated_by: "human",
  path: "projects/personal/memos/memo-2026-11-28-draft-01J8ZQ.md",
};

function json(status: number, value: unknown): ApiResponse {
  return {
    status,
    contentType: "application/json",
    body: JSON.stringify(value),
  };
}

interface Call {
  method: string;
  path: string;
  body: string | null;
}

function lastCall(): Call {
  const calls = invoke.mock.calls;
  return calls[calls.length - 1][1] as Call;
}

beforeEach(() => {
  invoke.mockReset();
});

describe("memo mapping", () => {
  it("maps a row to the camelCase memo", () => {
    expect(parseMemo(row)).toEqual({
      id: row.id,
      projectId: "personal",
      title: "",
      effectiveTitle: "Draft",
      body: "Draft body",
      author: "human",
      harness: "",
      source: "desktop",
      links: { ideaId: "idea-1", recordId: "" },
      pinned: true,
      createdAt: "2026-11-28T08:00:00Z",
      updatedAt: "2026-11-28T09:00:00Z",
      updatedBy: "human",
      path: row.path,
    });
  });

  it("tolerates null timestamps and a missing body", () => {
    const memo = parseMemo({
      ...row,
      body: undefined,
      created_at: null,
      updated_at: null,
    });
    expect(memo.body).toBe("");
    expect(memo.createdAt).toBeUndefined();
    expect(memo.updatedAt).toBeUndefined();
  });

  it("rejects an unknown author", () => {
    expect(() => parseMemo({ ...row, author: "robot" })).toThrow(/memo/);
  });
});

describe("memoApi.list", () => {
  it("maps the page, the cursor and problems, and builds the query", async () => {
    invoke.mockResolvedValue(
      json(200, {
        items: [row],
        total: 5,
        next_cursor: "abc",
        problems: [
          { path: "projects/x/memos/bad.md", kind: "memo", reason: "bad yaml" },
        ],
      }),
    );

    const result = await memoApi.list({
      projectId: "personal",
      ideaId: "idea-1",
      recordId: "rec-1",
      pinned: true,
      query: "dra ft",
      status: "trashed",
      limit: 50,
      cursor: "prev",
    });

    expect(result.items).toHaveLength(1);
    expect(result.items[0].effectiveTitle).toBe("Draft");
    expect(result.total).toBe(5);
    expect(result.nextCursor).toBe("abc");
    expect(result.problems).toEqual([
      { path: "projects/x/memos/bad.md", reason: "bad yaml" },
    ]);
    const call = lastCall();
    expect(call.method).toBe("GET");
    const url = new URL(`http://x${call.path}`);
    expect(url.pathname).toBe("/v1/memos");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      project: "personal",
      idea: "idea-1",
      record: "rec-1",
      pinned: "true",
      q: "dra ft",
      status: "trashed",
      limit: "50",
      cursor: "prev",
    });
  });

  it("sends no query for an empty filter and omits an absent cursor", async () => {
    invoke.mockResolvedValue(json(200, { items: [], total: 0, problems: [] }));
    const result = await memoApi.list({});
    expect(lastCall().path).toBe("/v1/memos");
    expect(result).toEqual({ items: [], total: 0, problems: [] });
    expect("nextCursor" in result).toBe(false);
  });
});

describe("memoApi.get / create", () => {
  it("reads one memo", async () => {
    invoke.mockResolvedValue(json(200, { memo: row }));
    const memo = await memoApi.get(row.id);
    expect(memo.id).toBe(row.id);
    expect(lastCall().path).toBe(`/v1/memos/${row.id}`);
  });

  it("creates with create_personal and maps camelCase to snake_case", async () => {
    invoke.mockResolvedValue(json(201, { memo: row }));
    const memo = await memoApi.create({
      body: "Draft body",
      title: "T",
      ideaId: "idea-1",
      pinned: true,
      createPersonal: true,
    });
    expect(memo.projectId).toBe("personal");
    const call = lastCall();
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/v1/memos");
    expect(JSON.parse(call.body ?? "")).toEqual({
      body: "Draft body",
      title: "T",
      idea_id: "idea-1",
      pinned: true,
      create_personal: true,
    });
  });

  it("surfaces the personal project validation error", async () => {
    invoke.mockResolvedValue(
      json(400, {
        error: {
          code: "validation",
          message:
            "memo.project: personal project does not exist; confirm creation",
        },
      }),
    );
    const error = await memoApi.create({ body: "x" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LocalApiError);
    expect(error).not.toBeInstanceOf(MemoConflictError);
    expect((error as LocalApiError).code).toBe("validation");
    expect((error as LocalApiError).status).toBe(400);
  });
});

describe("memoApi.update", () => {
  it("PATCHes with expected_updated_at and only the given fields", async () => {
    invoke.mockResolvedValue(json(200, { memo: { ...row, pinned: false } }));
    const memo = await memoApi.update(row.id, {
      expectedUpdatedAt: "2026-11-28T09:00:00Z",
      pinned: false,
    });
    expect(memo.pinned).toBe(false);
    const call = lastCall();
    expect(call.method).toBe("PATCH");
    expect(JSON.parse(call.body ?? "")).toEqual({
      expected_updated_at: "2026-11-28T09:00:00Z",
      pinned: false,
    });
  });

  it("turns a stale-revision 409 into MemoConflictError with the stored memo", async () => {
    invoke.mockResolvedValue(
      json(409, {
        error: {
          code: "conflict",
          message: "memo changed",
          current_revision: "2026-11-28T10:00:00Z",
          memo: {
            ...row,
            body: "Server body",
            updated_at: "2026-11-28T10:00:00Z",
          },
        },
      }),
    );
    const error = await memoApi
      .update(row.id, {
        expectedUpdatedAt: "2026-11-28T09:00:00Z",
        body: "Mine",
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MemoConflictError);
    expect(error).toBeInstanceOf(LocalApiError);
    const conflict = error as MemoConflictError;
    expect(conflict.status).toBe(409);
    expect(conflict.currentRevision).toBe("2026-11-28T10:00:00Z");
    expect(conflict.current?.body).toBe("Server body");
  });

  it("keeps current undefined when the 409 carries no memo", async () => {
    invoke.mockResolvedValue(
      json(409, {
        error: {
          code: "conflict",
          message: "memo changed",
          current_revision: "2026-11-28T10:00:00Z",
        },
      }),
    );
    const error = await memoApi
      .update(row.id, { expectedUpdatedAt: "x", body: "Mine" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MemoConflictError);
    expect((error as MemoConflictError).current).toBeUndefined();
    expect((error as MemoConflictError).currentRevision).toBe(
      "2026-11-28T10:00:00Z",
    );
  });

  it("does not treat a malformed conflict memo as fatal", async () => {
    invoke.mockResolvedValue(
      json(409, {
        error: {
          code: "conflict",
          message: "memo changed",
          current_revision: "r",
          memo: { id: 7 },
        },
      }),
    );
    const error = await memoApi
      .update(row.id, { expectedUpdatedAt: "x", body: "Mine" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MemoConflictError);
    expect((error as MemoConflictError).current).toBeUndefined();
  });

  it("types a problem-file 409 as MemoProblemError, not a conflict", async () => {
    invoke.mockResolvedValue(
      json(409, {
        error: {
          code: "conflict",
          message: "memo file is unreadable",
          problem: {
            path: "projects/x/memos/bad.md",
            reason: "git conflict markers",
          },
        },
      }),
    );
    const error = await memoApi
      .update(row.id, { expectedUpdatedAt: "x", body: "Mine" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MemoProblemError);
    expect(error).not.toBeInstanceOf(MemoConflictError);
    expect((error as MemoProblemError).problem).toEqual({
      path: "projects/x/memos/bad.md",
      reason: "git conflict markers",
    });
  });

  it("types a 409 as a problem file only with the conflict code", async () => {
    invoke.mockResolvedValue(
      json(409, {
        error: {
          code: "duplicate",
          message: "already exists",
          problem: { path: "p.md", reason: "bad" },
        },
      }),
    );
    const error = await memoApi.get("m").catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(MemoProblemError);
    expect(error).toMatchObject({ status: 409, code: "duplicate" });
  });

  it("types a problem-file 409 on get as MemoProblemError", async () => {
    invoke.mockResolvedValue(
      json(409, {
        error: {
          code: "conflict",
          message: "unreadable",
          problem: { path: "p.md", reason: "bad" },
        },
      }),
    );
    await expect(memoApi.get("m")).rejects.toBeInstanceOf(MemoProblemError);
  });
});

describe("memoApi.trash / restore", () => {
  it("trashes with a 204 and an empty body", async () => {
    invoke.mockResolvedValue({ status: 204, contentType: "", body: "" });
    await expect(memoApi.trash(row.id)).resolves.toBeUndefined();
    const call = lastCall();
    expect(call.method).toBe("DELETE");
    expect(call.path).toBe(`/v1/memos/${row.id}`);
  });

  it("reports a trash failure as LocalApiError", async () => {
    invoke.mockResolvedValue(
      json(404, { error: { code: "not_found", message: "no memo" } }),
    );
    const error = await memoApi.trash("m").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LocalApiError);
    expect((error as LocalApiError).status).toBe(404);
  });

  it("restores a trashed memo", async () => {
    invoke.mockResolvedValue(json(200, { memo: row }));
    const memo = await memoApi.restore(row.id);
    expect(memo.id).toBe(row.id);
    const call = lastCall();
    expect(call.method).toBe("POST");
    expect(call.path).toBe(`/v1/memos/${row.id}/restore`);
  });

  it("a restore collision 409 stays a plain LocalApiError", async () => {
    invoke.mockResolvedValue(
      json(409, { error: { code: "conflict", message: "live file exists" } }),
    );
    const error = await memoApi.restore("m").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LocalApiError);
    expect(error).not.toBeInstanceOf(MemoConflictError);
  });
});
