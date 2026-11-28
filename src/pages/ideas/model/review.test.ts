import { describe, expect, it } from "vitest";
import type {
  Idea,
  IdeaReview,
  IdeaReviewRequest,
  IdeasSource,
  IdeaUpdateInput,
} from "@/entities/ideas/model/types";
import { translate, type MessageKey, type MessageParams } from "@/shared/i18n";
import { LocalApiError } from "@/shared/api/client";
import { ideaFixture } from "@/test/fixtures";
import {
  bulkSnoozeChoices,
  IdeasReviewStore,
  isReviewEmpty,
  REVIEW_DEFAULT_STALE_DAYS,
  REVIEW_STALE_DAYS_STORAGE_KEY,
  reviewOutcomeMessage,
  reviewSections,
  type ReviewWriter,
} from "./review";
import { createFakeIdeasSource } from "../api/fakeIdeas";
import { IdeasStore } from "./IdeasStore";

const t = (key: MessageKey, params?: MessageParams): string =>
  translate("en", key, params);

function idea(id: string, overrides: Partial<Idea> = {}): Idea {
  return ideaFixture({ id, title: `Title ${id}`, ...overrides });
}

function reviewOf(overrides: Partial<IdeaReview> = {}): IdeaReview {
  return {
    staleDays: 14,
    overdue: [],
    stale: [],
    undated: [],
    oldSomeday: [],
    problems: [],
    ...overrides,
  };
}

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

interface Call {
  kind: "snooze" | "write";
  id: string;
  arg: string | IdeaUpdateInput;
}

function recordingWriter(failIds: Record<string, string> = {}) {
  const calls: Call[] = [];
  let active = 0;
  let maxActive = 0;
  const step = async (): Promise<void> => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await Promise.resolve();
    await Promise.resolve();
    active -= 1;
  };
  let refreshes = 0;
  const writer: ReviewWriter = {
    async refresh() {
      refreshes += 1;
    },
    async snooze(id, until) {
      calls.push({ kind: "snooze", id, arg: until });
      await step();
      if (failIds[id]) {
        return { status: "error", message: failIds[id] };
      }
      return { status: "ok", idea: idea(id) };
    },
    async write(id, patch) {
      calls.push({ kind: "write", id, arg: patch });
      await step();
      if (failIds[id]) {
        return { status: "error", message: failIds[id] };
      }
      return { status: "ok", idea: idea(id) };
    },
  };
  return { writer, calls, maxActive: () => maxActive, refreshes: () => refreshes };
}

function makeStore(
  review: IdeaReview,
  writer: ReviewWriter = recordingWriter().writer,
  storage = memoryStorage(),
) {
  const requests: IdeaReviewRequest[] = [];
  const store = new IdeasReviewStore(
    async (request) => {
      requests.push(request);
      return review;
    },
    writer,
    { storage },
  );
  return { store, requests, storage };
}

describe("review sections", () => {
  it("lists non-empty sections in the contract order with their ideas", () => {
    const sections = reviewSections(
      reviewOf({
        oldSomeday: [idea("s1", { status: "someday" })],
        overdue: [idea("o1"), idea("o2")],
        undated: [idea("u1")],
      }),
    );
    expect(sections.map((section) => section.key)).toEqual([
      "overdue",
      "undated",
      "oldSomeday",
    ]);
    expect(sections[0].ideas.map((row) => row.id)).toEqual(["o1", "o2"]);
  });

  it("is empty when every section is empty, regardless of problems", () => {
    expect(isReviewEmpty(reviewOf())).toBe(true);
    expect(
      isReviewEmpty(reviewOf({ problems: [{ path: "x.md", reason: "bad" }] })),
    ).toBe(true);
    expect(isReviewEmpty(reviewOf({ stale: [idea("a")] }))).toBe(false);
    expect(isReviewEmpty(null)).toBe(false);
  });
});

describe("bulk snooze choices", () => {
  it("hides in 1h when any selected idea is all-day", () => {
    const timed = idea("t", { dueAt: "2026-11-27T15:00:00Z" });
    const allDay = idea("d", { dueDate: "2026-11-27" });
    expect(bulkSnoozeChoices([timed]).map((choice) => choice.until)).toEqual([
      "in 1h",
      "tomorrow",
      "next week",
    ]);
    expect(
      bulkSnoozeChoices([timed, allDay]).map((choice) => choice.until),
    ).toEqual(["tomorrow", "next week"]);
    expect(bulkSnoozeChoices([])).toEqual([]);
  });
});

