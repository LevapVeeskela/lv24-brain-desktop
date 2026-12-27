import { describe, expect, it, vi } from "vitest";
import { deferred, memorySource } from "@/test/api";
import { searchPage } from "@/test/fixtures";
import { SearchStore, type SearchScheduler } from "./SearchStore";

const hit = {
  id: "dec-1",
  projectId: "lv24",
  kind: "decision",
  title: "Use SQLite FTS5",
  preview: "…",
  score: 0.8,
  matchReasons: [],
};

function immediateScheduler(): SearchScheduler {
  return {
    set: (callback) => {
      callback();
      return 0;
    },
    clear: () => undefined,
  };
}

describe("SearchStore", () => {
  it("uses the current text immediately on filter changes, without sending the delayed query again", async () => {
    vi.useFakeTimers();
    try {
      const search = vi.fn(async ({ query }: { query: string }) =>
        searchPage([hit], { query, hasMore: true, nextCursor: "old" }));
      const store = new SearchStore(memorySource({ search }));
      store.setProject("alpha");
      store.setQuery("first");
      await vi.advanceTimersByTimeAsync(220);
      expect(store.hasMore).toBe(true);
      store.setQuery("  next phrase  ");
      expect(store.hasMore).toBe(false);
      expect(store.hits).toEqual([]);
      await store.loadMore();
      await vi.advanceTimersByTimeAsync(219);
      expect(search).toHaveBeenCalledTimes(1);
      store.setFilters({ kinds: ["decision"] });
      expect(search).toHaveBeenLastCalledWith(expect.objectContaining({
        query: "next phrase", cursor: undefined,
        filters: expect.objectContaining({ kinds: ["decision"] }),
      }));
      await vi.advanceTimersByTimeAsync(300);
      expect(search).toHaveBeenCalledTimes(2);
      store.setQuery("new phrase");
      store.clearFilters();
      expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ query: "new phrase" }));
      store.setQuery("newer");
      store.setQuery("");
      store.clearFilters();
      await vi.advanceTimersByTimeAsync(500);
      expect(search).toHaveBeenCalledTimes(3);
      expect(store.hits).toEqual([]);
      expect(store.loading).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it("discards in-flight pages during typing, delayed callbacks after cancellation and errors after disposal", async () => {
    const callbacks: (() => void)[] = [];
    const first = deferred<ReturnType<typeof searchPage>>();
    const second = deferred<ReturnType<typeof searchPage>>();
    const search = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const store = new SearchStore(memorySource({ search }), {
      scheduler: { set: (callback) => callbacks.push(callback), clear: () => undefined },
    });
    store.setProject("alpha");
    store.setQuery("first");
    store.submit();
    store.setQuery("second");
    first.resolve(searchPage([hit]));
    await Promise.resolve();
    expect(store.hits).toEqual([]);
    expect(store.loading).toBe(true);
    callbacks[0]();
    expect(search).toHaveBeenCalledTimes(1);
    callbacks[1]();
    expect(search).toHaveBeenCalledTimes(2);
    store.dispose();
    second.reject(new Error("late error"));
    await Promise.resolve();
    expect(store.error).toBeNull();
    expect(store.loading).toBe(false);
    store.setQuery("third");
    store.resetResults();
    callbacks[2]();
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("debounces queries, keeps short input empty and reports errors", async () => {
    let pending: (() => void) | null = null;
    const scheduler: SearchScheduler = {
      set: (callback) => {
        pending = callback;
        return 1;
      },
      clear: () => {
        pending = null;
      },
    };
    const search = vi.fn(async () => searchPage([hit]));
    const store = new SearchStore(memorySource({ search }), {
      scheduler,
      debounceMs: 150,
    });
    store.setProject("lv24");
    store.setQuery("sq");
    expect(search).not.toHaveBeenCalled();
    expect(pending).not.toBeNull();
    (pending as unknown as () => void)();
    await vi.waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    expect(store.hits).toHaveLength(1);
    expect(store.appliedQuery).toBe("sqlite");

    store.setQuery("s");
    expect(store.tooShort).toBe(true);
    expect(store.searched).toBe(false);
    expect(store.hits).toEqual([]);
  });

  it("records empty and error states for the page", async () => {
    const empty = new SearchStore(
      memorySource({ search: async () => searchPage([]) }),
      { scheduler: immediateScheduler() },
    );
    empty.setProject("lv24");
    empty.setQuery("nothing");
    await vi.waitFor(() => expect(empty.searched).toBe(true));
    expect(empty.isEmpty).toBe(true);

    const failing = new SearchStore(
      memorySource({ search: async () => Promise.reject(new Error("index down")) }),
      { scheduler: immediateScheduler() },
    );
    failing.setProject("lv24");
    failing.setQuery("broken");
    await vi.waitFor(() => expect(failing.error).toBe("index down"));
    expect(failing.searched).toBe(true);
  });

  it("paginates with the cursor and forwards filters and explain", async () => {
    const first = searchPage([hit], { hasMore: true, nextCursor: "cursor-1" });
    const second = searchPage([{ ...hit, id: "note-2" }], { page: 2 });
    const search = vi
      .fn()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second);
    const store = new SearchStore(memorySource({ search }), {
      scheduler: immediateScheduler(),
    });
    store.setProject("lv24");
    store.setQuery("sqlite");
    await vi.waitFor(() => expect(store.hits).toHaveLength(1));
    await store.loadMore();
    expect(store.hits).toHaveLength(2);
    expect(search).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: "cursor-1" }),
    );

    store.setFilters({ explain: true, minScore: 0.3 });
    await vi.waitFor(() =>
      expect(search).toHaveBeenLastCalledWith(
        expect.objectContaining({
          cursor: undefined,
          filters: expect.objectContaining({ explain: true, minScore: 0.3 }),
        }),
      ),
    );
  });

  it("searches every project when the scope toggle is on", async () => {
    const search = vi.fn(async () => searchPage([{ ...hit, projectId: "beta" }]));
    const store = new SearchStore(memorySource({ search }), {
      scheduler: immediateScheduler(),
    });
    store.setProject("lv24");
    store.setQuery("sqlite");
    await vi.waitFor(() => expect(store.hits).toHaveLength(1));
    expect(search).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: "lv24", allProjects: false }),
    );

    store.setAllProjects(true);
    await vi.waitFor(() =>
      expect(search).toHaveBeenLastCalledWith(
        expect.objectContaining({ projectId: "lv24", allProjects: true }),
      ),
    );
    expect(store.hits[0].projectId).toBe("beta");
  });

  it("ignores a stale result after a project change", async () => {
    let resolveSlow!: (value: ReturnType<typeof searchPage>) => void;
    const slow = new Promise<ReturnType<typeof searchPage>>((resolve) => {
      resolveSlow = resolve;
    });
    const search = vi
      .fn()
      .mockReturnValueOnce(slow)
      .mockResolvedValueOnce(searchPage([{ ...hit, projectId: "beta", id: "beta-1" }]));
    const store = new SearchStore(memorySource({ search }), {
      scheduler: immediateScheduler(),
    });
    store.setProject("alpha");
    store.setQuery("sqlite");
    store.setProject("beta");
    await vi.waitFor(() =>
      expect(store.hits.map((item) => item.id)).toEqual(["beta-1"]),
    );
    resolveSlow(searchPage([{ ...hit, projectId: "alpha", id: "alpha-1" }]));
    await Promise.resolve();
    expect(store.hits.map((item) => item.id)).toEqual(["beta-1"]);
  });
});
