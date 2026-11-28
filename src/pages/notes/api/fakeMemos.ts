import {
  MemoConflictError,
  type Memo,
  type MemoCreateInput,
  type MemoFilter,
  type MemoListResult,
  type MemoProblem,
  type MemosSource,
  type MemoUpdateInput,
} from "@/entities/memo";
import { LocalApiError } from "@/shared/api/client";

/**
 * In-memory memo source for tests and the design preview. It keeps the
 * engine's rules that the notes UI depends on: compare-and-swap on
 * `updatedAt`, trash/restore and the `personal` project confirmation.
 * All content is fictional.
 */
export interface FakeMemosOptions {
  now?: () => Date;
  memos?: Memo[];
  problems?: MemoProblem[];
  /** Project ids that exist; `personal` missing makes create ask for confirmation. */
  projects?: string[];
}

export interface FakeMemosSource extends MemosSource {
  /** Simulates another writer: bumps the stored revision and text. */
  touch(id: string, body: string): Memo;
  snapshot(): { active: Memo[]; trashed: Memo[] };
}

export function createFakeMemosSource(options: FakeMemosOptions = {}): FakeMemosSource {
  const now = options.now ?? (() => new Date());
  const active = new Map<string, Memo>((options.memos ?? []).map((memo) => [memo.id, { ...memo }]));
  const trashed = new Map<string, Memo>();
  const projects = new Set(options.projects ?? ["personal"]);
  let tick = 0;

  const stamp = (): string => {
    tick += 1;
    return new Date(now().getTime() + tick).toISOString();
  };
  const notFound = (id: string): LocalApiError =>
    new LocalApiError(404, "not_found", `memo ${id} not found`);
  const requireActive = (id: string): Memo => {
    const memo = active.get(id);
    if (!memo) throw notFound(id);
    return memo;
  };

  return {
    async list(filter: MemoFilter): Promise<MemoListResult> {
      const pool = filter.status === "trashed" ? trashed : active;
      const query = filter.query?.trim().toLowerCase();
      const items = [...pool.values()]
        .filter((memo) => !filter.projectId || memo.projectId === filter.projectId)
        .filter((memo) => !filter.ideaId || memo.links.ideaId === filter.ideaId)
        .filter((memo) => !filter.recordId || memo.links.recordId === filter.recordId)
        .filter((memo) => filter.pinned === undefined || memo.pinned === filter.pinned)
        .filter((memo) => !query || `${memo.effectiveTitle}\n${memo.body}`.toLowerCase().includes(query))
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
      return { items: items.map((memo) => ({ ...memo })), total: items.length, problems: [...(options.problems ?? [])] };
    },
    async get(id: string): Promise<Memo> {
      const memo = active.get(id) ?? trashed.get(id);
      if (!memo) throw notFound(id);
      return { ...memo };
    },
    async create(input: MemoCreateInput): Promise<Memo> {
      let projectId = input.projectId ?? "";
      if (!projectId) {
        if (!projects.has("personal") && !input.createPersonal) {
          throw new LocalApiError(400, "validation", "memo.project: personal project does not exist; confirm creation");
        }
        projects.add("personal");
        projectId = "personal";
      }
      const at = stamp();
      const title = input.title ?? "";
      const memo: Memo = {
        id: `memo-fake-${tick}`,
        projectId,
        title,
        effectiveTitle: title || firstLine(input.body),
        body: input.body,
        author: "human",
        harness: "",
        source: "desktop",
        links: { ideaId: input.ideaId ?? "", recordId: input.recordId ?? "" },
        pinned: input.pinned ?? false,
        createdAt: at,
        updatedAt: at,
        updatedBy: "human",
        path: `projects/${projectId}/memos/memo-fake-${tick}.md`,
      };
      active.set(memo.id, memo);
      return { ...memo };
    },
    async update(id: string, patch: MemoUpdateInput): Promise<Memo> {
      const memo = requireActive(id);
      if (memo.updatedAt !== patch.expectedUpdatedAt) {
        throw new MemoConflictError("memo changed since it was read", memo.updatedAt, { ...memo });
      }
      const title = patch.title ?? memo.title;
      const body = patch.body ?? memo.body;
      const next: Memo = {
        ...memo,
        title,
        body,
        effectiveTitle: title || firstLine(body),
        pinned: patch.pinned ?? memo.pinned,
        updatedAt: stamp(),
        updatedBy: "human",
      };
      active.set(id, next);
      return { ...next };
    },
    async trash(id: string): Promise<void> {
      const memo = requireActive(id);
      active.delete(id);
      trashed.set(id, { ...memo, path: memo.path.replace("/memos/", "/trash/memos/") });
    },
    async restore(id: string): Promise<Memo> {
      const memo = trashed.get(id);
      if (!memo) throw notFound(id);
      trashed.delete(id);
      const next = { ...memo, path: memo.path.replace("/trash/memos/", "/memos/"), updatedAt: stamp() };
      active.set(id, next);
      return { ...next };
    },
    touch(id: string, body: string): Memo {
      const memo = requireActive(id);
      const next = { ...memo, body, effectiveTitle: memo.title || firstLine(body), updatedAt: stamp(), updatedBy: "agent" as const };
      active.set(id, next);
      return { ...next };
    },
    snapshot() {
      return { active: [...active.values()], trashed: [...trashed.values()] };
    },
  };
}

function firstLine(body: string): string {
  const line = body.split(/\r?\n/).find((item) => item.trim() !== "") ?? "";
  return line.replace(/^#+\s*/, "").trim().slice(0, 80);
}

/** A fictional memo with sensible defaults. */
export function memoFixture(overrides: Partial<Memo> = {}): Memo {
  const id = overrides.id ?? "memo-2026-11-28-fixture-01jcs0000000000000000000";
  const projectId = overrides.projectId ?? "personal";
  return {
    id,
    projectId,
    title: "",
    effectiveTitle: "Fixture note",
    body: "Fixture note\n\nFictional body.",
    author: "human",
    harness: "",
    source: "desktop",
    links: { ideaId: "", recordId: "" },
    pinned: false,
    createdAt: "2026-11-28T08:00:00.000Z",
    updatedAt: "2026-11-28T09:00:00.000Z",
    updatedBy: "human",
    path: `projects/${projectId}/memos/${id}.md`,
    ...overrides,
  };
}