describe("IdeasReviewStore", () => {
  it("loads with the default stale window and the project filter", async () => {
    const { store, requests } = makeStore(reviewOf({ stale: [idea("a")] }));
    store.setProject("lv24");
    await store.load();
    expect(requests).toEqual([
      { projectId: "lv24", staleDays: REVIEW_DEFAULT_STALE_DAYS },
    ]);
    expect(store.loaded).toBe(true);
    expect(store.sections.map((section) => section.key)).toEqual(["stale"]);
  });

  it("persists the stale window per viewer and reloads with it", async () => {
    const storage = memoryStorage({ [REVIEW_STALE_DAYS_STORAGE_KEY]: "30" });
    const { store, requests } = makeStore(reviewOf(), undefined, storage);
    expect(store.staleDays).toBe(30);
    await store.setStaleDays(7);
    expect(storage.data.get(REVIEW_STALE_DAYS_STORAGE_KEY)).toBe("7");
    expect(requests.at(-1)).toEqual({ staleDays: 7 });
  });

  it("ignores an invalid stored window and survives a throwing storage", () => {
    const bad = makeStore(
      reviewOf(),
      undefined,
      memoryStorage({ [REVIEW_STALE_DAYS_STORAGE_KEY]: "999" }),
    );
    expect(bad.store.staleDays).toBe(14);
    const throwing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    const store = new IdeasReviewStore(async () => reviewOf(), recordingWriter().writer, {
      storage: throwing,
    });
    expect(store.staleDays).toBe(14);
    expect(() => void store.setStaleDays(30)).not.toThrow();
  });

  it("bulk snooze calls the API once per id, sequentially, then refetches once", async () => {
    const rec = recordingWriter();
    const rows = [idea("a"), idea("b"), idea("c")];
    const { store, requests } = makeStore(reviewOf({ stale: rows }), rec.writer);
    await store.load();
    store.selectAll();
    const outcome = await store.applyBulk({ kind: "snooze", until: "tomorrow" });

    expect(rec.calls).toEqual([
      { kind: "snooze", id: "a", arg: "tomorrow" },
      { kind: "snooze", id: "b", arg: "tomorrow" },
      { kind: "snooze", id: "c", arg: "tomorrow" },
    ]);
    expect(rec.maxActive()).toBe(1);
    expect(rec.refreshes()).toBe(1);
    expect(outcome).toEqual({ total: 3, succeeded: 3, failures: [] });
    expect(requests).toHaveLength(2);
    expect(store.selected).toEqual([]);
  });

  it("keeps failed ids selected and reports them in one message", async () => {
    const rec = recordingWriter({ c: "engine is busy" });
    const rows = [idea("a"), idea("b"), idea("c"), idea("d")];
    const { store } = makeStore(reviewOf({ undated: rows }), rec.writer);
    await store.load();
    store.selectAll();
    const outcome = await store.applyBulk({ kind: "someday" });

    expect(rec.calls.map((call) => [call.id, call.arg])).toEqual([
      ["a", { status: "someday" }],
      ["b", { status: "someday" }],
      ["c", { status: "someday" }],
      ["d", { status: "someday" }],
    ]);
    expect(outcome.succeeded).toBe(3);
    expect(outcome.failures).toEqual([
      { id: "c", title: "Title c", message: "engine is busy" },
    ]);
    expect(store.selected).toEqual(["c"]);
    expect(reviewOutcomeMessage(outcome, { kind: "someday" }, t)).toEqual({
      variant: "error",
      message: "Updated 3 of 4; 1 failed: “Title c”: engine is busy",
    });
  });

  it("drops with the reason as the completion note and never touches someday rows for someday", async () => {
    const rec = recordingWriter();
    const { store } = makeStore(
      reviewOf({
        overdue: [idea("a")],
        oldSomeday: [idea("s", { status: "someday" })],
      }),
      rec.writer,
    );
    await store.load();
    store.selectAll();
    await store.applyBulk({ kind: "someday" });
    expect(rec.calls.map((call) => call.id)).toEqual(["a"]);

    rec.calls.length = 0;
    await store.apply(["s"], { kind: "drop", reason: "  not needed  " });
    expect(rec.calls).toEqual([
      {
        kind: "write",
        id: "s",
        arg: { status: "dropped", completionNote: "not needed" },
      },
    ]);
    rec.calls.length = 0;
    await store.apply(["a"], { kind: "drop", reason: "   " });
    expect(rec.calls[0].arg).toEqual({ status: "dropped" });
  });

  it("refuses a second batch while one is running", async () => {
    const rec = recordingWriter();
    const { store } = makeStore(reviewOf({ stale: [idea("a")] }), rec.writer);
    await store.load();
    const first = store.apply(["a"], { kind: "someday" });
    const second = await store.apply(["a"], { kind: "someday" });
    await first;
    expect(second).toEqual({ total: 0, succeeded: 0, failures: [] });
    expect(rec.calls).toHaveLength(1);
  });

  it("phrases single-row success per action and a full batch as a count", () => {
    const one = { total: 1, succeeded: 1, failures: [], title: "Ship it" };
    expect(reviewOutcomeMessage(one, { kind: "drop" }, t)).toEqual({
      variant: "success",
      message: "Dropped “Ship it”",
    });
    expect(
      reviewOutcomeMessage(
        { total: 4, succeeded: 4, failures: [] },
        { kind: "snooze", until: "tomorrow" },
        t,
      ),
    ).toEqual({ variant: "success", message: "Updated 4 ideas" });
  });
});

describe("IdeasReviewStore with the real ideas store", () => {
  it("a batch of N makes N writes and one list refresh", async () => {
    const now = new Date(2026, 10, 27, 12, 0, 0, 0);
    const rows = [idea("a"), idea("b"), idea("c")];
    const source = createFakeIdeasSource({ now: () => now, ideas: rows });
    let lists = 0;
    const list = source.list.bind(source);
    source.list = (filter) => {
      lists += 1;
      return list(filter);
    };
    let updates = 0;
    const update = source.update.bind(source);
    source.update = (id, patch) => {
      updates += 1;
      return update(id, patch);
    };
    const ideas = new IdeasStore(source, { now: () => now });
    await ideas.load();
    const store = new IdeasReviewStore(async () => reviewOf({ undated: rows }), ideas, {
      storage: null,
    });
    await store.load();
    store.selectAll();
    const before = lists;

    const outcome = await store.applyBulk({ kind: "someday" });
    expect(outcome.succeeded).toBe(3);
    expect(updates).toBe(3);
    expect(lists).toBe(before + 1);
  });

  it("checks the snooze CAS against the revision shown in the review row", async () => {
    const now = new Date(2026, 10, 27, 12, 0, 0, 0);
    const listed = idea("a", { updatedAt: "2026-11-27T10:00:00Z", dueDate: "2026-11-27" });
    const seen = { ...listed, updatedAt: "2026-11-01T09:00:00Z" };
    const source: IdeasSource = createFakeIdeasSource({ now: () => now, ideas: [listed] });
    const expected: Array<string | undefined> = [];
    source.snooze = async (_id, _until, revision) => {
      expected.push(revision);
      return listed;
    };
    const ideas = new IdeasStore(source, { now: () => now });
    await ideas.load();
    const store = new IdeasReviewStore(async () => reviewOf({ stale: [seen] }), ideas, {
      storage: null,
    });
    await store.load();
    await store.apply(["a"], { kind: "snooze", until: "tomorrow" });
    expect(expected).toEqual(["2026-11-01T09:00:00Z"]);
  });
});

describe("IdeasReviewStore revisions (final review)", () => {
  const now = new Date(2026, 10, 27, 12, 0, 0, 0);

  function conflictingStore(rows: Idea[], seen: Idea[]) {
    const source: IdeasSource = createFakeIdeasSource({ now: () => now, ideas: rows });
    let lists = 0;
    const list = source.list.bind(source);
    source.list = (filter) => {
      lists += 1;
      return list(filter);
    };
    const expected: Array<[string, string | undefined]> = [];
    source.update = async (id, _patch, revision) => {
      expected.push([id, revision]);
      throw new LocalApiError(409, "conflict", "idea changed");
    };
    source.snooze = async () => {
      throw new LocalApiError(409, "conflict", "idea changed");
    };
    const ideas = new IdeasStore(source, { now: () => now });
    const store = new IdeasReviewStore(async () => reviewOf({ stale: seen }), ideas, { storage: null });
    return { ideas, store, expected, lists: () => lists };
  }

  it("sends someday and drop with the revision shown in the review row; a 409 fails that id", async () => {
    const listed = idea("a", { updatedAt: "2026-11-27T10:00:00Z" });
    const seen = { ...listed, updatedAt: "2026-11-01T09:00:00Z" };
    const { ideas, store, expected } = conflictingStore([listed], [seen]);
    await ideas.load();
    await store.load();

    const someday = await store.apply(["a"], { kind: "someday" });
    const drop = await store.apply(["a"], { kind: "drop", reason: "" });
    expect(expected).toEqual([
      ["a", "2026-11-01T09:00:00Z"],
      ["a", "2026-11-01T09:00:00Z"],
    ]);
    for (const outcome of [someday, drop]) {
      expect(outcome.succeeded).toBe(0);
      expect(outcome.failures).toEqual([expect.objectContaining({ id: "a", conflict: true })]);
    }
  });

  it("N snooze conflicts in a batch lead to one list refresh", async () => {
    const rows = ["a", "b", "c"].map((id) => idea(id, { dueDate: "2026-11-27" }));
    const { ideas, store, lists } = conflictingStore(rows, rows);
    await ideas.load();
    await store.load();
    store.selectAll();
    const before = lists();

    const outcome = await store.applyBulk({ kind: "snooze", until: "tomorrow" });
    expect(outcome.failures).toHaveLength(3);
    expect(outcome.failures.every((failure) => failure.conflict)).toBe(true);
    expect(lists()).toBe(before + 1);
  });
});

describe("review outcome message", () => {
  it("merges identical errors into one clause", () => {
    const message = reviewOutcomeMessage(
      {
        total: 4,
        succeeded: 1,
        failures: [
          { id: "a", title: "A", message: "locked" },
          { id: "b", title: "B", message: "locked" },
          { id: "c", title: "C", message: "gone" },
        ],
      },
      { kind: "someday" },
      t,
    );
    expect(message).toEqual({
      variant: "error",
      message: "Updated 1 of 4; 3 failed: “A”, “B”: locked; “C”: gone",
    });
  });
});
